'use strict';
/**
 * Local SOCKS5 forwarder for authenticated upstream SOCKS5 proxies.
 *
 * Chromium/Electron cannot do SOCKS5 username/password authentication
 * (RFC 1929) at all: a socks5:// rule pointing at an authenticated proxy
 * simply fails to connect. For such profiles the main process starts one
 * of these forwarders per profile session instead:
 *
 *   Chromium --(SOCKS5, no auth, 127.0.0.1 only)--> forwarder
 *   forwarder --(SOCKS5 + RFC 1929 auth)--> upstream proxy --> destination
 *
 * Security properties:
 * - Listens on 127.0.0.1 with an ephemeral port (port 0), never on a
 *   routable interface, and additionally drops any non-loopback peer.
 *   LOOPBACK EXPOSURE (accepted limit, stated plainly): while a profile is
 *   open, ANY local process or local user who finds/guesses the ephemeral
 *   port can connect without credentials and relay through the profile's
 *   authenticated upstream — Chromium's SOCKS5 client cannot present a
 *   per-process secret, so there is nothing to authenticate the local side
 *   with. The port is ephemeral, loopback-only, and dies with the profile
 *   window; on a shared/multi-user machine that residual exposure is real
 *   and must not be described as authenticated.
 * - Accepts only the no-auth method from Chromium; credentials are only
 *   ever sent to the configured upstream, never logged, never put in
 *   error messages.
 * - Destination domains are forwarded verbatim (ATYP=3) so DNS resolution
 *   happens at the upstream proxy (remote DNS), never locally. Only the
 *   upstream proxy's own hostname is resolved locally, exactly as Chromium
 *   would resolve it for a direct socks5:// rule.
 * - Fail-closed: any upstream failure (unreachable, auth rejected,
 *   CONNECT refused, malformed replies) closes the client connection.
 *   There is no direct-connection fallback anywhere in this module.
 * - UDP ASSOCIATE and BIND are rejected explicitly (REP=7, command not
 *   supported) rather than relayed: no UDP packet can leak around the
 *   proxy. Combined with Chromium's disable_non_proxied_udp WebRTC policy
 *   this means WebRTC media over an authenticated SOCKS5 profile fails
 *   closed instead of leaking (same practical outcome as an HTTP proxy).
 *
 * Pure Node (node:net only), no Electron, so it is unit-testable.
 */
const net = require('node:net');

const SOCKS_VERSION = 5;
const AUTH_VERSION = 1; // RFC 1929 sub-negotiation version
const METHOD_NO_AUTH = 0x00;
const METHOD_USERNAME_PASSWORD = 0x02;
const METHOD_NONE_ACCEPTABLE = 0xff;
const CMD_CONNECT = 0x01;
const REP_SUCCEEDED = 0x00;
const REP_GENERAL_FAILURE = 0x01;
const REP_COMMAND_NOT_SUPPORTED = 0x07;
const REP_ADDRESS_TYPE_NOT_SUPPORTED = 0x08;
const ATYP_IPV4 = 0x01;
const ATYP_DOMAIN = 0x03;
const ATYP_IPV6 = 0x04;

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15000;
// Same tunnel lifetimes as the Android bridge (Socks5ProxyBridge.kt).
const IDLE_TIMEOUT_MS = 300000;
const LINGER_TIMEOUT_MS = 5000;

// Same wording as Android, so a user sees why a page failed.
const FAILURE_MESSAGES = {
  upstream: 'تعذّر الوصول إلى خادم SOCKS5. تحقق من عنوان البروكسي والمنفذ والإنترنت.',
  authentication: 'يرفض بروكسي SOCKS5 بيانات الدخول أو يتطلب اسم مستخدم وكلمة مرور. راجع إعدادات الملف.',
  destination: 'اتصل المتصفح بالبروكسي، لكن البروكسي رفض الموقع المطلوب. جرّب موقعًا آخر أو راجع مزود البروكسي.',
  protocol: 'ردّ البروكسي بصيغة غير متوافقة مع SOCKS5. تحقق من نوع البروكسي المختار.',
};

function failureKind(code) {
  if (['SOCKS_UPSTREAM_TIMEOUT', 'SOCKS_UPSTREAM_UNREACHABLE', 'SOCKS_UPSTREAM_CLOSED',
    'SOCKS_HANDSHAKE_CLOSED', 'ECONNRESET', 'EPIPE'].includes(code)) return 'upstream';
  if (code === 'SOCKS_UPSTREAM_AUTH_REFUSED' || code === 'SOCKS_UPSTREAM_AUTH_FAILED') return 'authentication';
  if (code === 'SOCKS_UPSTREAM_CONNECT_REFUSED') return 'destination';
  return 'protocol';
}

function hostKey(host) {
  return String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function destinationHostOf(destination) {
  const bytes = destination.addressBytes;
  if (destination.atyp === ATYP_DOMAIN) return hostKey(bytes.subarray(1).toString('latin1'));
  if (destination.atyp === ATYP_IPV4) return Array.from(bytes).join('.');
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16));
  return hostKey(new URL('http://[' + groups.join(':') + ']/').hostname);
}
const MAX_CONNECTIONS = 512;
const MAX_PENDING_HANDSHAKES = 128;
// Handshake bytes are tiny (greeting + auth + CONNECT). A peer flooding
// pipelined bytes during the handshake is buffered only up to this cap;
// past it the connection is destroyed instead of growing memory/FDs.
const MAX_HANDSHAKE_BUFFER_BYTES = 256 * 1024;

function forwarderError(message, code) {
  const error = new Error(message);
  error.code = code || 'SOCKS_FORWARDER_FAILED';
  return error;
}

function credentialText(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/**
 * True when this profile needs the local forwarder: SOCKS5 with a username
 * or a password (either one triggers RFC 1929 upstream). SOCKS5 without
 * credentials and HTTP (auth via the Electron 'login' event) keep the
 * direct Chromium path. Callers validate the profile first
 * (lib/proxy.requireProxyProfile); this only decides the transport.
 */
function needsSocksForwarder(profile) {
  if (!profile || typeof profile !== 'object') return false;
  if (String(profile.protocol || '').trim().toLowerCase() !== 'socks5') return false;
  return credentialText(profile.username) !== '' || credentialText(profile.password) !== '';
}

/** Loopback peer check (defense in depth; we only bind 127.0.0.1 anyway). */
function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const value = address.trim().toLowerCase();
  return value === '127.0.0.1' ||
    value === '::1' ||
    value === '::ffff:127.0.0.1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value);
}

/**
 * Buffered reader over a socket for the handshake phase. Bytes that arrive
 * pipelined with the handshake (e.g. a TLS ClientHello sent together with
 * the CONNECT request) are preserved: detach() returns the leftover buffer
 * so the caller can flush it into the tunnel before piping.
 */
class BufferedReader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    this.failure = null;
    this.onData = (chunk) => {
      if (this.buffer.length + chunk.length > MAX_HANDSHAKE_BUFFER_BYTES) {
        this.fail(forwarderError('تجاوزت بيانات مصافحة SOCKS5 الحد المسموح.', 'SOCKS_HANDSHAKE_TOO_LARGE'));
        this.socket.destroy();
        return;
      }
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.pump();
    };
    this.onError = (error) => this.fail(error);
    this.onClose = () => this.fail(forwarderError('أُغلق الاتصال أثناء مصافحة SOCKS5.', 'SOCKS_HANDSHAKE_CLOSED'));
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  pump() {
    while (this.waiters.length && this.buffer.length >= this.waiters[0].count) {
      const waiter = this.waiters.shift();
      const out = this.buffer.subarray(0, waiter.count);
      this.buffer = this.buffer.subarray(waiter.count);
      waiter.resolve(Buffer.from(out));
    }
  }

  fail(error) {
    if (!this.failure) this.failure = error;
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) waiter.reject(this.failure);
  }

  read(count) {
    if (count === 0) return Promise.resolve(Buffer.alloc(0));
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiters.push({ count, resolve, reject });
      this.pump();
    });
  }

  /** Stops buffering; returns bytes read past the handshake. */
  detach() {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    this.socket.removeListener('close', this.onClose);
    const leftover = this.buffer;
    this.buffer = Buffer.alloc(0);
    return leftover;
  }
}

function replyBuffer(rep, atyp, addressBytes, port) {
  const head = Buffer.from([SOCKS_VERSION, rep, 0x00, atyp]);
  const tail = Buffer.alloc(2);
  tail.writeUInt16BE(port, 0);
  return Buffer.concat([head, addressBytes, tail]);
}

function failureReply(rep) {
  return replyBuffer(rep, ATYP_IPV4, Buffer.alloc(4), 0);
}

/** Reads ATYP+address+port; returns { atyp, addressBytes, port } verbatim. */
async function readAddress(reader) {
  const atypByte = await reader.read(1);
  const atyp = atypByte[0];
  let addressBytes;
  if (atyp === ATYP_IPV4) {
    addressBytes = await reader.read(4);
  } else if (atyp === ATYP_IPV6) {
    addressBytes = await reader.read(16);
  } else if (atyp === ATYP_DOMAIN) {
    const lengthByte = await reader.read(1);
    const length = lengthByte[0];
    if (length === 0) throw forwarderError('اسم نطاق فارغ في طلب SOCKS5.', 'SOCKS_BAD_REQUEST');
    const domain = await reader.read(length);
    // Domain bytes are forwarded to the upstream untouched (remote DNS);
    // only control/space/NUL bytes are refused as malformed.
    for (const byte of domain) {
      if (byte <= 0x20 || byte === 0x7f) {
        throw forwarderError('اسم نطاق غير صالح في طلب SOCKS5.', 'SOCKS_BAD_REQUEST');
      }
    }
    addressBytes = Buffer.concat([lengthByte, domain]);
  } else {
    const error = forwarderError('نوع عنوان SOCKS5 غير مدعوم.', 'SOCKS_BAD_ADDRESS_TYPE');
    error.rep = REP_ADDRESS_TYPE_NOT_SUPPORTED;
    throw error;
  }
  const portBytes = await reader.read(2);
  return { atyp, addressBytes, port: portBytes.readUInt16BE(0), portBytes };
}

function connectUpstream(host, port, timeoutMs, onSocket) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    // Register the socket with the caller synchronously, before connect:
    // a silent upstream must be destroyable by the handshake deadline and
    // by forwarder.close() from the moment the FD exists, not only after
    // a successful tunnel (that gap leaked FDs on silent upstreams).
    if (typeof onSocket === 'function') onSocket(socket);
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(forwarderError('انتهت مهلة الاتصال ببروكسي SOCKS5 العلوي.', 'SOCKS_UPSTREAM_TIMEOUT'));
    }, timeoutMs);
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    const onError = () => {
      cleanup();
      // No host/credential detail in the message: it can reach the UI/logs.
      reject(forwarderError('تعذّر الاتصال ببروكسي SOCKS5 العلوي.', 'SOCKS_UPSTREAM_UNREACHABLE'));
    };
    const onClose = () => {
      // Destroyed before 'connect' was processed (handshake deadline or
      // forwarder.close() racing the connect): without this, the promise
      // never settles and the ref'd connect timer leaks for timeoutMs.
      cleanup();
      reject(forwarderError('أُغلق الاتصال ببروكسي SOCKS5 العلوي أثناء الاتصال.', 'SOCKS_UPSTREAM_CLOSED'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };
    socket.once('connect', onConnect);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

/**
 * Opens a tunnel through the upstream: greeting offering ONLY
 * username/password, RFC 1929 auth, then CONNECT with the destination
 * address forwarded verbatim. Resolves { socket, reader, reply } where
 * reply is the upstream's success reply to relay to the client; rejects
 * (with error.rep set when the upstream refused CONNECT) on any failure.
 * The caller owns destroying the socket on rejection paths after connect.
 */
async function openUpstreamTunnel(upstream, destination, timeoutMs, onSocket) {
  const socket = await connectUpstream(upstream.host, upstream.port, timeoutMs, onSocket);
  socket.setNoDelay(true);
  const reader = new BufferedReader(socket);
  try {
    // Like Android: offer credentials first, but accept a proxy that asks for
    // none (IP-allowlisted plans). The traffic still goes through the proxy.
    socket.write(Buffer.from([SOCKS_VERSION, 0x02, METHOD_USERNAME_PASSWORD, METHOD_NO_AUTH]));
    const greeting = await reader.read(2);
    if (greeting[0] !== SOCKS_VERSION) {
      throw forwarderError('رد غير صالح من بروكسي SOCKS5 العلوي.', 'SOCKS_UPSTREAM_BAD_REPLY');
    }
    if (greeting[1] === METHOD_USERNAME_PASSWORD) {
      const username = Buffer.from(upstream.username, 'utf8');
      const password = Buffer.from(upstream.password, 'utf8');
      socket.write(Buffer.concat([
        Buffer.from([AUTH_VERSION, username.length]), username,
        Buffer.from([password.length]), password,
      ]));
      const authReply = await reader.read(2);
      if (authReply[0] !== AUTH_VERSION || authReply[1] !== 0x00) {
        throw forwarderError(
          'رفض بروكسي SOCKS5 العلوي بيانات الدخول؛ تحقق من اسم المستخدم وكلمة المرور.',
          'SOCKS_UPSTREAM_AUTH_FAILED'
        );
      }
    } else if (greeting[1] !== METHOD_NO_AUTH) {
      throw forwarderError(
        'رفض بروكسي SOCKS5 العلوي مصادقة اسم المستخدم وكلمة المرور.',
        'SOCKS_UPSTREAM_AUTH_REFUSED'
      );
    }
    socket.write(Buffer.concat([
      Buffer.from([SOCKS_VERSION, CMD_CONNECT, 0x00, destination.atyp]),
      destination.addressBytes,
      destination.portBytes,
    ]));
    const head = await reader.read(3);
    if (head[0] !== SOCKS_VERSION || head[2] !== 0x00) {
      throw forwarderError('رد غير صالح من بروكسي SOCKS5 العلوي.', 'SOCKS_UPSTREAM_BAD_REPLY');
    }
    const bound = await readAddress(reader);
    const reply = replyBuffer(head[1], bound.atyp, bound.addressBytes, bound.port);
    if (head[1] !== REP_SUCCEEDED) {
      const error = forwarderError('رفض بروكسي SOCKS5 العلوي الاتصال بالوجهة.', 'SOCKS_UPSTREAM_CONNECT_REFUSED');
      error.rep = head[1];
      error.reply = reply;
      throw error;
    }
    return { socket, reader, reply };
  } catch (error) {
    reader.detach();
    socket.destroy();
    throw error;
  }
}

function validateUpstream(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const host = typeof opts.host === 'string' ? opts.host.trim() : '';
  const port = typeof opts.port === 'number' ? opts.port : Number.parseInt(String(opts.port || ''), 10);
  const username = credentialText(opts.username);
  const password = credentialText(opts.password);
  if (!host || /[\s/@\\]/.test(host) || host.includes('://') ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw forwarderError('بيانات بروكسي SOCKS5 العلوي غير صالحة؛ لن يتم الاتصال مباشرة بدلًا منه.', 'SOCKS_UPSTREAM_INVALID');
  }
  // RFC 1929 length fields are one byte. Refuse (never truncate) longer
  // credentials; the values themselves never appear in the error.
  if (Buffer.byteLength(username, 'utf8') > 255 || Buffer.byteLength(password, 'utf8') > 255) {
    throw forwarderError('اسم مستخدم أو كلمة مرور بروكسي SOCKS5 أطول من الحد المسموح (255 بايت).', 'SOCKS_CREDENTIALS_TOO_LONG');
  }
  const timeoutMs = Number.isFinite(opts.handshakeTimeoutMs) && opts.handshakeTimeoutMs > 0
    ? Math.min(opts.handshakeTimeoutMs, 120000)
    : DEFAULT_HANDSHAKE_TIMEOUT_MS;
  return { host, port, username, password, timeoutMs };
}

/**
 * Starts a forwarder for one profile session. `options` is the upstream
 * { host, port, username, password }. Resolves to
 * { host: '127.0.0.1', port, verify(target), close() }.
 * close() is idempotent, destroys every live tunnel and frees the port.
 */
async function startSocksForwarder(options) {
  const upstream = validateUpstream(options);
  const connections = new Set(); // { client, upstreamSocket|null }
  let closing = false;
  let pendingHandshakes = 0;
  const failuresByHost = new Map();
  const lingerMs = Number(options.lingerTimeoutMs) || LINGER_TIMEOUT_MS;
  const idleMs = Number(options.idleTimeoutMs) || IDLE_TIMEOUT_MS;

  async function handleClient(client) {
    const entry = { client, upstreamSocket: null };
    connections.add(entry); // registered before any await: close() sees it
    pendingHandshakes += 1;
    client.setNoDelay(true);
    const reader = new BufferedReader(client);
    // ONE deadline for the whole handshake, both directions: client
    // greeting, upstream connect, RFC 1929 auth, and CONNECT. On expiry
    // BOTH sockets are destroyed — destroying only the client left a
    // silent upstream socket (and its FD) alive forever, because nothing
    // else ever timed out the pending reader.read() calls on it.
    const handshakeTimer = setTimeout(() => {
      client.destroy();
      if (entry.upstreamSocket) entry.upstreamSocket.destroy();
    }, upstream.timeoutMs);
    if (handshakeTimer.unref) handshakeTimer.unref();
    try {
      if (!isLoopbackAddress(client.remoteAddress)) {
        client.destroy();
        return;
      }
      const greetingHead = await reader.read(2);
      if (greetingHead[0] !== SOCKS_VERSION) {
        client.destroy();
        return;
      }
      const methods = await reader.read(greetingHead[1]);
      if (!methods.includes(METHOD_NO_AUTH)) {
        client.end(Buffer.from([SOCKS_VERSION, METHOD_NONE_ACCEPTABLE]), () => client.destroy());
        return;
      }
      client.write(Buffer.from([SOCKS_VERSION, METHOD_NO_AUTH]));

      const requestHead = await reader.read(3);
      if (requestHead[0] !== SOCKS_VERSION || requestHead[2] !== 0x00) {
        client.end(failureReply(REP_GENERAL_FAILURE), () => client.destroy());
        return;
      }
      const command = requestHead[1];
      let destination;
      try {
        destination = await readAddress(reader);
      } catch (error) {
        client.end(failureReply(error.rep || REP_GENERAL_FAILURE), () => client.destroy());
        return;
      }
      if (command !== CMD_CONNECT) {
        // UDP ASSOCIATE / BIND: explicitly refused, upstream never
        // contacted, nothing relayed — no leak path.
        client.end(failureReply(REP_COMMAND_NOT_SUPPORTED), () => client.destroy());
        return;
      }

      let tunnel;
      try {
        tunnel = await openUpstreamTunnel(upstream, destination, upstream.timeoutMs,
          (socket) => { entry.upstreamSocket = socket; });
      } catch (error) {
        if (!closing) {
          if (failuresByHost.size >= 500) failuresByHost.clear();
          failuresByHost.set(destinationHostOf(destination), failureKind(error.code));
        }
        // Fail closed: report the upstream refusal (or general failure)
        // and close. Never retry directly, never retry unauthenticated.
        if (!client.destroyed) client.end(error.reply || failureReply(error.rep || REP_GENERAL_FAILURE), () => client.destroy());
        return;
      }
      failuresByHost.delete(destinationHostOf(destination));
      entry.upstreamSocket = tunnel.socket;
      clearTimeout(handshakeTimer);
      if (closing || client.destroyed) {
        tunnel.reader.detach();
        tunnel.socket.destroy();
        client.destroy();
        return;
      }
      const clientLeftover = reader.detach();
      const upstreamLeftover = tunnel.reader.detach();
      client.write(tunnel.reply);
      if (upstreamLeftover.length) client.write(upstreamLeftover);
      if (clientLeftover.length) tunnel.socket.write(clientLeftover);
      const destroyBoth = () => {
        client.destroy();
        tunnel.socket.destroy();
      };
      client.on('error', destroyBoth);
      tunnel.socket.on('error', destroyBoth);
      // Once either side hangs up, drain briefly and free the slot even if
      // the other side ignores the half-close.
      let linger = null;
      const startLinger = () => {
        if (linger) return;
        linger = setTimeout(destroyBoth, lingerMs);
        linger.unref();
      };
      for (const socket of [client, tunnel.socket]) {
        socket.once('end', startLinger);
        socket.once('close', startLinger);
        socket.setTimeout(idleMs, destroyBoth); // traffic either way resets it
      }
      client.pipe(tunnel.socket);
      tunnel.socket.pipe(client);
    } catch (_) {
      // Handshake aborted/timed out/malformed: close, nothing relayed.
      client.destroy();
    } finally {
      clearTimeout(handshakeTimer);
      pendingHandshakes -= 1;
      const forget = () => connections.delete(entry);
      client.once('close', forget);
      if (client.destroyed) forget();
    }
  }

  const server = net.createServer((client) => {
    if (closing || pendingHandshakes >= MAX_PENDING_HANDSHAKES) {
      client.destroy();
      return;
    }
    handleClient(client).catch(() => client.destroy());
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.on('error', () => {
    // A dead listener must not leave tunnels half-open behind it.
    for (const entry of connections) {
      entry.client.destroy();
      if (entry.upstreamSocket) entry.upstreamSocket.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    const onError = () => reject(forwarderError(
      'تعذّر بدء موجّه SOCKS5 المحلي؛ لن يُفتح الملف دون بروكسي.',
      'SOCKS_FORWARDER_LISTEN_FAILED'
    ));
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve();
    });
  });

  const address = server.address();
  let closePromise = null;

  const forwarder = {
    host: '127.0.0.1',
    port: address.port,

    /** Why the last tunnel to this host failed, or null. */
    failureMessageFor(host) {
      return FAILURE_MESSAGES[failuresByHost.get(hostKey(host))] || null;
    },

    clearFailures() {
      failuresByHost.clear();
    },

    /**
     * Real end-to-end check through this forwarder: SOCKS5 CONNECT (domain
     * form, remote DNS) to target { host, port } via the authenticated
     * upstream, then close without sending payload. Resolves true only on
     * an upstream success reply; rejects with a credential-free Arabic
     * error otherwise. Used before a profile window opens so wrong
     * credentials fail there, not as a broken page later.
     */
    async verify(target) {
      const host = target && typeof target.host === 'string' ? target.host.trim() : '';
      const port = target && Number.isInteger(target.port) ? target.port : 443;
      if (!host || port < 1 || port > 65535 || Buffer.byteLength(host, 'utf8') > 255) {
        throw forwarderError('هدف فحص بروكسي SOCKS5 غير صالح.', 'SOCKS_VERIFY_INVALID_TARGET');
      }
      const timeoutMs = target && Number.isFinite(target.timeoutMs) && target.timeoutMs > 0
        ? Math.min(target.timeoutMs, 120000)
        : upstream.timeoutMs;
      let socket;
      try {
        socket = await connectUpstream(forwarder.host, forwarder.port, timeoutMs);
      } catch (_) {
        throw forwarderError('موجّه SOCKS5 المحلي غير متاح؛ لن يُفتح الملف دون بروكسي.', 'SOCKS_FORWARDER_UNAVAILABLE');
      }
      const reader = new BufferedReader(socket);
      const timer = setTimeout(() => socket.destroy(), timeoutMs);
      if (timer.unref) timer.unref();
      try {
        socket.write(Buffer.from([SOCKS_VERSION, 0x01, METHOD_NO_AUTH]));
        const greeting = await reader.read(2);
        if (greeting[0] !== SOCKS_VERSION || greeting[1] !== METHOD_NO_AUTH) {
          throw forwarderError('موجّه SOCKS5 المحلي رفض الاتصال.', 'SOCKS_FORWARDER_UNAVAILABLE');
        }
        const domain = Buffer.from(host, 'utf8');
        const portBytes = Buffer.alloc(2);
        portBytes.writeUInt16BE(port, 0);
        socket.write(Buffer.concat([
          Buffer.from([SOCKS_VERSION, CMD_CONNECT, 0x00, ATYP_DOMAIN, domain.length]),
          domain,
          portBytes,
        ]));
        const head = await reader.read(3);
        if (head[0] !== SOCKS_VERSION) {
          throw forwarderError('رد غير صالح من موجّه SOCKS5 المحلي.', 'SOCKS_FORWARDER_BAD_REPLY');
        }
        await readAddress(reader); // consume BND.ADDR/BND.PORT
        if (head[1] !== REP_SUCCEEDED) {
          throw forwarderError(
            'تعذّر الاتصال عبر بروكسي SOCKS5؛ تحقق من المضيف والمنفذ وبيانات الدخول. لن يُفتح الملف دون بروكسي يعمل.',
            'SOCKS_UPSTREAM_VERIFY_FAILED'
          );
        }
        return true;
      } catch (error) {
        if (error && error.code && String(error.code).startsWith('SOCKS_') &&
            /[\u0600-\u06FF]/.test(error.message || '')) throw error;
        throw forwarderError(
          'تعذّر الاتصال عبر بروكسي SOCKS5؛ تحقق من المضيف والمنفذ وبيانات الدخول. لن يُفتح الملف دون بروكسي يعمل.',
          'SOCKS_UPSTREAM_VERIFY_FAILED'
        );
      } finally {
        clearTimeout(timer);
        reader.detach();
        socket.destroy();
      }
    },

    /** Idempotent: stops listening, destroys live tunnels, frees the port. */
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = new Promise((resolve) => {
        for (const entry of Array.from(connections)) {
          entry.client.destroy();
          if (entry.upstreamSocket) entry.upstreamSocket.destroy();
        }
        connections.clear();
        if (!server.listening) return resolve();
        server.close(() => resolve());
      });
      return closePromise;
    },
  };
  return forwarder;
}

module.exports = {
  needsSocksForwarder,
  isLoopbackAddress,
  startSocksForwarder,
  // Exported for tests/limits documentation.
  MAX_HANDSHAKE_BUFFER_BYTES,
  MAX_PENDING_HANDSHAKES,
};

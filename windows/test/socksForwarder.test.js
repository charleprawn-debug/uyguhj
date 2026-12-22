'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const {
  needsSocksForwarder,
  isLoopbackAddress,
  startSocksForwarder,
} = require('../src/lib/socksForwarder');

/** Reads exactly n bytes from a socket (test client/upstream helper). */
function readExactly(socket, count, state) {
  return new Promise((resolve, reject) => {
    const tryRead = () => {
      if (state.buffer.length >= count) {
        const out = state.buffer.subarray(0, count);
        state.buffer = state.buffer.subarray(count);
        cleanup();
        resolve(Buffer.from(out));
      }
    };
    const onData = (chunk) => {
      state.buffer = state.buffer.length ? Buffer.concat([state.buffer, chunk]) : chunk;
      tryRead();
    };
    const onClose = () => { cleanup(); reject(new Error('socket closed')); };
    const cleanup = () => {
      socket.removeListener('data', onData);
      socket.removeListener('close', onClose);
    };
    socket.on('data', onData);
    socket.on('close', onClose);
    tryRead();
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
}

/**
 * Fake authenticated SOCKS5 upstream. Records auth + CONNECT requests,
 * then pipes to a local echo server regardless of the requested
 * destination (simulating remote DNS for domain requests).
 * Options: expectedUsername/Password, refuseConnectRep.
 */
async function startFakeUpstream(options) {
  const opts = options || {};
  const record = { connections: 0, auth: [], requests: [], echoConnections: 0 };
  const echo = net.createServer((socket) => {
    record.echoConnections += 1;
    socket.pipe(socket);
    socket.on('error', () => socket.destroy());
  });
  const echoPort = await listen(echo);
  const server = net.createServer(async (socket) => {
    record.connections += 1;
    socket.on('error', () => socket.destroy());
    const state = { buffer: Buffer.alloc(0) };
    try {
      const greeting = await readExactly(socket, 2, state);
      assert.equal(greeting[0], 5);
      const methods = await readExactly(socket, greeting[1], state);
      if (!methods.includes(0x02)) {
        socket.end(Buffer.from([5, 0xff]));
        return;
      }
      socket.write(Buffer.from([5, 0x02]));
      const authHead = await readExactly(socket, 2, state);
      assert.equal(authHead[0], 1);
      const username = (await readExactly(socket, authHead[1], state)).toString('utf8');
      const passwordLength = (await readExactly(socket, 1, state))[0];
      const password = (await readExactly(socket, passwordLength, state)).toString('utf8');
      record.auth.push({ username, password });
      const expectedUser = opts.expectedUsername !== undefined ? opts.expectedUsername : 'alice';
      const expectedPass = opts.expectedPassword !== undefined ? opts.expectedPassword : 's3cret!';
      if (username !== expectedUser || password !== expectedPass) {
        socket.end(Buffer.from([1, 0x01]));
        return;
      }
      socket.write(Buffer.from([1, 0x00]));
      const head = await readExactly(socket, 4, state);
      assert.equal(head[0], 5);
      assert.equal(head[1], 1); // CONNECT only ever reaches upstream
      const atyp = head[3];
      let address;
      if (atyp === 1) {
        address = Array.from(await readExactly(socket, 4, state)).join('.');
      } else if (atyp === 3) {
        const length = (await readExactly(socket, 1, state))[0];
        address = (await readExactly(socket, length, state)).toString('utf8');
      } else if (atyp === 4) {
        address = (await readExactly(socket, 16, state)).toString('hex');
      } else {
        socket.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      const port = (await readExactly(socket, 2, state)).readUInt16BE(0);
      record.requests.push({ atyp, address, port });
      if (opts.refuseConnectRep) {
        socket.end(Buffer.from([5, opts.refuseConnectRep, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      const target = net.connect(echoPort, '127.0.0.1');
      target.on('error', () => socket.destroy());
      if (state.buffer.length) target.write(state.buffer);
      socket.pipe(target);
      target.pipe(socket);
    } catch (_) {
      socket.destroy();
    }
  });
  const port = await listen(server);
  return {
    port,
    record,
    async close() {
      server.closeAllConnections?.();
      echo.closeAllConnections?.();
      await closeServer(server);
      await closeServer(echo);
    },
  };
}

/** SOCKS5 no-auth client (like Chromium) against the forwarder. */
async function clientConnect(forwarderPort, request, payloadWithRequest) {
  const socket = net.connect(forwarderPort, '127.0.0.1');
  socket.on('error', () => {});
  const state = { buffer: Buffer.alloc(0) };
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  socket.write(Buffer.from([5, 1, 0]));
  const greeting = await readExactly(socket, 2, state);
  assert.deepEqual(Array.from(greeting), [5, 0]);
  socket.write(payloadWithRequest ? Buffer.concat([request, payloadWithRequest]) : request);
  const head = await readExactly(socket, 4, state);
  assert.equal(head[0], 5);
  const atyp = head[3];
  if (atyp === 1) await readExactly(socket, 4, state);
  else if (atyp === 3) {
    const length = (await readExactly(socket, 1, state))[0];
    await readExactly(socket, length, state);
  } else if (atyp === 4) await readExactly(socket, 16, state);
  await readExactly(socket, 2, state);
  return { socket, state, rep: head[1] };
}

function domainRequest(command, domain, port) {
  const name = Buffer.from(domain, 'utf8');
  const tail = Buffer.alloc(2);
  tail.writeUInt16BE(port, 0);
  return Buffer.concat([Buffer.from([5, command, 0, 3, name.length]), name, tail]);
}

test('needsSocksForwarder: only socks5 with username or password', () => {
  assert.equal(needsSocksForwarder({ protocol: 'socks5', username: 'u', password: 'p' }), true);
  assert.equal(needsSocksForwarder({ protocol: 'SOCKS5', username: 'u' }), true);
  assert.equal(needsSocksForwarder({ protocol: 'socks5', password: 'p' }), true);
  assert.equal(needsSocksForwarder({ protocol: 'socks5', username: '', password: '' }), false);
  assert.equal(needsSocksForwarder({ protocol: 'socks5' }), false);
  assert.equal(needsSocksForwarder({ protocol: 'http', username: 'u', password: 'p' }), false);
  assert.equal(needsSocksForwarder({ protocol: 'direct', username: 'u' }), false);
  assert.equal(needsSocksForwarder(null), false);
});

test('isLoopbackAddress accepts only loopback peers', () => {
  for (const ok of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackAddress(ok), true, ok);
  }
  for (const bad of ['192.168.1.5', '203.0.113.7', '::ffff:192.168.1.5', '2001:db8::1', '', null, undefined]) {
    assert.equal(isLoopbackAddress(bad), false, String(bad));
  }
});

test('authenticated upstream: domain CONNECT forwarded verbatim (remote DNS), payload pipelined', async () => {
  const upstream = await startFakeUpstream();
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.port, username: 'alice', password: 's3cret!',
  });
  try {
    assert.equal(forwarder.host, '127.0.0.1');
    assert.ok(forwarder.port > 0);
    // Payload sent in the same write as the CONNECT request must survive.
    const { socket, state, rep } = await clientConnect(
      forwarder.port, domainRequest(1, 'example.test', 443), Buffer.from('ping-hello')
    );
    assert.equal(rep, 0);
    const echoed = await readExactly(socket, 10, state);
    assert.equal(echoed.toString('utf8'), 'ping-hello');
    socket.destroy();
    assert.deepEqual(upstream.record.auth, [{ username: 'alice', password: 's3cret!' }]);
    // Domain reached the upstream unresolved — no local DNS for destination.
    assert.deepEqual(upstream.record.requests, [{ atyp: 3, address: 'example.test', port: 443 }]);
  } finally {
    await forwarder.close();
    await upstream.close();
  }
});

test('authenticated upstream: IPv4 and IPv6 CONNECT', async () => {
  const upstream = await startFakeUpstream();
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.port, username: 'alice', password: 's3cret!',
  });
  try {
    const ipv4 = Buffer.from([5, 1, 0, 1, 203, 0, 113, 7, 0x01, 0xbb]);
    const first = await clientConnect(forwarder.port, ipv4);
    assert.equal(first.rep, 0);
    first.socket.write('v4');
    assert.equal((await readExactly(first.socket, 2, first.state)).toString(), 'v4');
    first.socket.destroy();

    const ipv6 = Buffer.concat([
      Buffer.from([5, 1, 0, 4]),
      Buffer.from('20010db8000000000000000000000001', 'hex'),
      Buffer.from([0x01, 0xbb]),
    ]);
    const second = await clientConnect(forwarder.port, ipv6);
    assert.equal(second.rep, 0);
    second.socket.destroy();

    assert.deepEqual(upstream.record.requests, [
      { atyp: 1, address: '203.0.113.7', port: 443 },
      { atyp: 4, address: '20010db8000000000000000000000001', port: 443 },
    ]);
  } finally {
    await forwarder.close();
    await upstream.close();
  }
});

test('wrong password fails closed: no success reply, upstream CONNECT never attempted, no direct fallback', async () => {
  const upstream = await startFakeUpstream();
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.port, username: 'alice', password: 'wrong-password',
  });
  try {
    const { socket, rep } = await clientConnect(forwarder.port, domainRequest(1, 'example.test', 443));
    assert.notEqual(rep, 0);
    socket.destroy();
    assert.equal(upstream.record.requests.length, 0);
    assert.equal(upstream.record.echoConnections, 0);
    await assert.rejects(
      forwarder.verify({ host: 'ipwho.is', port: 443 }),
      (error) => {
        assert.match(error.message, /[\u0600-\u06FF]/);
        assert.ok(!error.message.includes('wrong-password'), 'password must not leak into errors');
        return true;
      }
    );
  } finally {
    await forwarder.close();
    await upstream.close();
  }
});

test('upstream CONNECT refusal is relayed and closes; unreachable upstream fails closed', async () => {
  const refusing = await startFakeUpstream({ refuseConnectRep: 5 });
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: refusing.port, username: 'alice', password: 's3cret!',
  });
  try {
    const { socket, rep } = await clientConnect(forwarder.port, domainRequest(1, 'example.test', 443));
    assert.equal(rep, 5);
    socket.destroy();
    assert.equal(refusing.record.echoConnections, 0);
  } finally {
    await forwarder.close();
    await refusing.close();
  }

  // Nothing listening on the upstream port.
  const dead = net.createServer();
  const deadPort = await listen(dead);
  await closeServer(dead);
  const orphan = await startSocksForwarder({
    host: '127.0.0.1', port: deadPort, username: 'alice', password: 's3cret!',
    handshakeTimeoutMs: 3000,
  });
  try {
    const { socket, rep } = await clientConnect(orphan.port, domainRequest(1, 'example.test', 443));
    assert.notEqual(rep, 0);
    socket.destroy();
    await assert.rejects(orphan.verify({ host: 'ipwho.is', port: 443 }), /[\u0600-\u06FF]/);
  } finally {
    await orphan.close();
  }
});

test('UDP ASSOCIATE and BIND are explicitly rejected without contacting upstream', async () => {
  const upstream = await startFakeUpstream();
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.port, username: 'alice', password: 's3cret!',
  });
  try {
    for (const command of [3, 2]) { // UDP ASSOCIATE, BIND
      const { socket, rep } = await clientConnect(forwarder.port, domainRequest(command, 'example.test', 53));
      assert.equal(rep, 7, 'command ' + command);
      socket.destroy();
    }
    assert.equal(upstream.record.connections, 0);
  } finally {
    await forwarder.close();
    await upstream.close();
  }
});

test('client offering no no-auth method is refused; verify() succeeds via authenticated upstream', async () => {
  const upstream = await startFakeUpstream();
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.port, username: 'alice', password: 's3cret!',
  });
  try {
    const socket = net.connect(forwarder.port, '127.0.0.1');
    socket.on('error', () => {});
    const state = { buffer: Buffer.alloc(0) };
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(Buffer.from([5, 1, 0x02])); // only username/password offered
    const reply = await readExactly(socket, 2, state);
    assert.deepEqual(Array.from(reply), [5, 0xff]);
    socket.destroy();
    assert.equal(upstream.record.connections, 0);

    assert.equal(await forwarder.verify({ host: 'ipwho.is', port: 443 }), true);
    assert.deepEqual(upstream.record.requests, [{ atyp: 3, address: 'ipwho.is', port: 443 }]);
  } finally {
    await forwarder.close();
    await upstream.close();
  }
});

test('close() destroys live tunnels, frees the port, and is idempotent', async () => {
  const upstream = await startFakeUpstream();
  const forwarder = await startSocksForwarder({
    host: '127.0.0.1', port: upstream.port, username: 'alice', password: 's3cret!',
  });
  const { socket, rep } = await clientConnect(forwarder.port, domainRequest(1, 'example.test', 443));
  assert.equal(rep, 0);
  const clientClosed = new Promise((resolve) => socket.once('close', resolve));
  await forwarder.close();
  await clientClosed; // live tunnel was torn down
  await forwarder.close(); // idempotent
  await assert.rejects(
    new Promise((resolve, reject) => {
      const probe = net.connect(forwarder.port, '127.0.0.1');
      probe.once('connect', () => { probe.destroy(); resolve(); });
      probe.once('error', reject);
    }),
    /ECONNREFUSED/
  );
  await upstream.close();
});

test('oversized credentials are refused before listening, without leaking them', async () => {
  const longPassword = 'x'.repeat(300);
  await assert.rejects(
    startSocksForwarder({ host: '127.0.0.1', port: 1080, username: 'alice', password: longPassword }),
    (error) => {
      assert.match(error.message, /[\u0600-\u06FF]/);
      assert.ok(!error.message.includes(longPassword));
      return true;
    }
  );
});

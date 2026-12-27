package com.proxyplatform.browser

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Presents an unauthenticated loopback SOCKS5 endpoint to GeckoView and forwards
 * every CONNECT through the configured upstream SOCKS5 server. Authentication
 * is performed here because GeckoView does not provide SOCKS5 user/password UI.
 */
internal class Socks5ProxyBridge(
    private val upstreamHost: String,
    private val upstreamPort: Int,
    private val username: String,
    private val password: String,
    private val idleTimeoutMs: Int = IDLE_TIMEOUT_MS,
    private val lingerTimeoutMs: Int = LINGER_TIMEOUT_MS,
) : AutoCloseable {
    enum class Failure { UPSTREAM, AUTHENTICATION, DESTINATION, PROTOCOL }

    private val running = AtomicBoolean(false)
    private val lifecycle = Any()
    // Two threads per tunnel that only shuffle heap buffers: small stacks suffice.
    private val io = Executors.newCachedThreadPool { task -> Thread(null, task, "socks5-bridge", THREAD_STACK_BYTES) }
    private val connections = Semaphore(MAX_CONNECTIONS)
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val datagramSockets = ConcurrentHashMap.newKeySet<DatagramSocket>()
    private val failuresByHost = ConcurrentHashMap<String, Failure>()
    @Volatile private var server: ServerSocket? = null

    val activeConnections: Int get() = MAX_CONNECTIONS - connections.availablePermits()

    val localPort: Int get() = server?.localPort ?: 0

    fun start(): Int = synchronized(lifecycle) {
        check(server == null && !io.isShutdown) { "SOCKS5 bridge already started or closed" }
        val listener = ServerSocket().apply {
            reuseAddress = true
            bind(InetSocketAddress("127.0.0.1", 0), ACCEPT_BACKLOG)
        }
        server = listener
        running.set(true)
        io.execute { acceptLoop(listener) }
        listener.localPort
    }

    fun clearFailures() = failuresByHost.clear()

    fun failureMessageFor(host: String?): String? {
        val key = host?.trim()?.trim('[', ']')?.lowercase()?.takeIf(String::isNotBlank) ?: return null
        return when (failuresByHost[key]) {
            Failure.UPSTREAM -> "تعذّر الوصول إلى خادم SOCKS5. تحقق من عنوان البروكسي والمنفذ والإنترنت."
            Failure.AUTHENTICATION -> "يرفض بروكسي SOCKS5 بيانات الدخول أو يتطلب اسم مستخدم وكلمة مرور. راجع إعدادات الملف."
            Failure.DESTINATION -> "اتصل المتصفح بالبروكسي، لكن البروكسي رفض الموقع المطلوب. جرّب موقعًا آخر أو راجع مزود البروكسي."
            Failure.PROTOCOL -> "ردّ البروكسي بصيغة غير متوافقة مع SOCKS5. تحقق من نوع البروكسي المختار."
            null -> null
        }
    }

    private fun acceptLoop(listener: ServerSocket) {
        while (running.get()) {
            try {
                val client = listener.accept().apply { tcpNoDelay = true }
                synchronized(lifecycle) {
                    if (!running.get() || !connections.tryAcquire()) {
                        runCatching { client.close() }
                    } else {
                        sockets.add(client)
                        try {
                            io.execute { handleClient(client) }
                        } catch (_: RejectedExecutionException) {
                            connections.release()
                            sockets.remove(client)
                            runCatching { client.close() }
                        } catch (_: OutOfMemoryError) {
                            // No thread available: drop this tunnel, keep accepting.
                            connections.release()
                            sockets.remove(client)
                            runCatching { client.close() }
                        }
                    }
                }
            } catch (_: SocketException) {
                break
            } catch (_: Exception) {
                if (!running.get()) break
            }
        }
    }

    private fun handleClient(client: Socket) {
        var upstream: Socket? = null
        var localNegotiated = false
        var localReplySent = false
        var currentFailure = Failure.UPSTREAM
        var destinationHost: String? = null
        try {
            client.soTimeout = HANDSHAKE_TIMEOUT_MS
            val clientIn = DataInputStream(BufferedInputStream(client.getInputStream()))
            val clientOut = DataOutputStream(BufferedOutputStream(client.getOutputStream()))

            val greetingVersion = clientIn.readUnsignedByte()
            val methodCount = clientIn.readUnsignedByte()
            val methods = ByteArray(methodCount)
            clientIn.readFully(methods)
            if (greetingVersion != SOCKS_VERSION || NO_AUTH.toByte() !in methods) {
                clientOut.write(byteArrayOf(SOCKS_VERSION.toByte(), NO_ACCEPTABLE_METHOD.toByte()))
                clientOut.flush()
                return
            }
            clientOut.write(byteArrayOf(SOCKS_VERSION.toByte(), NO_AUTH.toByte()))
            clientOut.flush()
            localNegotiated = true

            val requestVersion = clientIn.readUnsignedByte()
            val command = clientIn.readUnsignedByte()
            val reserved = clientIn.readUnsignedByte()
            val addressType = clientIn.readUnsignedByte()
            if (requestVersion != SOCKS_VERSION || reserved != 0 || (command != CONNECT && command != UDP_ASSOCIATE)) {
                writeLocalReply(clientOut, if (command == CONNECT || command == UDP_ASSOCIATE) GENERAL_FAILURE else COMMAND_NOT_SUPPORTED)
                localReplySent = true
                currentFailure = Failure.PROTOCOL
                return
            }
            val destination = readAddress(clientIn, addressType)
            destinationHost = decodeDestinationHost(addressType, destination)
            val destinationPort = clientIn.readUnsignedShort()
            val request = if (command == UDP_ASSOCIATE) {
                byteArrayOf(SOCKS_VERSION.toByte(), UDP_ASSOCIATE.toByte(), 0, IPV4.toByte(), 0, 0, 0, 0, 0, 0)
            } else {
                byteArrayOf(SOCKS_VERSION.toByte(), CONNECT.toByte(), 0, addressType.toByte()) +
                    destination + byteArrayOf((destinationPort ushr 8).toByte(), destinationPort.toByte())
            }

            currentFailure = Failure.UPSTREAM
            upstream = Socket().apply { tcpNoDelay = true }
            sockets.add(upstream)
            upstream.connect(InetSocketAddress(upstreamHost, upstreamPort), CONNECT_TIMEOUT_MS)
            upstream.soTimeout = HANDSHAKE_TIMEOUT_MS
            val upstreamIn = DataInputStream(BufferedInputStream(upstream.getInputStream()))
            val upstreamOut = DataOutputStream(BufferedOutputStream(upstream.getOutputStream()))

            val hasCredentials = username.isNotEmpty() || password.isNotEmpty()
            val offeredMethods = if (hasCredentials) {
                byteArrayOf(USER_PASSWORD.toByte(), NO_AUTH.toByte())
            } else {
                byteArrayOf(NO_AUTH.toByte())
            }
            upstreamOut.write(byteArrayOf(SOCKS_VERSION.toByte(), offeredMethods.size.toByte()) + offeredMethods)
            upstreamOut.flush()
            val upstreamVersion = upstreamIn.readUnsignedByte()
            val selectedMethod = upstreamIn.readUnsignedByte()
            if (upstreamVersion != SOCKS_VERSION) {
                currentFailure = Failure.PROTOCOL
                throw BridgeException()
            }
            if (selectedMethod == NO_ACCEPTABLE_METHOD) {
                currentFailure = if (hasCredentials) Failure.PROTOCOL else Failure.AUTHENTICATION
                throw BridgeException()
            }
            when (selectedMethod) {
                NO_AUTH -> Unit
                USER_PASSWORD -> {
                    currentFailure = Failure.AUTHENTICATION
                    val userBytes = username.toByteArray(Charsets.UTF_8)
                    val passwordBytes = password.toByteArray(Charsets.UTF_8)
                    if (!hasCredentials || userBytes.isEmpty() || userBytes.size > 255 || passwordBytes.size > 255) throw BridgeException()
                    upstreamOut.writeByte(AUTH_VERSION)
                    upstreamOut.writeByte(userBytes.size)
                    upstreamOut.write(userBytes)
                    upstreamOut.writeByte(passwordBytes.size)
                    upstreamOut.write(passwordBytes)
                    upstreamOut.flush()
                    if (upstreamIn.readUnsignedByte() != AUTH_VERSION || upstreamIn.readUnsignedByte() != 0) throw BridgeException()
                }
                else -> {
                    currentFailure = Failure.PROTOCOL
                    throw BridgeException()
                }
            }

            currentFailure = Failure.PROTOCOL
            upstreamOut.write(request)
            upstreamOut.flush()
            val reply = readReply(upstreamIn)
            if (command == UDP_ASSOCIATE) {
                if ((reply[1].toInt() and 0xff) != SUCCEEDED) {
                    clientOut.write(reply)
                    clientOut.flush()
                    localReplySent = true
                    recordFailure(destinationHost, Failure.DESTINATION)
                    return
                }
                val upstreamUdpEndpoint = parseBoundEndpoint(reply)
                if (upstreamUdpEndpoint == null) {
                    writeLocalReply(clientOut, GENERAL_FAILURE)
                    localReplySent = true
                    return
                }
                relayUdpAssociate(client, upstream, clientIn, clientOut, upstreamIn, upstreamUdpEndpoint)
                localReplySent = true
                return
            }

            clientOut.write(reply)
            clientOut.flush()
            localReplySent = true
            if ((reply[1].toInt() and 0xff) != SUCCEEDED) {
                recordFailure(destinationHost, Failure.DESTINATION)
                return
            }

            normalizeHost(destinationHost)?.let(failuresByHost::remove)
            client.soTimeout = idleTimeoutMs
            upstream.soTimeout = idleTimeoutMs
            // Reuse the buffered readers: CONNECT packets may contain the
            // beginning of the TLS/application stream in the very same packet.
            // The site was reached, so a later idle close or reset is not a
            // rejection and must not be reported as one.
            runCatching { relay(client, upstream, clientIn, upstreamIn) }
        } catch (_: Exception) {
            recordFailure(destinationHost, currentFailure)
            if (localNegotiated && !localReplySent) {
                runCatching {
                    writeLocalReply(DataOutputStream(BufferedOutputStream(client.getOutputStream())), GENERAL_FAILURE)
                }
            }
        } finally {
            connections.release()
            sockets.remove(client)
            runCatching { client.close() }
            upstream?.let {
                sockets.remove(it)
                runCatching { it.close() }
            }
        }
    }

    /** Returns the encoded address payload only, preserving domain names for upstream DNS. */
    private fun readAddress(input: DataInputStream, addressType: Int): ByteArray = when (addressType) {
        IPV4 -> ByteArray(4).also(input::readFully)
        DOMAIN -> {
            val length = input.readUnsignedByte()
            if (length == 0) throw BridgeException()
            byteArrayOf(length.toByte()) + ByteArray(length).also(input::readFully)
        }
        IPV6 -> ByteArray(16).also(input::readFully)
        else -> throw BridgeException()
    }

    private fun decodeDestinationHost(addressType: Int, payload: ByteArray): String = when (addressType) {
        IPV4 -> InetAddress.getByAddress(payload).hostAddress
        DOMAIN -> String(payload, 1, payload[0].toInt() and 0xff, Charsets.US_ASCII)
        IPV6 -> InetAddress.getByAddress(payload).hostAddress
        else -> throw BridgeException()
    }

    private fun readReply(input: DataInputStream): ByteArray {
        val header = ByteArray(4)
        input.readFully(header)
        if ((header[0].toInt() and 0xff) != SOCKS_VERSION || (header[2].toInt() and 0xff) != 0) throw BridgeException()
        val address = when (header[3].toInt() and 0xff) {
            IPV4 -> ByteArray(4).also(input::readFully)
            DOMAIN -> ByteArray(1).also(input::readFully).let { length -> length + ByteArray(length[0].toInt() and 0xff).also(input::readFully) }
            IPV6 -> ByteArray(16).also(input::readFully)
            else -> throw BridgeException()
        }
        val port = ByteArray(2).also(input::readFully)
        return header + address + port
    }

    private fun writeLocalReply(output: DataOutputStream, status: Int) {
        output.write(byteArrayOf(SOCKS_VERSION.toByte(), status.toByte(), 0, IPV4.toByte(), 0, 0, 0, 0, 0, 0))
        output.flush()
    }

    private fun recordFailure(host: String?, failure: Failure) {
        if (running.get()) normalizeHost(host)?.let { failuresByHost[it] = failure }
    }

    private fun normalizeHost(host: String?): String? = host?.trim()?.trim('[', ']')?.lowercase()?.takeIf(String::isNotBlank)

    private fun parseBoundEndpoint(reply: ByteArray): InetSocketAddress? = runCatching {
        if (reply.size < 10) return null
        val atyp = reply[3].toInt() and 0xff
        val (host, portOffset) = when (atyp) {
            IPV4 -> InetAddress.getByAddress(reply.copyOfRange(4, 8)).hostAddress to 8
            DOMAIN -> {
                val len = reply[4].toInt() and 0xff
                String(reply, 5, len, Charsets.US_ASCII) to (5 + len)
            }
            IPV6 -> InetAddress.getByAddress(reply.copyOfRange(4, 20)).hostAddress to 20
            else -> return null
        }
        val port = ((reply[portOffset].toInt() and 0xff) shl 8) or (reply[portOffset + 1].toInt() and 0xff)
        if (port !in 1..65535) return null
        val resolvedHost = if (host == "0.0.0.0" || host == "::" || host == "0:0:0:0:0:0:0:0") upstreamHost else host
        InetSocketAddress(resolvedHost, port)
    }.getOrNull()

    private fun relayUdpAssociate(
        client: Socket,
        upstream: Socket,
        clientIn: InputStream,
        clientOut: DataOutputStream,
        upstreamIn: InputStream,
        upstreamUdp: InetSocketAddress,
    ) {
        val localUdp = DatagramSocket(0, InetAddress.getByName("127.0.0.1")).apply { soTimeout = 1_000 }
        val remoteUdp = DatagramSocket().apply { soTimeout = 1_000 }
        datagramSockets.add(localUdp)
        datagramSockets.add(remoteUdp)
        val active = AtomicBoolean(true)
        val lastClientPeer = AtomicReference<InetSocketAddress?>(null)
        try {
            val port = localUdp.localPort
            clientOut.write(
                byteArrayOf(
                    SOCKS_VERSION.toByte(), SUCCEEDED.toByte(), 0, IPV4.toByte(),
                    127, 0, 0, 1,
                    (port ushr 8).toByte(), port.toByte(),
                ),
            )
            clientOut.flush()

            val toUpstream = io.submit {
                val buf = ByteArray(65_507)
                while (active.get() && running.get()) {
                    try {
                        val packet = DatagramPacket(buf, buf.size)
                        localUdp.receive(packet)
                        lastClientPeer.set(InetSocketAddress(packet.address, packet.port))
                        remoteUdp.send(DatagramPacket(packet.data, packet.offset, packet.length, upstreamUdp))
                    } catch (_: SocketTimeoutException) {
                        // Poll active flag.
                    } catch (_: Exception) {
                        break
                    }
                }
            }
            val toClient = io.submit {
                val buf = ByteArray(65_507)
                while (active.get() && running.get()) {
                    try {
                        val packet = DatagramPacket(buf, buf.size)
                        remoteUdp.receive(packet)
                        val peer = lastClientPeer.get() ?: continue
                        localUdp.send(DatagramPacket(packet.data, packet.offset, packet.length, peer))
                    } catch (_: SocketTimeoutException) {
                        // Poll active flag.
                    } catch (_: Exception) {
                        break
                    }
                }
            }
            // RFC 1928: UDP association lives until either TCP control connection closes.
            val watchUpstream = io.submit {
                runCatching {
                    val b = ByteArray(64)
                    while (active.get() && upstreamIn.read(b) != -1) Unit
                }
                active.set(false)
                runCatching { client.close() }
            }
            client.soTimeout = IDLE_TIMEOUT_MS
            upstream.soTimeout = IDLE_TIMEOUT_MS
            val b = ByteArray(64)
            runCatching { while (active.get() && clientIn.read(b) != -1) Unit }
            active.set(false)
            runCatching { localUdp.close() }
            runCatching { remoteUdp.close() }
            runCatching { toUpstream.cancel(true) }
            runCatching { toClient.cancel(true) }
            runCatching { watchUpstream.cancel(true) }
        } finally {
            active.set(false)
            datagramSockets.remove(localUdp)
            datagramSockets.remove(remoteUdp)
            runCatching { localUdp.close() }
            runCatching { remoteUdp.close() }
        }
    }

    private fun relay(client: Socket, upstream: Socket, clientIn: InputStream, upstreamIn: InputStream) {
        val lastActivity = AtomicLong(System.nanoTime())
        val forwardDone = CountDownLatch(1)
        val reverse = io.submit {
            try {
                pump(upstreamIn, client.getOutputStream(), lastActivity)
                client.shutdownOutput()
                // The site hung up: give the browser a moment to do the same.
                if (!forwardDone.await(lingerTimeoutMs.toLong(), TimeUnit.MILLISECONDS)) {
                    client.close()
                    upstream.close()
                }
            } catch (_: Exception) {
                // Unblock the forward direction so the connection slot is freed now.
                runCatching { client.close() }
                runCatching { upstream.close() }
            }
        }
        try {
            pump(clientIn, upstream.getOutputStream(), lastActivity)
        } finally {
            forwardDone.countDown()
        }
        // The browser hung up (e.g. a closed tab): drain briefly, then let the
        // caller close both sockets even if the proxy ignores the half-close.
        runCatching { upstream.shutdownOutput() }
        runCatching { reverse.get(lingerTimeoutMs.toLong(), TimeUnit.MILLISECONDS) }
    }

    /** Copies until EOF. A quiet direction is only idle if the other one is quiet too. */
    private fun pump(input: InputStream, output: OutputStream, lastActivity: AtomicLong) {
        val buffer = ByteArray(8 * 1024)
        while (true) {
            val count = try {
                input.read(buffer)
            } catch (timeout: SocketTimeoutException) {
                if (System.nanoTime() - lastActivity.get() >= idleTimeoutMs * 1_000_000L) throw timeout
                continue
            }
            if (count < 0) return
            output.write(buffer, 0, count)
            output.flush()
            lastActivity.set(System.nanoTime())
        }
    }

    override fun close() {
        synchronized(lifecycle) {
            val wasActive = running.getAndSet(false) || server != null
            runCatching { server?.close() }
            server = null
            sockets.toList().forEach { runCatching { it.close() } }
            sockets.clear()
            datagramSockets.toList().forEach { runCatching { it.close() } }
            datagramSockets.clear()
            failuresByHost.clear()
            if (wasActive || !io.isShutdown) io.shutdownNow()
        }
    }

    private class BridgeException : Exception()

    private companion object {
        const val SOCKS_VERSION = 5
        const val NO_AUTH = 0
        const val USER_PASSWORD = 2
        const val AUTH_VERSION = 1
        const val NO_ACCEPTABLE_METHOD = 0xff
        const val CONNECT = 1
        const val UDP_ASSOCIATE = 3
        const val IPV4 = 1
        const val DOMAIN = 3
        const val IPV6 = 4
        const val SUCCEEDED = 0
        const val GENERAL_FAILURE = 1
        const val COMMAND_NOT_SUPPORTED = 7
        const val CONNECT_TIMEOUT_MS = 12_000
        const val HANDSHAKE_TIMEOUT_MS = 20_000
        const val IDLE_TIMEOUT_MS = 300_000
        const val LINGER_TIMEOUT_MS = 5_000
        // Gecko keeps many connections alive across tabs; a low cap shows up as
        // "connection refused" on every new site once it is reached.
        const val MAX_CONNECTIONS = 512
        const val THREAD_STACK_BYTES = 256L * 1024
        const val ACCEPT_BACKLOG = 128
    }
}

package com.proxyplatform.browser

import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Socks5ProxyBridgeTest {
    @Test
    fun preservesPayloadCoalescedWithBothConnectRequestAndReply() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val failure = AtomicReference<Throwable?>(null)
            val worker = thread(name = "coalesced-socks-upstream") {
                try {
                    server.accept().use { socket ->
                        socket.soTimeout = 5_000
                        val input = DataInputStream(socket.getInputStream())
                        val output = socket.getOutputStream()
                        assertEquals(5, input.readUnsignedByte())
                        ByteArray(input.readUnsignedByte()).also(input::readFully)
                        output.write(byteArrayOf(5, 0))
                        output.flush()
                        assertArrayEquals(byteArrayOf(5, 1, 0, 3), ByteArray(4).also(input::readFully))
                        ByteArray(input.readUnsignedByte()).also(input::readFully)
                        input.readUnsignedShort()
                        output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 0) + "welcome".toByteArray())
                        output.flush()
                        val payload = ByteArray(5).also(input::readFully)
                        assertEquals("hello", payload.toString(Charsets.US_ASCII))
                        output.write(payload)
                        output.flush()
                    }
                } catch (error: Throwable) { failure.set(error) }
            }
            val bridge = Socks5ProxyBridge("127.0.0.1", server.localPort, "", "")
            try {
                Socket("127.0.0.1", bridge.start()).use { client ->
                    client.soTimeout = 5_000
                    val input = DataInputStream(client.getInputStream())
                    val output = client.getOutputStream()
                    output.write(byteArrayOf(5, 1, 0))
                    output.flush()
                    assertArrayEquals(byteArrayOf(5, 0), ByteArray(2).also(input::readFully))
                    val host = "example.com".toByteArray()
                    output.write(
                        byteArrayOf(5, 1, 0, 3, host.size.toByte()) + host +
                            byteArrayOf(1, 0xbb.toByte()) + "hello".toByteArray(),
                    )
                    output.flush()
                    assertArrayEquals(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 0), ByteArray(10).also(input::readFully))
                    assertEquals("welcomehello", ByteArray(12).also(input::readFully).toString(Charsets.US_ASCII))
                }
            } finally {
                bridge.close()
                server.close()
                worker.join(6_000)
            }
            assertFalse(worker.isAlive)
            assertNull(failure.get())
        }
    }

    @Test
    fun authenticatedUpstreamReceivesCredentialsAndTunnelsTraffic() {
        val upstreamServer = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val serverFailure = AtomicReference<Throwable?>(null)
        val upstreamThread = thread(name = "fake-socks5-upstream") {
            try {
                upstreamServer.accept().use { socket ->
                    socket.soTimeout = 5_000
                    val input = DataInputStream(socket.getInputStream())
                    val output = DataOutputStream(socket.getOutputStream())

                    assertEquals(5, input.readUnsignedByte())
                    val methods = ByteArray(input.readUnsignedByte()).also(input::readFully)
                    assertTrue(2 in methods.map { it.toInt() and 0xff })
                    output.write(byteArrayOf(5, 2))
                    output.flush()

                    assertEquals(1, input.readUnsignedByte())
                    val username = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
                    val password = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
                    assertEquals("kun-test-user", username)
                    assertEquals("kun-test-password", password)
                    output.write(byteArrayOf(1, 0))
                    output.flush()

                    val request = ByteArray(4).also(input::readFully)
                    assertArrayEquals(byteArrayOf(5, 1, 0, 3), request)
                    val hostLength = input.readUnsignedByte()
                    val host = ByteArray(hostLength).also(input::readFully).toString(Charsets.US_ASCII)
                    assertEquals("example.com", host)
                    assertEquals(443, input.readUnsignedShort())
                    output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0x12, 0x34))
                    output.flush()

                    val payload = ByteArray(5).also(input::readFully)
                    assertEquals("hello", payload.toString(Charsets.US_ASCII))
                    output.write("world".toByteArray(Charsets.US_ASCII))
                    output.flush()
                }
            } catch (failure: Throwable) {
                serverFailure.set(failure)
            }
        }

        val bridge = Socks5ProxyBridge("127.0.0.1", upstreamServer.localPort, "kun-test-user", "kun-test-password")
        var client: Socket? = null
        try {
            val localPort = bridge.start()
            client = Socket("127.0.0.1", localPort).apply { soTimeout = 5_000 }
            val input = DataInputStream(client.getInputStream())
            val output = DataOutputStream(client.getOutputStream())

            output.write(byteArrayOf(5, 1, 0))
            output.flush()
            assertArrayEquals(byteArrayOf(5, 0), ByteArray(2).also(input::readFully))

            val host = "example.com".toByteArray(Charsets.US_ASCII)
            output.write(byteArrayOf(5, 1, 0, 3, host.size.toByte()) + host + byteArrayOf(1, 0xbb.toByte()))
            output.flush()
            val replyHeader = ByteArray(4).also(input::readFully)
            assertArrayEquals("bridge=${bridge.failureMessageFor("example.com")}; upstream=${serverFailure.get()}", byteArrayOf(5, 0, 0, 1), replyHeader)
            ByteArray(6).also(input::readFully) // bound IPv4 address and port

            output.write("hello".toByteArray(Charsets.US_ASCII))
            output.flush()
            assertEquals("world", ByteArray(5).also(input::readFully).toString(Charsets.US_ASCII))
            client.close()
            client = null
            upstreamThread.join(5_000)
            assertFalse("fake proxy should finish", upstreamThread.isAlive)
            assertNull("fake upstream error: ${serverFailure.get()}", serverFailure.get())
            assertNull(bridge.failureMessageFor("example.com"))
            assertNull(bridge.failureMessageFor("other.example"))
        } finally {
            runCatching { client?.close() }
            bridge.close()
            upstreamServer.close()
            upstreamThread.join(1_000)
        }
    }

    @Test
    fun rejectedCredentialsAreReportedOnlyForTheRequestedHost() {
        val upstreamServer = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val serverFailure = AtomicReference<Throwable?>(null)
        val upstreamThread = thread(name = "fake-socks5-auth-rejection") {
            try {
                upstreamServer.accept().use { socket ->
                    socket.soTimeout = 5_000
                    val input = DataInputStream(socket.getInputStream())
                    val output = DataOutputStream(socket.getOutputStream())
                    assertEquals(5, input.readUnsignedByte())
                    val methods = ByteArray(input.readUnsignedByte()).also(input::readFully)
                    assertTrue(2 in methods.map { it.toInt() and 0xff })
                    output.write(byteArrayOf(5, 2))
                    output.flush()

                    assertEquals(1, input.readUnsignedByte())
                    val username = ByteArray(input.readUnsignedByte()).also(input::readFully)
                    val password = ByteArray(input.readUnsignedByte()).also(input::readFully)
                    assertTrue(username.isNotEmpty())
                    assertTrue(password.isNotEmpty())
                    output.write(byteArrayOf(1, 1))
                    output.flush()
                }
            } catch (failure: Throwable) {
                serverFailure.set(failure)
            }
        }

        val bridge = Socks5ProxyBridge("127.0.0.1", upstreamServer.localPort, "bad-user", "bad-password")
        var client: Socket? = null
        try {
            client = Socket("127.0.0.1", bridge.start()).apply { soTimeout = 5_000 }
            val input = DataInputStream(client.getInputStream())
            val output = DataOutputStream(client.getOutputStream())
            output.write(byteArrayOf(5, 1, 0))
            output.flush()
            assertArrayEquals(byteArrayOf(5, 0), ByteArray(2).also(input::readFully))

            val host = "example.com".toByteArray(Charsets.US_ASCII)
            output.write(byteArrayOf(5, 1, 0, 3, host.size.toByte()) + host + byteArrayOf(1, 0xbb.toByte()))
            output.flush()
            assertArrayEquals(byteArrayOf(5, 1, 0, 1, 0, 0, 0, 0, 0, 0), ByteArray(10).also(input::readFully))
            upstreamThread.join(5_000)
            assertFalse("fake proxy should finish", upstreamThread.isAlive)
            assertNull("fake upstream error: ${serverFailure.get()}", serverFailure.get())
            assertTrue(bridge.failureMessageFor("example.com")?.contains("بيانات الدخول") == true)
            assertNull(bridge.failureMessageFor("another.example"))
        } finally {
            runCatching { client?.close() }
            bridge.close()
            upstreamServer.close()
            upstreamThread.join(1_000)
        }
    }

    @Test
    fun manySimultaneousTunnelsAreAllAccepted() {
        // Several tabs with offer walls easily hold more than 32 keep-alive connections.
        FakeUpstream { _, _ -> }.use { upstream ->
            Socks5ProxyBridge("127.0.0.1", upstream.port, "", "").use { bridge ->
                val port = bridge.start()
                val clients = mutableListOf<Socket>()
                try {
                    repeat(300) { clients += openTunnel(port) }
                    assertEquals(300, bridge.activeConnections)
                } finally {
                    clients.forEach { runCatching { it.close() } }
                }
            }
        }
    }

    @Test
    fun oneWayTransferOutlivesTheIdleTimeout() {
        FakeUpstream { _, output ->
            repeat(10) {
                Thread.sleep(100)
                output.write('x'.code)
                output.flush()
            }
        }.use { upstream ->
            Socks5ProxyBridge("127.0.0.1", upstream.port, "", "", idleTimeoutMs = 300).use { bridge ->
                openTunnel(bridge.start()).use { client ->
                    val received = ByteArray(10).also(DataInputStream(client.getInputStream())::readFully)
                    assertEquals("xxxxxxxxxx", received.toString(Charsets.US_ASCII))
                }
            }
        }
    }

    @Test
    fun idleTunnelClosesWithoutBlamingTheSite() {
        FakeUpstream { _, _ -> }.use { upstream ->
            Socks5ProxyBridge("127.0.0.1", upstream.port, "", "", idleTimeoutMs = 200).use { bridge ->
                openTunnel(bridge.start()).use { client ->
                    assertEquals(-1, client.getInputStream().read())
                }
                assertNull(bridge.failureMessageFor("example.com"))
            }
        }
    }

    @Test
    fun browserHangUpFreesTheSlotEvenIfTheProxyStaysOpen() {
        FakeUpstream { _, _ -> }.use { upstream ->
            Socks5ProxyBridge("127.0.0.1", upstream.port, "", "", lingerTimeoutMs = 200).use { bridge ->
                openTunnel(bridge.start()).close()
                assertSlotsFreed(bridge)
            }
        }
    }

    @Test
    fun siteHangUpFreesTheSlotEvenIfTheBrowserStaysOpen() {
        FakeUpstream { _, output -> output.close() }.use { upstream ->
            Socks5ProxyBridge("127.0.0.1", upstream.port, "", "", lingerTimeoutMs = 200).use { bridge ->
                openTunnel(bridge.start()).use { client ->
                    assertEquals(-1, client.getInputStream().read())
                    assertSlotsFreed(bridge)
                }
            }
        }
    }

    private fun assertSlotsFreed(bridge: Socks5ProxyBridge) {
        val deadline = System.currentTimeMillis() + 3_000
        while (bridge.activeConnections != 0 && System.currentTimeMillis() < deadline) Thread.sleep(20)
        assertEquals(0, bridge.activeConnections)
    }

    private fun openTunnel(port: Int): Socket {
        val client = Socket("127.0.0.1", port).apply { soTimeout = 5_000 }
        val input = DataInputStream(client.getInputStream())
        val output = client.getOutputStream()
        output.write(byteArrayOf(5, 1, 0))
        output.flush()
        assertArrayEquals(byteArrayOf(5, 0), ByteArray(2).also(input::readFully))
        val host = "example.com".toByteArray()
        output.write(byteArrayOf(5, 1, 0, 3, host.size.toByte()) + host + byteArrayOf(1, 0xbb.toByte()))
        output.flush()
        assertArrayEquals(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 0), ByteArray(10).also(input::readFully))
        return client
    }

    /** Accepts any number of CONNECTs, runs [afterConnect], then leaves the socket open. */
    private class FakeUpstream(
        private val afterConnect: (DataInputStream, java.io.OutputStream) -> Unit,
    ) : AutoCloseable {
        private val server = ServerSocket(0, 200, InetAddress.getByName("127.0.0.1"))
        private val accepted = java.util.concurrent.ConcurrentLinkedQueue<Socket>()
        val port = server.localPort

        init {
            thread(isDaemon = true) {
                runCatching {
                    while (true) {
                        val socket = server.accept()
                        accepted += socket
                        thread(isDaemon = true) {
                            runCatching {
                                val input = DataInputStream(socket.getInputStream())
                                val output = socket.getOutputStream()
                                input.readUnsignedByte()
                                ByteArray(input.readUnsignedByte()).also(input::readFully)
                                output.write(byteArrayOf(5, 0))
                                output.flush()
                                ByteArray(4).also(input::readFully)
                                ByteArray(input.readUnsignedByte()).also(input::readFully)
                                input.readUnsignedShort()
                                output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 0))
                                output.flush()
                                afterConnect(input, output)
                            }
                        }
                    }
                }
            }
        }

        override fun close() {
            server.close()
            accepted.forEach { runCatching { it.close() } }
        }
    }
}

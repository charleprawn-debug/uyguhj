package com.proxyplatform.browser

import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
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
    fun udpAssociateRelaysDatagramsBidirectionallyWhenEnabled() {
        val upstreamTcp = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val upstreamUdp = DatagramSocket(0, InetAddress.getByName("127.0.0.1")).apply { soTimeout = 5_000 }
        val serverFailure = AtomicReference<Throwable?>(null)
        val upstreamThread = thread(name = "fake-socks5-udp-upstream") {
            try {
                upstreamTcp.accept().use { socket ->
                    socket.soTimeout = 5_000
                    val input = DataInputStream(socket.getInputStream())
                    val output = DataOutputStream(socket.getOutputStream())
                    assertEquals(5, input.readUnsignedByte())
                    ByteArray(input.readUnsignedByte()).also(input::readFully)
                    output.write(byteArrayOf(5, 0))
                    output.flush()

                    // Expect UDP ASSOCIATE (CMD = 3)
                    assertArrayEquals(byteArrayOf(5, 3, 0, 1), ByteArray(4).also(input::readFully))
                    ByteArray(6).also(input::readFully)
                    val udpPort = upstreamUdp.localPort
                    output.write(
                        byteArrayOf(
                            5, 0, 0, 1, 127, 0, 0, 1,
                            (udpPort ushr 8).toByte(), (udpPort and 0xff).toByte(),
                        ),
                    )
                    output.flush()

                    // Echo one SOCKS5 UDP datagram back to the bridge
                    val buf = ByteArray(256)
                    val packet = DatagramPacket(buf, buf.size)
                    upstreamUdp.receive(packet)
                    val received = packet.data.copyOfRange(packet.offset, packet.offset + packet.length)
                    val replyBytes = received.copyOfRange(0, 10) + "pong".toByteArray(Charsets.US_ASCII)
                    upstreamUdp.send(DatagramPacket(replyBytes, replyBytes.size, packet.socketAddress))

                    // Hold control socket until client closes it
                    while (input.read() >= 0) { }
                }
            } catch (failure: Throwable) {
                serverFailure.set(failure)
            }
        }

        val bridge = Socks5ProxyBridge("127.0.0.1", upstreamTcp.localPort, "", "", udpEnabled = true)
        var clientTcp: Socket? = null
        var clientUdp: DatagramSocket? = null
        try {
            clientTcp = Socket("127.0.0.1", bridge.start()).apply { soTimeout = 5_000 }
            val input = DataInputStream(clientTcp.getInputStream())
            val output = DataOutputStream(clientTcp.getOutputStream())
            output.write(byteArrayOf(5, 1, 0))
            output.flush()
            assertArrayEquals(byteArrayOf(5, 0), ByteArray(2).also(input::readFully))

            output.write(byteArrayOf(5, 3, 0, 1, 0, 0, 0, 0, 0, 0))
            output.flush()
            val replyHeader = ByteArray(4).also(input::readFully)
            assertArrayEquals(byteArrayOf(5, 0, 0, 1), replyHeader)
            val boundIp = ByteArray(4).also(input::readFully)
            assertArrayEquals(byteArrayOf(127, 0, 0, 1), boundIp)
            val boundPort = input.readUnsignedShort()
            assertTrue(boundPort in 1..65535)

            clientUdp = DatagramSocket().apply { soTimeout = 5_000 }
            val payload = byteArrayOf(0, 0, 0, 1, 1, 1, 1, 1, 0, 53) + "ping".toByteArray(Charsets.US_ASCII)
            clientUdp.send(DatagramPacket(payload, payload.size, InetSocketAddress("127.0.0.1", boundPort)))

            val respBuf = ByteArray(256)
            val respPacket = DatagramPacket(respBuf, respBuf.size)
            clientUdp.receive(respPacket)
            val respBody = String(respPacket.data, respPacket.offset + 10, respPacket.length - 10, Charsets.US_ASCII)
            assertEquals("pong", respBody)

            clientTcp.close()
            clientTcp = null
            upstreamThread.join(5_000)
            assertFalse(upstreamThread.isAlive)
            assertNull("upstream error: ${serverFailure.get()}", serverFailure.get())
        } finally {
            runCatching { clientUdp?.close() }
            runCatching { clientTcp?.close() }
            bridge.close()
            runCatching { upstreamUdp.close() }
            runCatching { upstreamTcp.close() }
            upstreamThread.join(1_000)
        }
    }
}

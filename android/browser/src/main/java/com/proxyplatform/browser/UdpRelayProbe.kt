package com.proxyplatform.browser

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.security.SecureRandom

/** One STUN round trip through a SOCKS5 UDP relay: proof that datagrams go out and come back. */
internal object UdpRelayProbe {
    private val stunServers = listOf("stun.l.google.com" to 19302, "stun.cloudflare.com" to 3478)
    private val magicCookie = byteArrayOf(0x21, 0x12, 0xA4.toByte(), 0x42)

    fun relaysDatagrams(relay: InetSocketAddress, attempts: Int = 3, timeoutMs: Int = 1_500): Boolean = runCatching {
        val transactionId = ByteArray(12).also(SecureRandom()::nextBytes)
        // STUN Binding Request: type, zero length, magic cookie, transaction id.
        val request = byteArrayOf(0, 1, 0, 0) + magicCookie + transactionId
        DatagramSocket().use { socket ->
            socket.soTimeout = timeoutMs
            val buffer = ByteArray(1_500)
            repeat(attempts) {
                for ((host, port) in stunServers) {
                    val packet = wrap(host, port, request)
                    socket.send(DatagramPacket(packet, packet.size, relay))
                }
                val deadline = System.nanoTime() + timeoutMs * 1_000_000L
                while (System.nanoTime() < deadline) {
                    val response = DatagramPacket(buffer, buffer.size)
                    try {
                        socket.receive(response)
                    } catch (_: SocketTimeoutException) {
                        break
                    }
                    if (isBindingSuccess(buffer.copyOf(response.length), transactionId)) return@runCatching true
                }
            }
            false
        }
    }.getOrDefault(false)

    /** SOCKS5 UDP header with a domain target, so the proxy does the DNS lookup. */
    private fun wrap(host: String, port: Int, payload: ByteArray): ByteArray {
        val name = host.toByteArray(Charsets.US_ASCII)
        return byteArrayOf(0, 0, 0, 3, name.size.toByte()) + name +
            byteArrayOf((port ushr 8).toByte(), port.toByte()) + payload
    }

    fun isBindingSuccess(datagram: ByteArray, transactionId: ByteArray): Boolean {
        if (datagram.size < 10 || datagram[2].toInt() != 0) return false
        val headerSize = when (datagram[3].toInt()) {
            1 -> 10
            3 -> 7 + (datagram[4].toInt() and 0xff)
            4 -> 22
            else -> return false
        }
        if (datagram.size < headerSize + 20) return false
        val stun = datagram.copyOfRange(headerSize, headerSize + 20)
        return stun[0].toInt() == 1 && stun[1].toInt() == 1 &&
            stun.copyOfRange(4, 8).contentEquals(magicCookie) &&
            stun.copyOfRange(8, 20).contentEquals(transactionId)
    }
}

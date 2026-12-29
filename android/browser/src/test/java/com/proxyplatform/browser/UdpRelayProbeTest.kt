package com.proxyplatform.browser

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import kotlin.concurrent.thread

class UdpRelayProbeTest {
    /** A fake relay that answers each datagram with [reply], or stays silent when it returns null. */
    private fun probe(reply: (ByteArray) -> ByteArray?): Boolean {
        DatagramSocket(0, InetAddress.getByName("127.0.0.1")).use { relay ->
            thread(isDaemon = true) {
                runCatching {
                    while (true) {
                        val packet = DatagramPacket(ByteArray(1_500), 1_500)
                        relay.receive(packet)
                        reply(packet.data.copyOf(packet.length))?.let {
                            relay.send(DatagramPacket(it, it.size, packet.socketAddress))
                        }
                    }
                }
            }
            return UdpRelayProbe.relaysDatagrams(InetSocketAddress("127.0.0.1", relay.localPort), attempts = 2, timeoutMs = 200)
        }
    }

    private fun answer(request: ByteArray, type: Byte): ByteArray {
        val stun = request.copyOfRange(request.size - 20, request.size)
        stun[0] = type
        return byteArrayOf(0, 0, 0, 1, 8, 8, 8, 8, 0x4b, 0x66) + stun
    }

    @Test fun acceptsARelayThatBringsAnAnswerBack() = assertTrue(probe { answer(it, 1) })

    @Test fun rejectsASilentRelay() = assertFalse(probe { null })

    @Test fun rejectsAnEchoOrAnUnrelatedAnswer() {
        assertFalse(probe { it })
        assertFalse(probe { answer(it, 1).also { bytes -> bytes[bytes.size - 1] = (bytes.last() + 1).toByte() } })
    }
}

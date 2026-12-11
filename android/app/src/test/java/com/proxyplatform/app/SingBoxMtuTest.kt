package com.proxyplatform.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SingBoxMtuTest {
    @Test fun defaultTunMtuIsInMobileRange() {
        assertTrue(SingBoxConfig.TUN_MTU in 1380..1400)
    }

    @Test fun clampTunMtuRejectsLowTunnelValuesLike1238AndClampsToRange() {
        assertEquals(SingBoxConfig.TUN_MTU, SingBoxConfig.clampTunMtu(0))
        assertEquals(SingBoxConfig.TUN_MTU, SingBoxConfig.clampTunMtu(1238))
        assertEquals(SingBoxConfig.TUN_MTU, SingBoxConfig.clampTunMtu(1280))
        assertEquals(SingBoxConfig.TUN_MTU, SingBoxConfig.clampTunMtu(1500))
        assertEquals(1380, SingBoxConfig.clampTunMtu(1380))
        assertEquals(1392, SingBoxConfig.clampTunMtu(1392))
        assertEquals(1400, SingBoxConfig.clampTunMtu(1400))
    }

    @Test fun tunMtuForProfileIsDeterministicEvenAndInMobileRange() {
        assertEquals(SingBoxConfig.TUN_MTU, SingBoxConfig.tunMtuForProfile(null))
        assertEquals(SingBoxConfig.TUN_MTU, SingBoxConfig.tunMtuForProfile("   "))

        val values = (0 until 50).map { id ->
            val mtu = SingBoxConfig.tunMtuForProfile("profile-$id")
            assertTrue("MTU $mtu out of mobile range", mtu in 1380..1400)
            assertEquals("MTU $mtu should be even", 0, mtu % 2)
            assertEquals(mtu, SingBoxConfig.tunMtuForProfile("profile-$id"))
            mtu
        }
        assertTrue("Different profiles should span multiple mobile MTU values", values.toSet().size > 1)
    }
}

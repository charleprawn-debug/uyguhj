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
}

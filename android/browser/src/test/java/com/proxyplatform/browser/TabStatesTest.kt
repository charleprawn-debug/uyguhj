package com.proxyplatform.browser

import org.junit.Assert.assertEquals
import org.junit.Test

class TabStatesTest {
    @Test fun roundTripsAndDropsOversizedStates() {
        val small = SavedTabState("https://example.com/a", "{\"scrolldata\":1}")
        val huge = SavedTabState("https://example.com/b", "x".repeat(200_001))
        assertEquals(listOf(small), TabStates.decode(TabStates.encode(listOf(small, huge))))
    }
}

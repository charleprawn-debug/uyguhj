package com.proxyplatform.browser

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Debug
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.security.MessageDigest

/**
 * Lightweight runtime string decoding so static `strings` scans on classes.dex
 * do not trivially expose anti-tampering and instrumentation indicators.
 */
internal object ObfuscatedStrings {
    private const val MASK = 0x5A

    internal fun decode(encoded: IntArray): String {
        val chars = CharArray(encoded.size) { idx -> (encoded[idx] xor MASK).toChar() }
        return String(chars)
    }

    // "/proc/self/status"
    val PROC_SELF_STATUS: String get() = decode(intArrayOf(117, 42, 40, 53, 57, 117, 41, 63, 54, 60, 117, 41, 46, 59, 46, 47, 41))
    // "/proc/self/maps"
    val PROC_SELF_MAPS: String get() = decode(intArrayOf(117, 42, 40, 53, 57, 117, 41, 63, 54, 60, 117, 55, 59, 42, 41))
    // "/proc/net/tcp"
    val PROC_NET_TCP: String get() = decode(intArrayOf(117, 42, 40, 53, 57, 117, 52, 63, 46, 117, 46, 57, 42))
    // "/proc/net/tcp6"
    val PROC_NET_TCP6: String get() = decode(intArrayOf(117, 42, 40, 53, 57, 117, 52, 63, 46, 117, 46, 57, 42, 108))
    // "tracerpid:"
    val TRACER_PID_KEY: String get() = decode(intArrayOf(46, 40, 59, 57, 63, 40, 42, 51, 62, 96))
    // "com.proxyplatform.browser"
    val EXPECTED_PACKAGE: String get() = decode(intArrayOf(57, 53, 55, 116, 42, 40, 53, 34, 35, 42, 54, 59, 46, 60, 53, 40, 55, 116, 56, 40, 53, 45, 41, 63, 40))

    val HOOK_TOKENS: List<String>
        get() = listOf(
            // "frida"
            decode(intArrayOf(60, 40, 51, 62, 59)),
            // "xposed"
            decode(intArrayOf(34, 42, 53, 41, 63, 62)),
            // "lsposed"
            decode(intArrayOf(54, 41, 42, 53, 41, 63, 62)),
            // "edxposed"
            decode(intArrayOf(63, 62, 34, 42, 53, 41, 63, 62)),
            // "substrate"
            decode(intArrayOf(41, 47, 56, 41, 46, 40, 59, 46, 63)),
            // "libgadget"
            decode(intArrayOf(54, 51, 56, 61, 59, 62, 61, 63, 46)),
            // "riru"
            decode(intArrayOf(40, 51, 40, 47)),
            // "zygisk"
            decode(intArrayOf(32, 35, 61, 51, 41, 49)),
        )

    val FRIDA_HEX_PORTS: Set<String>
        get() = setOf(
            // "69a2" (27042)
            decode(intArrayOf(108, 99, 59, 104)),
            // "69a3" (27043)
            decode(intArrayOf(108, 99, 59, 105)),
        )
}

/** Pure JVM-testable security inspection parsers. */
internal object SecurityInspectors {
    fun hasTracerPid(procStatusContent: String): Boolean {
        val key = ObfuscatedStrings.TRACER_PID_KEY
        for (rawLine in procStatusContent.lineSequence()) {
            val line = rawLine.trim().lowercase()
            if (line.startsWith(key)) {
                val pid = line.substring(key.length).trim().toIntOrNull() ?: 0
                if (pid > 0) return true
            }
        }
        return false
    }

    fun hasInstrumentationInMaps(procMapsContent: String): Boolean {
        val lower = procMapsContent.lowercase()
        return ObfuscatedStrings.HOOK_TOKENS.any { token -> lower.contains(token) }
    }

    fun hasFridaListeningPort(procNetTcpContent: String): Boolean {
        val ports = ObfuscatedStrings.FRIDA_HEX_PORTS
        for (rawLine in procNetTcpContent.lineSequence()) {
            val cols = rawLine.trim().split(Regex("\\s+"))
            if (cols.size < 4) continue
            val localAddr = cols[1].lowercase()
            val state = cols[3].lowercase()
            if (state != "0a") continue
            val portHex = localAddr.substringAfterLast(':', "")
            if (portHex in ports) return true
        }
        return false
    }

    fun normalizeCertSha256(raw: String): String =
        raw.trim().replace(":", "").replace(" ", "").lowercase()

    fun isSignatureMatching(actualSha256List: List<String>, expectedSha256: String): Boolean {
        val expected = normalizeCertSha256(expectedSha256)
        if (expected.isEmpty()) return true
        return actualSha256List.any { normalizeCertSha256(it) == expected }
    }
}

/**
 * Release-only anti-tampering, anti-debugging, and anti-instrumentation guard.
 * Debug builds and JVM unit tests bypass runtime blocking so development and CI
 * remain unaffected while release APKs fail closed against reverse engineering.
 */
internal object AppSecurityGuard {
    var compromised by mutableStateOf(false)
        private set

    fun hardenWindow(activity: ComponentActivity) {
        if (!BuildConfig.DEBUG) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
    }

    fun verifyRuntime(context: Context): Boolean {
        if (BuildConfig.DEBUG) return true
        if (compromised) return false
        val ok = !isDebuggableRuntime(context) &&
            !isPackageTampered(context) &&
            isSigningCertificateValid(context) &&
            !isTracerAttached() &&
            !isHookingFrameworkPresent()
        if (!ok) {
            compromised = true
        }
        return ok
    }

    private fun isDebuggableRuntime(context: Context): Boolean {
        val flagDebuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        return flagDebuggable || Debug.isDebuggerConnected() || Debug.waitingForDebugger()
    }

    private fun isPackageTampered(context: Context): Boolean =
        context.packageName != ObfuscatedStrings.EXPECTED_PACKAGE

    @Suppress("DEPRECATION")
    private fun isSigningCertificateValid(context: Context): Boolean {
        val expected = BuildConfig.EXPECTED_SIGNING_CERT_SHA256
        if (expected.isBlank()) return true
        return runCatching {
            val pm = context.packageManager
            val certBytesList: List<ByteArray> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val info = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                val signingInfo = info.signingInfo ?: return@runCatching false
                val signatures = if (signingInfo.hasMultipleSigners()) {
                    signingInfo.apkContentsSigners
                } else {
                    signingInfo.signingCertificateHistory
                }
                signatures?.map { it.toByteArray() }.orEmpty()
            } else {
                val info = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
                info.signatures?.map { it.toByteArray() }.orEmpty()
            }
            if (certBytesList.isEmpty()) return@runCatching false
            val hashes = certBytesList.map { sha256Hex(it) }
            SecurityInspectors.isSignatureMatching(hashes, expected)
        }.getOrDefault(false)
    }

    private fun isTracerAttached(): Boolean = runCatching {
        val statusFile = File(ObfuscatedStrings.PROC_SELF_STATUS)
        if (!statusFile.canRead()) return@runCatching false
        SecurityInspectors.hasTracerPid(statusFile.readText())
    }.getOrDefault(false)

    private fun isHookingFrameworkPresent(): Boolean {
        val mapsDetected = runCatching {
            val mapsFile = File(ObfuscatedStrings.PROC_SELF_MAPS)
            mapsFile.canRead() && SecurityInspectors.hasInstrumentationInMaps(mapsFile.readText())
        }.getOrDefault(false)
        if (mapsDetected) return true

        val tcpDetected = listOf(ObfuscatedStrings.PROC_NET_TCP, ObfuscatedStrings.PROC_NET_TCP6).any { path ->
            runCatching {
                val file = File(path)
                file.canRead() && SecurityInspectors.hasFridaListeningPort(file.readText())
            }.getOrDefault(false)
        }
        if (tcpDetected) return true

        val stackDetected = runCatching {
            val tokens = ObfuscatedStrings.HOOK_TOKENS
            Throwable().stackTrace.any { frame ->
                val className = frame.className.lowercase()
                tokens.any { token -> className.contains(token) }
            }
        }.getOrDefault(false)
        return stackDetected
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val out = StringBuilder(digest.size * 2)
        for (b in digest) {
            out.append(((b.toInt() ushr 4) and 0xF).toString(16))
            out.append((b.toInt() and 0xF).toString(16))
        }
        return out.toString()
    }
}

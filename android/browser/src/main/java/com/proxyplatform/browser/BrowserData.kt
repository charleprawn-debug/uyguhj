package com.proxyplatform.browser

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class AccountProxy(
    val id: String,
    val label: String,
    val protocol: String,
    val host: String,
    val port: Int,
    val username: String,
    val password: String,
    val status: String,
)

internal data class BrowserProfile(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val proxyId: String = "manual",
    val protocol: String,
    val host: String,
    val port: Int,
    val username: String = "",
    val password: String = "",
    val languageMode: String = "auto",
    val language: String = "",
    val timeZoneMode: String = "auto",
    val timeZone: String = "",
    val locationMode: String = "auto",
    val latitude: String = "",
    val longitude: String = "",
    val detectedCountry: String = "",
    val detectedCountryCode: String = "",
    val detectedLocale: String = "",
    val detectedTimeZone: String = "",
    val detectedLatitude: String = "",
    val detectedLongitude: String = "",
    val udpSupported: Boolean = false,
    val groupName: String = "",
    val notes: String = "",
    val tags: List<String> = emptyList(),
    val fingerprint: ProfileFingerprint? = null,
    val syncVersion: Long = 1L,
    val stateRevision: Long = 0L,
    val localStateRevision: Long = 0L,
    val stateSha256: String = "",
    val stateSizeBytes: Long = 0L,
    val stateCookieCount: Int = 0,
    val stateSyncedAt: String = "",
    val lastDeviceName: String = "",
    val updatedAt: Long = 0L,
) {
    val authenticated: Boolean get() = username.isNotBlank() || password.isNotBlank()
    val resolvedFingerprint: ProfileFingerprint
        get() = fingerprint?.takeIf { it.isLocked }
            ?: BrowserIdentity.fromProfile(id, fingerprint)
                .toProfileFingerprint(fingerprint?.devicePresetId ?: "auto", fingerprint?.deviceLabel.orEmpty())
    val needsCloudDownload: Boolean get() = stateRevision > 0L && stateRevision > localStateRevision
}

internal data class CloudProfilesPayload(
    val profiles: List<BrowserProfile>,
    val libraries: Map<String, BrowserLibrary>,
    val deletedIds: Set<String>,
)

internal data class CloudStateReceipt(
    val profileId: String,
    val revision: Long,
    val checksumSha256: String,
    val compressedSizeBytes: Long,
    val uncompressedSizeBytes: Long,
    val cookieCount: Int,
    val syncedAt: String,
)

internal data class CloudStateDownload(
    val profileId: String,
    val revision: Long,
    val unchanged: Boolean,
    val checksumSha256: String,
    val compressedSizeBytes: Long,
    val uncompressedSizeBytes: Long,
    val cookieCount: Int,
    val deviceName: String,
    val updatedAt: String,
    val archiveBytes: ByteArray?,
)

/** Auth, account proxy, and cloud browser-profile sync calls share KUN's production API. */
internal class BrowserApi(context: Context) {
    private val prefs = context.getSharedPreferences("kun_browser_account", Context.MODE_PRIVATE)
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    val isSignedIn: Boolean get() = !accessToken().isNullOrBlank()
    val email: String get() = prefs.getString("email", "").orEmpty()

    fun deviceName(): String = listOf(Build.MANUFACTURER, Build.MODEL)
        .filter { !it.isNullOrBlank() }
        .distinct()
        .joinToString(" ")
        .take(120)
        .ifBlank { "Android" }

    fun signIn(email: String, password: String) {
        val data = request("/auth/login", "POST", JSONObject().put("email", email.trim()).put("password", password), authenticated = false)
            .getJSONObject("data")
        prefs.edit()
            .putString("access_token_enc", SecretCipher.encrypt(data.getString("accessToken")))
            .putString("refresh_token_enc", SecretCipher.encrypt(data.optString("refreshToken")))
            .putString("email", email.trim().lowercase())
            .remove("access_token")
            .remove("refresh_token")
            .apply()
    }

    fun signUp(name: String, email: String, password: String) {
        request("/auth/register", "POST", JSONObject().put("email", email.trim()).put("password", password).put("fullName", name.trim()), authenticated = false)
        // The KUN API confirms new accounts at creation, then exposes access tokens from /auth/login.
        signIn(email, password)
    }

    fun loadProxies(): List<AccountProxy> {
        val rows = request("/me/proxies").optJSONArray("data") ?: JSONArray()
        return (0 until rows.length()).map { i ->
            val row = rows.getJSONObject(i)
            val location = row.opt("location")
            val locationName = if (location is JSONObject) {
                listOf(location.optString("country_name"), location.optString("country"), location.optString("city"))
                    .filter { it.isNotBlank() }.distinct().joinToString(" · ")
            } else {
                location as? String ?: ""
            }
            AccountProxy(
                id = row.optString("id"),
                label = listOf(locationName, row.optString("host"), row.optString("status")).filter { it.isNotBlank() }.joinToString(" · "),
                protocol = row.optString("protocol", "socks5").lowercase().let { if (it == "http") "http" else "socks5" },
                host = row.optString("host"),
                port = row.optInt("port"),
                username = row.optString("username"),
                password = row.optString("password"),
                status = row.optString("status", "active"),
            )
        }
    }

    fun fetchBrowserProfiles(): CloudProfilesPayload {
        val data = request("/me/browser-profiles").optJSONObject("data") ?: JSONObject()
        val rows = data.optJSONArray("profiles") ?: JSONArray()
        val profiles = mutableListOf<BrowserProfile>()
        val libraries = linkedMapOf<String, BrowserLibrary>()
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val profile = decodeCloudProfile(row)
            profiles.add(profile)
            val libObj = row.optJSONObject("library")
            if (libObj != null && libObj.length() > 0) {
                runCatching { BrowserLibraryCodec.decode(profile.id, libObj.toString()) }
                    .getOrNull()?.let { libraries[profile.id] = it }
            }
        }
        val deletedArray = data.optJSONArray("deletedIds") ?: JSONArray()
        val deletedIds = (0 until deletedArray.length()).mapNotNull {
            deletedArray.optString(it).takeIf(String::isNotBlank)
        }.toSet()
        return CloudProfilesPayload(profiles, libraries, deletedIds)
    }

    fun upsertBrowserProfile(profile: BrowserProfile, library: BrowserLibrary? = null): BrowserProfile {
        val fp = profile.resolvedFingerprint
        val body = JSONObject()
            .put("name", profile.name)
            .put("groupName", profile.groupName)
            .put("notes", profile.notes)
            .put("tags", JSONArray(profile.tags))
            .put("proxyId", profile.proxyId)
            .put("protocol", profile.protocol)
            .put("host", profile.host)
            .put("port", profile.port)
            .put("username", profile.username)
            .put("password", profile.password)
            .put("languageMode", profile.languageMode)
            .put("language", profile.language)
            .put("timeZoneMode", profile.timeZoneMode)
            .put("timeZone", profile.timeZone)
            .put("locationMode", profile.locationMode)
            .put("latitude", profile.latitude)
            .put("longitude", profile.longitude)
            .put("detectedCountry", profile.detectedCountry)
            .put("detectedCountryCode", profile.detectedCountryCode)
            .put("detectedLocale", profile.detectedLocale)
            .put("detectedTimeZone", profile.detectedTimeZone)
            .put("detectedLatitude", profile.detectedLatitude)
            .put("detectedLongitude", profile.detectedLongitude)
            .put("fingerprint", fp.toJson())
            .put("deviceName", deviceName())
        if (library != null) {
            body.put("library", JSONObject(BrowserLibraryCodec.encode(profile.id, library)))
        }
        val saved = request("/me/browser-profiles/${encodeSegment(profile.id)}", "PUT", body)
            .getJSONObject("data")
        return decodeCloudProfile(saved).copy(localStateRevision = profile.localStateRevision)
    }

    fun deleteBrowserProfile(profileId: String) {
        request("/me/browser-profiles/${encodeSegment(profileId)}", "DELETE")
    }

    fun uploadProfileState(
        profileId: String,
        packed: PackedProfileState,
        library: BrowserLibrary?,
    ): CloudStateReceipt {
        val body = JSONObject()
            .put("payloadBase64", Base64.encodeToString(packed.bytes, Base64.NO_WRAP))
            .put("checksumSha256", packed.sha256)
            .put("format", ProfileStateArchive.FORMAT)
            .put("uncompressedSizeBytes", packed.uncompressedSizeBytes)
            .put("cookieCount", packed.fileCount)
            .put("deviceName", deviceName())
        if (library != null) {
            body.put("library", JSONObject(BrowserLibraryCodec.encode(profileId, library)))
        }
        val data = request("/me/browser-profiles/${encodeSegment(profileId)}/state", "PUT", body)
            .getJSONObject("data")
        return CloudStateReceipt(
            profileId = data.optString("profileId", profileId),
            revision = data.optLong("revision", 1L),
            checksumSha256 = data.optString("checksumSha256", packed.sha256),
            compressedSizeBytes = data.optLong("compressedSizeBytes", packed.bytes.size.toLong()),
            uncompressedSizeBytes = data.optLong("uncompressedSizeBytes", packed.uncompressedSizeBytes),
            cookieCount = data.optInt("cookieCount", packed.fileCount),
            syncedAt = data.optString("syncedAt"),
        )
    }

    fun downloadProfileState(profileId: String, knownRevision: Long = 0L): CloudStateDownload? {
        val query = if (knownRevision > 0L) "?knownRevision=$knownRevision" else ""
        val path = "/me/browser-profiles/${encodeSegment(profileId)}/state$query"
        return try {
            val data = request(path, "GET").getJSONObject("data")
            val unchanged = data.optBoolean("unchanged", false)
            val b64 = data.optString("payloadBase64")
            CloudStateDownload(
                profileId = data.optString("profileId", profileId),
                revision = data.optLong("revision", knownRevision),
                unchanged = unchanged,
                checksumSha256 = data.optString("checksumSha256"),
                compressedSizeBytes = data.optLong("compressedSizeBytes", 0L),
                uncompressedSizeBytes = data.optLong("uncompressedSizeBytes", 0L),
                cookieCount = data.optInt("cookieCount", 0),
                deviceName = data.optString("deviceName"),
                updatedAt = data.optString("updatedAt"),
                archiveBytes = if (!unchanged && b64.isNotBlank()) Base64.decode(b64, Base64.DEFAULT) else null,
            )
        } catch (error: ApiHttpException) {
            if (error.statusCode == 404) null else throw error
        }
    }

    fun shareBrowserProfile(profileId: String, recipientEmail: String, transfer: Boolean): String {
        val body = JSONObject()
            .put("recipientEmail", recipientEmail.trim().lowercase())
            .put("mode", if (transfer) "transfer" else "copy")
        val data = request("/me/browser-profiles/${encodeSegment(profileId)}/share", "POST", body).getJSONObject("data")
        return data.optString("recipientEmail", recipientEmail.trim().lowercase())
    }

    fun signOut() { prefs.edit().clear().apply() }

    private fun encodeSegment(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    private fun decodeCloudProfile(j: JSONObject): BrowserProfile {
        val tagsArray = j.optJSONArray("tags") ?: JSONArray()
        val tags = (0 until tagsArray.length()).mapNotNull { tagsArray.optString(it).takeIf(String::isNotBlank) }
        val updatedIso = j.optString("updatedAt")
        val updatedMs = runCatching { if (updatedIso.isNotBlank()) Instant.parse(updatedIso).toEpochMilli() else 0L }.getOrDefault(0L)
        return BrowserProfile(
            id = j.getString("id"),
            name = j.getString("name"),
            proxyId = j.optString("proxyId", "manual"),
            protocol = j.optString("protocol", "socks5"),
            host = j.optString("host"),
            port = j.optInt("port", 0),
            username = j.optString("username"),
            password = j.optString("password"),
            languageMode = j.optString("languageMode", "auto"),
            language = j.optString("language"),
            timeZoneMode = j.optString("timeZoneMode", "auto"),
            timeZone = j.optString("timeZone"),
            locationMode = j.optString("locationMode", "auto"),
            latitude = j.optString("latitude"),
            longitude = j.optString("longitude"),
            detectedCountry = j.optString("detectedCountry"),
            detectedCountryCode = j.optString("detectedCountryCode"),
            detectedLocale = j.optString("detectedLocale"),
            detectedTimeZone = j.optString("detectedTimeZone"),
            detectedLatitude = j.optString("detectedLatitude"),
            detectedLongitude = j.optString("detectedLongitude"),
            groupName = j.optString("groupName"),
            notes = j.optString("notes"),
            tags = tags,
            fingerprint = ProfileFingerprint.fromJson(j.optJSONObject("fingerprint")),
            syncVersion = j.optLong("syncVersion", 1L),
            stateRevision = j.optLong("stateRevision", 0L),
            localStateRevision = 0L,
            stateSha256 = j.optString("stateSha256"),
            stateSizeBytes = j.optLong("stateSizeBytes", 0L),
            stateCookieCount = j.optInt("stateCookieCount", 0),
            stateSyncedAt = j.optString("stateSyncedAt"),
            lastDeviceName = j.optString("lastDeviceName"),
            updatedAt = updatedMs,
        )
    }

    private fun accessToken(): String? {
        val encrypted = prefs.getString("access_token_enc", null)
        if (!encrypted.isNullOrBlank()) return SecretCipher.decrypt(encrypted)
        val legacy = prefs.getString("access_token", null)?.takeIf(String::isNotBlank) ?: return null
        prefs.edit().putString("access_token_enc", SecretCipher.encrypt(legacy)).remove("access_token").apply()
        return legacy
    }

    private fun request(path: String, method: String = "GET", body: JSONObject? = null, authenticated: Boolean = true, allowRefresh: Boolean = true): JSONObject {
        val url = BuildConfig.API_BASE_URL.trimEnd('/') + path
        val builder = Request.Builder().url(url).header("Accept", "application/json")
        if (authenticated) accessToken()?.let { builder.header("Authorization", "Bearer $it") }
        if (body == null) builder.method(method, null) else builder.method(method, body.toString().toRequestBody(jsonType))
        val result = client.newCall(builder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            val json = if (raw.isBlank()) JSONObject() else runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
            Triple(response.code, response.isSuccessful, json)
        }
        if (result.first == 401 && authenticated && allowRefresh && refreshSession()) {
            return request(path, method, body, authenticated = true, allowRefresh = false)
        }
        if (!result.second) {
            val serverMessage = result.third.optJSONObject("error")?.optString("message").orEmpty()
            val message = when {
                result.first == 401 -> "انتهت الجلسة. سجّل الدخول من جديد."
                result.first == 409 -> serverMessage.ifBlank { "هذا الحساب موجود مسبقًا." }
                result.first == 400 && path == "/auth/register" -> "تحقق من البريد الإلكتروني وكلمة المرور (8 أحرف على الأقل)."
                else -> serverMessage.ifBlank { "تعذر الاتصال بالخادم (${result.first}). حاول مجددًا." }
            }
            throw ApiHttpException(result.first, message)
        }
        return result.third
    }

    private fun refreshSession(): Boolean = runCatching {
        val encrypted = prefs.getString("refresh_token_enc", null).orEmpty()
        if (encrypted.isBlank()) return@runCatching false
        val refreshToken = SecretCipher.decrypt(encrypted)
        val data = request(
            "/auth/refresh", "POST", JSONObject().put("refreshToken", refreshToken),
            authenticated = false, allowRefresh = false,
        ).getJSONObject("data")
        prefs.edit()
            .putString("access_token_enc", SecretCipher.encrypt(data.getString("accessToken")))
            .putString("refresh_token_enc", SecretCipher.encrypt(data.optString("refreshToken")))
            .apply()
        true
    }.getOrDefault(false)
}

internal class ApiHttpException(val statusCode: Int, message: String) : IllegalStateException(message)

/** Per-account profile storage; proxy secrets are encrypted with a device-bound Android Keystore key. */
internal class BrowserProfileStore(context: Context, accountEmail: String) {
    private val prefs = context.getSharedPreferences("kun_browser_profiles", Context.MODE_PRIVATE)
    private val storageKey = "profiles_" + Base64.encodeToString(accountEmail.trim().lowercase().toByteArray(), Base64.NO_WRAP or Base64.URL_SAFE)

    @Synchronized fun load(): List<BrowserProfile> {
        // Never silently drop corrupt/undecryptable rows, then overwrite them during a save.
        val rows = JSONArray(prefs.getString(storageKey, "[]"))
        return (0 until rows.length()).map { decode(rows.getJSONObject(it)) }
    }

    @Synchronized fun save(profile: BrowserProfile): List<BrowserProfile> {
        require(profile.name.isNotBlank()) { "سمّ ملف التصفح أولًا." }
        if (profile.proxyId != "direct") {
            require(profile.host.isNotBlank()) { "أدخل عنوان البروكسي." }
            require(profile.port in 1..65535) { "رقم المنفذ يجب أن يكون بين 1 و65535." }
            require(profile.protocol in setOf("http", "socks5")) { "اختر HTTP أو SOCKS5." }
        }
        val rows = load().toMutableList()
        val index = rows.indexOfFirst { it.id == profile.id }
        val stamped = profile.copy(
            fingerprint = profile.resolvedFingerprint,
            updatedAt = if (profile.updatedAt > 0L) profile.updatedAt else System.currentTimeMillis(),
        )
        if (index >= 0) rows[index] = stamped else rows.add(0, stamped)
        persist(rows)
        return rows
    }

    @Synchronized fun replaceAll(profiles: List<BrowserProfile>): List<BrowserProfile> {
        persist(profiles)
        return profiles
    }

    @Synchronized fun delete(id: String): List<BrowserProfile> {
        val rows = load().filterNot { it.id == id }
        persist(rows)
        return rows
    }

    private fun persist(profiles: List<BrowserProfile>) {
        val rows = JSONArray()
        profiles.forEach { rows.put(encode(it)) }
        check(prefs.edit().putString(storageKey, rows.toString()).commit()) {
            "تعذّر حفظ الملفات على الجهاز. تحقق من مساحة التخزين وحاول مجددًا."
        }
    }

    private fun encode(p: BrowserProfile) = JSONObject()
        .put("id", p.id).put("name", p.name).put("proxyId", p.proxyId)
        .put("protocol", p.protocol).put("host", p.host).put("port", p.port)
        .put("username", SecretCipher.encrypt(p.username)).put("password", SecretCipher.encrypt(p.password))
        .put("languageMode", p.languageMode).put("language", p.language)
        .put("timeZoneMode", p.timeZoneMode).put("timeZone", p.timeZone)
        .put("locationMode", p.locationMode).put("latitude", p.latitude).put("longitude", p.longitude)
        .put("detectedCountry", p.detectedCountry).put("detectedCountryCode", p.detectedCountryCode).put("detectedLocale", p.detectedLocale)
        .put("detectedTimeZone", p.detectedTimeZone).put("detectedLatitude", p.detectedLatitude).put("detectedLongitude", p.detectedLongitude)
        .put("groupName", p.groupName).put("notes", p.notes).put("tags", JSONArray(p.tags))
        .put("fingerprint", p.resolvedFingerprint.toJson())
        .put("syncVersion", p.syncVersion)
        .put("stateRevision", p.stateRevision)
        .put("localStateRevision", p.localStateRevision)
        .put("stateSha256", p.stateSha256)
        .put("stateSizeBytes", p.stateSizeBytes)
        .put("stateCookieCount", p.stateCookieCount)
        .put("stateSyncedAt", p.stateSyncedAt)
        .put("lastDeviceName", p.lastDeviceName)
        .put("udpSupported", p.udpSupported)
        .put("updatedAt", p.updatedAt)

    private fun decode(j: JSONObject): BrowserProfile {
        val tagsArr = j.optJSONArray("tags") ?: JSONArray()
        val tags = (0 until tagsArr.length()).mapNotNull { tagsArr.optString(it).takeIf(String::isNotBlank) }
        return BrowserProfile(
            id = j.getString("id"), name = j.getString("name"), proxyId = j.optString("proxyId", "manual"),
            protocol = j.optString("protocol", "socks5"), host = j.getString("host"), port = j.getInt("port"),
            username = SecretCipher.decrypt(j.optString("username")), password = SecretCipher.decrypt(j.optString("password")),
            languageMode = j.optString("languageMode", "auto"), language = j.optString("language"),
            timeZoneMode = j.optString("timeZoneMode", "auto"), timeZone = j.optString("timeZone"),
            locationMode = j.optString("locationMode", "auto"), latitude = j.optString("latitude"), longitude = j.optString("longitude"),
            detectedCountry = j.optString("detectedCountry"), detectedCountryCode = j.optString("detectedCountryCode"), detectedLocale = j.optString("detectedLocale"),
            detectedTimeZone = j.optString("detectedTimeZone"), detectedLatitude = j.optString("detectedLatitude"), detectedLongitude = j.optString("detectedLongitude"),
            udpSupported = j.optBoolean("udpSupported", false),
            groupName = j.optString("groupName"),
            notes = j.optString("notes"),
            tags = tags,
            fingerprint = ProfileFingerprint.fromJson(j.optJSONObject("fingerprint")),
            syncVersion = j.optLong("syncVersion", 1L),
            stateRevision = j.optLong("stateRevision", 0L),
            localStateRevision = j.optLong("localStateRevision", 0L),
            stateSha256 = j.optString("stateSha256"),
            stateSizeBytes = j.optLong("stateSizeBytes", 0L),
            stateCookieCount = j.optInt("stateCookieCount", 0),
            stateSyncedAt = j.optString("stateSyncedAt"),
            lastDeviceName = j.optString("lastDeviceName"),
            updatedAt = j.optLong("updatedAt", 0L),
        )
    }
}

private object SecretCipher {
    private const val KEY_ALIAS = "kun-browser-proxy-secret-v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12

    @Synchronized fun encrypt(value: String): String {
        if (value.isEmpty()) return ""
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()), Base64.NO_WRAP)
    }

    @Synchronized fun decrypt(value: String): String {
        if (value.isEmpty()) return ""
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > IV_BYTES) { "بيانات البروكسي المحفوظة غير صالحة." }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, IV_BYTES)))
        return cipher.doFinal(bytes.copyOfRange(IV_BYTES, bytes.size)).toString(Charsets.UTF_8)
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build())
            generateKey()
        }
    }
}


internal data class ProxyGeoInfo(
    val country: String,
    val countryCode: String,
    val timeZone: String,
    val latitude: Double,
    val longitude: Double,
) {
    val suggestedLanguage: String get() = BrowserEnvironment.proxyAcceptLanguages(countryCode).substringBefore(',')
}

/** Queries IP geolocation over the configured upstream proxy only; never falls back to a direct socket. */
internal object ProxyGeoProbe {
    private data class GeoProvider(val host: String, val path: String, val port: Int = 443)
    private val providers = listOf(
        GeoProvider("ipwho.is", "/"),
        GeoProvider("ipapi.co", "/json/"),
    )

    fun detect(
        profile: BrowserProfile,
        connectTimeoutMs: Int = 12_000,
        readTimeoutMs: Int = 12_000,
    ): ProxyGeoInfo {
        require(profile.host.isNotBlank() && profile.port in 1..65535) { "أدخل بروكسيًا صالحًا أولًا." }
        var lastError: Exception? = null
        for (provider in providers) {
            try {
                return queryProvider(profile, provider, connectTimeoutMs, readTimeoutMs)
            } catch (error: Exception) {
                lastError = error
            }
        }
        throw IllegalStateException(
            lastError?.message ?: "تعذر اختبار البروكسي. تحقق من العنوان والمنفذ وبيانات الدخول.",
            lastError,
        )
    }

    private fun queryProvider(
        profile: BrowserProfile,
        provider: GeoProvider,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
    ): ProxyGeoInfo {
        val socket = java.net.Socket()
        socket.connect(java.net.InetSocketAddress(profile.host, profile.port), connectTimeoutMs)
        socket.soTimeout = readTimeoutMs
        try {
            when (profile.protocol) {
                "socks5" -> openSocksTunnel(socket, profile, provider.host, provider.port)
                "http" -> openHttpTunnel(socket, profile, provider.host, provider.port)
                else -> throw IllegalArgumentException("استخدم HTTP أو SOCKS5.")
            }
            val factory = javax.net.ssl.SSLSocketFactory.getDefault() as javax.net.ssl.SSLSocketFactory
            val tls = factory.createSocket(socket, provider.host, provider.port, true) as javax.net.ssl.SSLSocket
            tls.soTimeout = readTimeoutMs
            tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            tls.startHandshake()
            tls.outputStream.write(
                "GET ${provider.path} HTTP/1.0\r\nHost: ${provider.host}\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nConnection: close\r\nUser-Agent: Mozilla/5.0 (Android 13; Mobile; rv:157.0) Gecko/157.0 Firefox/157.0\r\n\r\n"
                    .toByteArray(Charsets.US_ASCII)
            )
            tls.outputStream.flush()
            val input = java.io.BufferedInputStream(tls.inputStream)
            val status = readAsciiLine(input)
            if (!status.contains(" 200 ")) throw IllegalStateException("خدمة تحديد موقع البروكسي ردّت: ${status.take(90)}")
            val headers = linkedMapOf<String, String>()
            while (true) {
                val line = readAsciiLine(input)
                if (line.isEmpty()) break
                val split = line.indexOf(':')
                if (split > 0) headers[line.substring(0, split).trim().lowercase()] = line.substring(split + 1).trim()
            }
            val bodyBytes = if (headers["transfer-encoding"]?.contains("chunked", true) == true) readChunkedBody(input) else input.readBytes()
            val body = bodyBytes.toString(Charsets.UTF_8)
            tls.close()
            val json = JSONObject(body)
            if (json.has("success") && !json.optBoolean("success", false)) {
                throw IllegalStateException(json.optString("message").ifBlank { "تعذر تحديد موقع البروكسي." })
            }
            if (json.optBoolean("error", false)) {
                throw IllegalStateException(json.optString("reason").ifBlank { "تعذر تحديد موقع البروكسي." })
            }
            val rawTimezone = json.optJSONObject("timezone")?.optString("id").orEmpty()
                .ifBlank { json.optString("timezone").orEmpty() }
            val timezone = BrowserEnvironment.normalizeTimeZone(rawTimezone).orEmpty()
            val latitude = json.optDouble("latitude", Double.NaN)
            val longitude = json.optDouble("longitude", Double.NaN)
            if (timezone.isBlank() || !latitude.isFinite() || !longitude.isFinite()) {
                throw IllegalStateException("لم تُرجع خدمة تحديد الموقع بيانات كافية لهذا البروكسي.")
            }
            return ProxyGeoInfo(
                country = json.optString("country_name").ifBlank { json.optString("country", "") },
                countryCode = json.optString("country_code", ""),
                timeZone = timezone,
                latitude = latitude,
                longitude = longitude,
            )
        } catch (failure: Exception) {
            runCatching { socket.close() }
            throw IllegalStateException(failure.message ?: "تعذر اختبار البروكسي. تحقق من العنوان والمنفذ وبيانات الدخول.", failure)
        }
    }

    private fun openSocksTunnel(socket: java.net.Socket, profile: BrowserProfile, targetHost: String, targetPort: Int) {
        val out = socket.getOutputStream()
        val input = socket.getInputStream()
        val user = profile.username.toByteArray(Charsets.UTF_8)
        val pass = profile.password.toByteArray(Charsets.UTF_8)
        val methods = if (profile.username.isNotBlank() || profile.password.isNotBlank()) byteArrayOf(0, 2) else byteArrayOf(0)
        out.write(byteArrayOf(5, methods.size.toByte()) + methods)
        out.flush()
        val hello = readBytes(input, 2)
        if (hello[0].toInt() != 5 || hello[1].toInt() == 0xff) throw IllegalStateException("البروكسي لا يقبل مصادقة SOCKS5 المطلوبة.")
        when (hello[1].toInt()) {
            0 -> Unit
            2 -> {
                if (user.isEmpty() || user.size > 255 || pass.size > 255) throw IllegalStateException("بيانات مصادقة SOCKS5 غير صالحة.")
                out.write(byteArrayOf(1, user.size.toByte()) + user + byteArrayOf(pass.size.toByte()) + pass)
                out.flush()
                val auth = readBytes(input, 2)
                if (auth[1].toInt() != 0) throw IllegalStateException("رفض بروكسي SOCKS5 بيانات الدخول.")
            }
            else -> throw IllegalStateException("طريقة مصادقة SOCKS5 غير مدعومة.")
        }
        val host = targetHost.toByteArray(Charsets.US_ASCII)
        out.write(byteArrayOf(5, 1, 0, 3, host.size.toByte()) + host + byteArrayOf((targetPort shr 8).toByte(), targetPort.toByte()))
        out.flush()
        val reply = readBytes(input, 4)
        if (reply[1].toInt() != 0) throw IllegalStateException("فشل فتح مسار عبر بروكسي SOCKS5 (رمز ${reply[1].toInt()}).")
        val addressLength = when (reply[3].toInt()) {
            1 -> 4
            3 -> readBytes(input, 1)[0].toInt() and 0xff
            4 -> 16
            else -> throw IllegalStateException("رد SOCKS5 غير صالح.")
        }
        readBytes(input, addressLength + 2)
    }

    private fun openHttpTunnel(socket: java.net.Socket, profile: BrowserProfile, targetHost: String, targetPort: Int) {
        val auth = if (profile.username.isNotBlank()) {
            val encoded = Base64.encodeToString("${profile.username}:${profile.password}".toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
            "Proxy-Authorization: Basic $encoded\r\n"
        } else ""
        socket.getOutputStream().write("CONNECT $targetHost:$targetPort HTTP/1.1\r\nHost: $targetHost:$targetPort\r\n${auth}Proxy-Connection: keep-alive\r\n\r\n".toByteArray(Charsets.US_ASCII))
        socket.getOutputStream().flush()
        val input = java.io.BufferedInputStream(socket.getInputStream())
        val status = readAsciiLine(input)
        if (!status.contains(" 200 ")) throw IllegalStateException("رفض بروكسي HTTP إنشاء نفق للموقع (تحقق من CONNECT والمصادقة).")
        while (true) {
            val line = readAsciiLine(input)
            if (line.isEmpty()) break
        }
    }

    private fun readAsciiLine(input: java.io.InputStream): String {
        val bytes = java.io.ByteArrayOutputStream()
        while (true) {
            val value = input.read()
            if (value < 0 || value == 10) break
            if (value != 13) bytes.write(value)
            if (bytes.size() > 8192) throw IllegalStateException("رد البروكسي أكبر من المتوقع.")
        }
        return bytes.toString(Charsets.US_ASCII.name())
    }

    private fun readBytes(input: java.io.InputStream, count: Int): ByteArray {
        val result = ByteArray(count)
        var offset = 0
        while (offset < count) {
            val read = input.read(result, offset, count - offset)
            if (read < 0) throw IllegalStateException("انقطع الاتصال أثناء تفاوض البروكسي.")
            offset += read
        }
        return result
    }

    private fun readChunkedBody(input: java.io.InputStream): ByteArray {
        val body = java.io.ByteArrayOutputStream()
        while (true) {
            val sizeLine = readAsciiLine(input).substringBefore(';')
            val size = sizeLine.trim().toIntOrNull(16) ?: break
            if (size == 0) {
                while (readAsciiLine(input).isNotEmpty()) { }
                break
            }
            body.write(readBytes(input, size))
            readAsciiLine(input)
        }
        return body.toByteArray()
    }
}

/**
 * Verifies real end-to-end SOCKS5 UDP ASSOCIATE support (RFC 1928) over the configured
 * upstream proxy only. Never sends any direct UDP packet outside the proxy.
 */
internal object ProxyUdpProbe {
    fun supportsUdp(profile: BrowserProfile, timeoutMs: Int = 3_500): Boolean {
        if (profile.proxyId == "direct" || profile.protocol != "socks5") return false
        if (profile.host.isBlank() || profile.port !in 1..65535) return false
        var control: java.net.Socket? = null
        var udp: java.net.DatagramSocket? = null
        return try {
            control = java.net.Socket().apply {
                connect(java.net.InetSocketAddress(profile.host, profile.port), timeoutMs)
                soTimeout = timeoutMs
            }
            val input = java.io.DataInputStream(java.io.BufferedInputStream(control.getInputStream()))
            val output = java.io.DataOutputStream(java.io.BufferedOutputStream(control.getOutputStream()))

            val hasAuth = profile.username.isNotEmpty() || profile.password.isNotEmpty()
            val methods = if (hasAuth) byteArrayOf(2, 0) else byteArrayOf(0)
            output.write(byteArrayOf(5, methods.size.toByte()) + methods)
            output.flush()
            val ver = input.readUnsignedByte()
            val chosen = input.readUnsignedByte()
            if (ver != 5 || chosen == 0xff) return false
            if (chosen == 2) {
                val u = profile.username.toByteArray(Charsets.UTF_8)
                val p = profile.password.toByteArray(Charsets.UTF_8)
                if (u.isEmpty() || u.size > 255 || p.size > 255) return false
                output.writeByte(1)
                output.writeByte(u.size)
                output.write(u)
                output.writeByte(p.size)
                output.write(p)
                output.flush()
                if (input.readUnsignedByte() != 1 || input.readUnsignedByte() != 0) return false
            } else if (chosen != 0) {
                return false
            }

            // Send RFC 1928 UDP ASSOCIATE (CMD = 0x03) with 0.0.0.0:0.
            output.write(byteArrayOf(5, 3, 0, 1, 0, 0, 0, 0, 0, 0))
            output.flush()

            val header = ByteArray(4)
            input.readFully(header)
            if ((header[0].toInt() and 0xff) != 5 || (header[1].toInt() and 0xff) != 0) return false
            val relayHost = when (header[3].toInt() and 0xff) {
                1 -> {
                    val raw = ByteArray(4).also(input::readFully)
                    val addr = java.net.InetAddress.getByAddress(raw)
                    if (addr.isAnyLocalAddress) profile.host else addr.hostAddress.orEmpty()
                }
                3 -> {
                    val len = input.readUnsignedByte()
                    String(ByteArray(len).also(input::readFully), Charsets.US_ASCII)
                }
                4 -> {
                    val raw = ByteArray(16).also(input::readFully)
                    val addr = java.net.InetAddress.getByAddress(raw)
                    if (addr.isAnyLocalAddress) profile.host else addr.hostAddress.orEmpty()
                }
                else -> return false
            }
            val relayPort = input.readUnsignedShort()
            if (relayHost.isBlank() || relayPort !in 1..65535) return false

            // Confirm real UDP datagram round-trip through the SOCKS5 UDP relay using a DNS query to 1.1.1.1:53.
            val txIdHi = 0x4b.toByte()
            val txIdLo = 0x55.toByte()
            val dnsQuery = byteArrayOf(
                txIdHi, txIdLo, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                0x0a, 'c'.code.toByte(), 'l'.code.toByte(), 'o'.code.toByte(), 'u'.code.toByte(),
                'd'.code.toByte(), 'f'.code.toByte(), 'l'.code.toByte(), 'a'.code.toByte(),
                'r'.code.toByte(), 'e'.code.toByte(), 0x03, 'c'.code.toByte(), 'o'.code.toByte(),
                'm'.code.toByte(), 0x00, 0x00, 0x01, 0x00, 0x01,
            )
            // SOCKS5 UDP request header: RSV(2)=0x0000, FRAG(1)=0x00, ATYP(1)=0x01 (IPv4), DST=1.1.1.1:53
            val socksUdpPacket = byteArrayOf(0, 0, 0, 1, 1, 1, 1, 1, 0, 53) + dnsQuery
            udp = java.net.DatagramSocket().apply { soTimeout = timeoutMs }
            val relayEndpoint = java.net.InetSocketAddress(relayHost, relayPort)
            udp.send(java.net.DatagramPacket(socksUdpPacket, socksUdpPacket.size, relayEndpoint))

            val responseBuf = ByteArray(512)
            val responsePacket = java.net.DatagramPacket(responseBuf, responseBuf.size)
            udp.receive(responsePacket)
            val len = responsePacket.length
            if (len < 12 || responseBuf[0] != 0.toByte() || responseBuf[1] != 0.toByte()) return false
            val payloadOffset = when (responseBuf[3].toInt() and 0xff) {
                1 -> 10
                3 -> 7 + (responseBuf[4].toInt() and 0xff)
                4 -> 22
                else -> return false
            }
            len >= payloadOffset + 2 &&
                responseBuf[payloadOffset] == txIdHi &&
                responseBuf[payloadOffset + 1] == txIdLo
        } catch (_: Exception) {
            false
        } finally {
            runCatching { udp?.close() }
            runCatching { control?.close() }
        }
    }
}

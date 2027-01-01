package com.proxyplatform.browser

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.PrivateKey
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

internal data class SubscriptionPackage(
    val id: String,
    val name: String,
    val description: String,
    val price: String,
    val currency: String,
    val durationDays: Int,
    val profileLimit: Int,
    val featured: Boolean,
)

/** A free package the admin switched on that this account and phone have not used. */
internal data class FreeTrialOffer(
    val id: String,
    val name: String,
    val description: String,
    val durationHours: Int,
    val profileLimit: Int,
)

internal data class SubscriptionOverview(
    val plans: List<SubscriptionPackage>,
    val activePlan: SubscriptionPackage?,
    val expiresAt: String,
    val profileCount: Int,
    val walletBalance: String,
    val freeTrials: List<FreeTrialOffer> = emptyList(),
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
    val detectedIp: String = "",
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
    /** «حماية عالية بدون عزل»: real phone values, protection unchanged. */
    val highProtectionNoIsolation: Boolean get() = fingerprint?.highProtectionNoIsolation == true
    val resolvedFingerprint: ProfileFingerprint
        get() = fingerprint?.takeIf { it.isLocked }
            ?: BrowserIdentity.fromProfile(id, fingerprint)
                .toProfileFingerprint(
                    fingerprint?.devicePresetId ?: "auto",
                    fingerprint?.deviceLabel.orEmpty(),
                    fingerprint?.normalizedNetworkType ?: "cellular",
                    fingerprint?.normalizedWebrtcMode ?: "proxy",
                    highProtectionNoIsolation,
                    // Preserve the opaque Windows fingerprint object through
                    // resolution, or syncing from Android would strip it.
                    fingerprint?.windowsJson.orEmpty(),
                )
    val needsCloudDownload: Boolean get() = stateRevision > 0L && stateRevision > localStateRevision
}

internal data class CloudProfilesPayload(
    val profiles: List<BrowserProfile>,
    val libraries: Map<String, BrowserLibrary>,
    val deletedIds: Set<String>,
    val incoming: List<IncomingTransfer> = emptyList(),
    val access: AccountAccess? = null,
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
    /** Decrypted archive bytes (v2 payloads are decrypted before this is built). */
    val archiveBytes: ByteArray?,
    /** Wire format reported by the server, e.g. "gecko-zip-v2-e2e" or legacy "gecko-zip-v1". */
    val format: String = "",
)

/** Auth, account proxy, and cloud browser-profile sync calls share KUN's production API. */
internal class BrowserApi(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = context.getSharedPreferences("kun_browser_account", Context.MODE_PRIVATE)
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    /** For checks that must not hold up opening a profile that is already on the device. */
    private val quickClient = client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()

    /**
     * Current cloud revision without downloading anything: claiming to know the
     * highest possible revision makes the server answer with metadata only.
     */
    fun cloudStateRevision(profileId: String, quick: Boolean = false): Long = try {
        request(
            "/me/browser-profiles/${encodeSegment(profileId)}/state?knownRevision=${Long.MAX_VALUE}",
            quick = quick,
        ).getJSONObject("data").optLong("revision", 0L)
    } catch (error: ApiHttpException) {
        if (error.statusCode == 404) 0L else throw error
    }

    private companion object {
        /** Profile-state wire format for E2E-encrypted (protocol v2) uploads. */
        const val STATE_FORMAT_E2E_V2 = "gecko-zip-v2-e2e"
    }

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
        // Derive the E2E sync key from the password on-device; only a
        // Keystore-encrypted copy is stored, and it is never sent to the server.
        val syncKey = SyncCrypto.deriveKey(password, email)
        val encryptedSession = try {
            Triple(
                SecretCipher.encrypt(Base64.encodeToString(syncKey, Base64.NO_WRAP)),
                SecretCipher.encrypt(data.getString("accessToken")),
                SecretCipher.encrypt(data.optString("refreshToken")),
            )
        } catch (error: Exception) {
            throw SecureStorageException(error)
        } finally {
            syncKey.fill(0)
        }
        prefs.edit()
            .putString("access_token_enc", encryptedSession.second)
            .putString("refresh_token_enc", encryptedSession.third)
            .putString("sync_key_enc", encryptedSession.first)
            .putString("email", email.trim().lowercase())
            .remove("access_token")
            .remove("refresh_token")
            .apply()
    }

    /** The stored E2E sync key, or null if absent/undecryptable (e.g. upgraded install). */
    private fun syncKey(): ByteArray? {
        val encrypted = prefs.getString("sync_key_enc", null)?.takeIf(String::isNotBlank) ?: return null
        return runCatching { Base64.decode(SecretCipher.decrypt(encrypted), Base64.NO_WRAP) }
            .getOrNull()
            ?.takeIf { it.size == 32 }
    }

    private fun requireSyncKey(): ByteArray = syncKey() ?: throw IllegalStateException(
        tr("يلزم تسجيل الدخول من جديد لتفعيل التشفير الطرف-لطرف للمزامنة."),
    )

    fun signUp(name: String, email: String, password: String, referralCode: String = "") {
        val body = JSONObject().put("email", email.trim()).put("password", password).put("fullName", name.trim())
        if (referralCode.isNotBlank()) body.put("referralCode", referralCode.trim())
        request("/auth/register", "POST", body, authenticated = false)
        // The KUN API confirms new accounts at creation, then exposes access tokens from /auth/login.
        try {
            signIn(email, password)
        } catch (error: SecureStorageException) {
            throw AccountCreatedSecureStorageException(error)
        }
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
        val data = request("/me/browser-profiles?transfers=1").optJSONObject("data") ?: JSONObject()
        val rows = data.optJSONArray("profiles") ?: JSONArray()
        val profiles = mutableListOf<BrowserProfile>()
        val libraries = linkedMapOf<String, BrowserLibrary>()
        val incoming = mutableListOf<IncomingTransfer>()
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            // Shared profiles are still sealed with a one-time key; they are claimed before use.
            val transfer = row.optJSONObject("transfer")
            if (transfer != null) {
                val library = row.optJSONObject("library")
                val sealed = library?.optString("e2e") == "v2"
                incoming.add(
                    IncomingTransfer(
                        id = transfer.optString("id"),
                        profileId = row.getString("id"),
                        wrappedKey = transfer.optString("wrappedKey"),
                        username = row.optString("username"),
                        password = row.optString("password"),
                        libraryData = if (sealed) library!!.optString("data") else "",
                        libraryJson = if (!sealed && library != null && library.length() > 0) library.toString() else "",
                    ),
                )
                continue
            }
            val profile = decodeCloudProfile(row)
            profiles.add(profile)
            val libObj = row.optJSONObject("library")
            if (libObj != null && libObj.length() > 0) {
                // Decryption failure (wrong password/corrupt data) must surface:
                // silently dropping the library could let a later upload
                // overwrite the cloud copy. Legacy plaintext libraries decode as before.
                val libraryJson = if (libObj.optString("e2e") == "v2") {
                    decryptLibraryJson(profile.id, libObj)
                } else {
                    libObj.toString()
                }
                runCatching { BrowserLibraryCodec.decode(profile.id, libraryJson) }
                    .getOrNull()?.let { libraries[profile.id] = it }
            }
        }
        val deletedArray = data.optJSONArray("deletedIds") ?: JSONArray()
        val deletedIds = (0 until deletedArray.length()).mapNotNull {
            deletedArray.optString(it).takeIf(String::isNotBlank)
        }.toSet()
        val access = data.optJSONObject("access")?.let {
            fun text(key: String) = if (it.isNull(key)) "" else it.optString(key)
            AccountAccess(it.optBoolean("suspended"), text("deleteAt"), text("activeUntil"))
        }
        access?.let(::rememberAccess)
        return CloudProfilesPayload(profiles, libraries, deletedIds, incoming, access)
    }

    private fun rememberAccess(access: AccountAccess) {
        prefs.edit()
            .putBoolean("access_suspended", access.suspended)
            .putString("access_delete_at", access.deleteAt)
            .putString("access_active_until", access.activeUntil)
            .apply()
    }

    /** Last known package state; survives going offline. */
    fun cachedAccess(): AccountAccess = AccountAccess(
        prefs.getBoolean("access_suspended", false),
        prefs.getString("access_delete_at", "").orEmpty(),
        prefs.getString("access_active_until", "").orEmpty(),
    )

    /**
     * Publishes this account's public key so others can share profiles with it,
     * and returns the matching private key. The stored copy of the private key
     * is encrypted with the sync key.
     */
    fun ensureTransferKey(): PrivateKey {
        val syncKey = requireSyncKey()
        val aad = "transfer-private-key"
        val stored = request("/me/browser-profiles/transfer/key").getJSONObject("data")
            .optString("privateKeyEncrypted")
        if (stored.isNotBlank()) {
            runCatching {
                TransferCrypto.privateKey(Base64.decode(SyncCrypto.decryptString(syncKey, stored, aad), Base64.NO_WRAP))
            }.getOrNull()?.let { return it }
        }
        val pair = TransferCrypto.generateKeyPair()
        request(
            "/me/browser-profiles/transfer/key", "PUT",
            JSONObject()
                .put("publicKey", Base64.encodeToString(pair.public.encoded, Base64.NO_WRAP))
                .put(
                    "privateKeyEncrypted",
                    SyncCrypto.encryptString(syncKey, Base64.encodeToString(pair.private.encoded, Base64.NO_WRAP), aad),
                ),
        )
        return pair.private
    }

    /** Re-encrypts every stored platform archive of [profileId] from one key to another. */
    private fun resealStates(profileId: String, from: ByteArray, to: ByteArray): JSONArray {
        val states = JSONArray()
        for (platform in listOf("android", "windows")) {
            val data = try {
                request("/me/browser-profiles/${encodeSegment(profileId)}/state?platform=$platform").getJSONObject("data")
            } catch (error: ApiHttpException) {
                if (error.statusCode == 404) continue else throw error
            }
            val format = data.optString("format")
            val payload = Base64.decode(data.getString("payloadBase64"), Base64.DEFAULT)
            val aad = "profile-state:$profileId"
            // Legacy v1 archives arrive as plaintext and leave end-to-end encrypted.
            val legacy = format == "gecko-zip-v1"
            val sealed = if (legacy) SyncCrypto.encryptBytes(to, payload, aad) else TransferCrypto.resealBytes(payload, from, to, aad)
            states.put(
                JSONObject()
                    .put("platform", platform)
                    .put("revision", data.optLong("revision"))
                    .put("format", if (legacy) STATE_FORMAT_E2E_V2 else format)
                    .put("payloadBase64", Base64.encodeToString(sealed, Base64.NO_WRAP))
                    .put("uncompressedSizeBytes", data.optLong("uncompressedSizeBytes"))
                    .put("cookieCount", data.optInt("cookieCount")),
            )
        }
        return states
    }

    private fun resealedSecrets(
        profileId: String, username: String, password: String, libraryData: String, libraryJson: String,
        from: ByteArray, to: ByteArray,
    ): JSONObject {
        val credentialAad = "proxy-credential:$profileId"
        val libraryAad = "library:$profileId"
        val library = JSONObject()
        val sealed = when {
            libraryData.isNotBlank() -> TransferCrypto.resealBytes(Base64.decode(libraryData, Base64.DEFAULT), from, to, libraryAad)
            libraryJson.isNotBlank() -> SyncCrypto.encryptBytes(to, libraryJson.toByteArray(Charsets.UTF_8), libraryAad)
            else -> null
        }
        if (sealed != null) library.put("e2e", "v2").put("data", Base64.encodeToString(sealed, Base64.NO_WRAP))
        return JSONObject()
            .put("username", TransferCrypto.resealCredential(username, from, to, credentialAad))
            .put("password", TransferCrypto.resealCredential(password, from, to, credentialAad))
            .put("library", library)
    }

    /** Moves the cloud copy of [profileId] to the account registered with [email]. */
    fun sendProfile(profileId: String, email: String) {
        val own = requireSyncKey()
        val address = email.trim().lowercase()
        // Asked first so a recipient without a package or free slot fails before any heavy work.
        val recipientKey = request("/me/browser-profiles/transfer/recipient", "POST", JSONObject().put("email", address))
            .getJSONObject("data").getString("publicKey")
        val rows = request("/me/browser-profiles?transfers=1").getJSONObject("data").getJSONArray("profiles")
        val row = (0 until rows.length()).map(rows::getJSONObject).firstOrNull { it.optString("id") == profileId }
            ?: throw IllegalStateException(tr("الملف غير موجود في السحابة. زامن ملفاتك ثم أعد المحاولة."))
        val oneTime = TransferCrypto.newOneTimeKey()
        val library = row.optJSONObject("library")
        val sealedLibrary = library?.optString("e2e") == "v2"
        val body = resealedSecrets(
            profileId, row.optString("username"), row.optString("password"),
            if (sealedLibrary) library!!.optString("data") else "",
            if (!sealedLibrary && library != null && library.length() > 0) library.toString() else "",
            own, oneTime,
        )
            .put("email", address)
            .put("recipientPublicKey", recipientKey)
            .put("wrappedKey", TransferCrypto.wrap(recipientKey, oneTime))
            .put("syncVersion", row.optLong("syncVersion"))
            .put("states", resealStates(profileId, own, oneTime))
        request("/me/browser-profiles/${encodeSegment(profileId)}/transfer", "POST", body, compress = true)
    }

    /** Takes ownership of a shared profile by re-encrypting it with this account's key. */
    fun claimTransfer(transfer: IncomingTransfer, privateKey: PrivateKey) {
        val own = requireSyncKey()
        val oneTime = TransferCrypto.unwrap(privateKey, transfer.wrappedKey)
        val body = resealedSecrets(
            transfer.profileId, transfer.username, transfer.password, transfer.libraryData, transfer.libraryJson,
            oneTime, own,
        ).put("states", resealStates(transfer.profileId, oneTime, own))
        request("/me/browser-profiles/transfer/claim/${encodeSegment(transfer.id)}", "POST", body, compress = true)
    }

    fun upsertBrowserProfile(profile: BrowserProfile, library: BrowserLibrary? = null): BrowserProfile {
        val key = requireSyncKey()
        val credentialAad = "proxy-credential:${profile.id}"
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
            // Proxy credentials are E2E-encrypted; blank stays blank.
            .put("username", if (profile.username.isBlank()) profile.username else SyncCrypto.encryptString(key, profile.username, credentialAad))
            .put("password", if (profile.password.isBlank()) profile.password else SyncCrypto.encryptString(key, profile.password, credentialAad))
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
            body.put("library", encryptLibrary(profile.id, library, key))
        }
        val saved = request("/me/browser-profiles/${encodeSegment(profile.id)}", "PUT", body)
            .getJSONObject("data")
        val decoded = decodeCloudProfile(saved)
        return decoded.copy(
            localStateRevision = profile.localStateRevision,
            detectedIp = decoded.detectedIp.ifBlank { profile.detectedIp },
        )
    }

    fun deleteBrowserProfile(profileId: String) {
        request("/me/browser-profiles/${encodeSegment(profileId)}", "DELETE")
    }

    fun uploadProfileState(
        profileId: String,
        packed: PackedProfileState,
        library: BrowserLibrary?,
    ): CloudStateReceipt {
        val key = requireSyncKey()
        // The archive is E2E-encrypted before upload; the checksum sent to (and
        // echoed by) the server is over the ciphertext, not the plaintext.
        val ciphertext = SyncCrypto.encryptBytes(key, packed.bytes, "profile-state:$profileId")
        val ciphertextSha256 = SyncCrypto.sha256Hex(ciphertext)
        val body = JSONObject()
            .put("payloadBase64", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .put("checksumSha256", ciphertextSha256)
            .put("format", STATE_FORMAT_E2E_V2)
            .put("uncompressedSizeBytes", packed.uncompressedSizeBytes)
            .put("cookieCount", packed.fileCount)
            .put("deviceName", deviceName())
        if (library != null) {
            body.put("library", encryptLibrary(profileId, library, key))
        }
        // Base64 ciphertext shrinks by about a quarter on the wire; the server inflates it.
        val data = request("/me/browser-profiles/${encodeSegment(profileId)}/state", "PUT", body, compress = true)
            .getJSONObject("data")
        return CloudStateReceipt(
            profileId = data.optString("profileId", profileId),
            revision = data.optLong("revision", 1L),
            checksumSha256 = data.optString("checksumSha256", ciphertextSha256),
            compressedSizeBytes = data.optLong("compressedSizeBytes", ciphertext.size.toLong()),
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
            val format = data.optString("format")
            val payload = if (!unchanged && b64.isNotBlank()) Base64.decode(b64, Base64.DEFAULT) else null
            // v2 payloads are E2E ciphertext and are decrypted here; legacy v1
            // payloads arrive as plaintext from the server and are used as-is.
            // checksumSha256 is over the wire payload (ciphertext for v2).
            val archiveBytes = when {
                payload == null -> null
                format == STATE_FORMAT_E2E_V2 ->
                    SyncCrypto.decryptBytes(requireSyncKey(), payload, "profile-state:$profileId")
                else -> payload
            }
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
                archiveBytes = archiveBytes,
                format = format,
            )
        } catch (error: ApiHttpException) {
            if (error.statusCode == 404) null else throw error
        }
    }

    fun signOut() { prefs.edit().clear().apply() }

    fun loadWallet(): JSONObject = request("/me/wallet")

    fun loadSupport(): SupportLinks {
        val data = request("/me/support").getJSONObject("data")
        // Only WhatsApp and Telegram links are ever opened.
        fun link(key: String, prefix: String) =
            if (data.isNull(key)) null else data.optString(key).takeIf { it.startsWith(prefix) }
        return SupportLinks(link("whatsapp", "https://wa.me/"), link("telegram", "https://t.me/"))
    }

    fun createWalletTopup(amount: String): JSONObject = request(
        "/me/wallet/top-up/requests", "POST",
        JSONObject().put("methodCode", "usdt_bep20").put("amount", amount.toDouble()),
    )

    fun verifyWalletTopup(requestId: String, txid: String): JSONObject = request(
        "/me/wallet/top-up/requests/${encodeSegment(requestId)}/verify", "POST",
        JSONObject().put("transactionReference", txid.trim()),
    )

    fun loadReferrals(): JSONObject = request("/me/referrals").getJSONObject("data")

    /** [clientRequestId] makes a retry after a lost reply return the same request instead of deducting twice. */
    fun requestWithdrawal(methodId: String, amount: String, address: String, clientRequestId: String) {
        request(
            "/me/referrals/withdrawals", "POST",
            JSONObject().put("methodId", methodId).put("amount", amount).put("address", address.trim())
                .put("clientRequestId", clientRequestId),
        )
    }

    fun loadSubscriptionOverview(): SubscriptionOverview {
        val data = request("/me/subscription-overview").getJSONObject("data")
        fun decodePlan(row: JSONObject?): SubscriptionPackage? = row?.let {
            SubscriptionPackage(
                id = it.optString("id"), name = it.optString("name"),
                description = it.optString("description"), price = it.optString("price", "0"),
                currency = it.optString("currency", "USD"), durationDays = it.optInt("duration_days", 30),
                profileLimit = it.optInt("profile_limit", 1), featured = it.optBoolean("is_featured"),
            )
        }
        val rows = data.optJSONArray("plans") ?: JSONArray()
        val plans = (0 until rows.length()).mapNotNull { decodePlan(rows.optJSONObject(it)) }
        return SubscriptionOverview(
            plans = plans,
            activePlan = decodePlan(data.optJSONObject("activePlan")),
            expiresAt = data.optString("activeSubscriptionExpiresAt"),
            profileCount = data.optInt("profileCount", 0),
            walletBalance = data.optString("walletBalance", "0"),
            // Optional: a failure here must not hide the paid packages.
            freeTrials = runCatching { loadFreeTrials() }.getOrDefault(emptyList()),
        )
    }

    private fun loadFreeTrials(): List<FreeTrialOffer> {
        val devices = DeviceIdentity.hashes(appContext)
        if (devices.isEmpty()) return emptyList()
        val rows = request("/me/free-trials", headers = mapOf("X-Device-Ids" to devices.joinToString(",")))
            .optJSONArray("data") ?: JSONArray()
        return (0 until rows.length()).map { index ->
            val row = rows.getJSONObject(index)
            FreeTrialOffer(
                id = row.getString("id"),
                name = row.optString("name"),
                description = row.optString("description"),
                durationHours = row.optInt("duration_hours"),
                profileLimit = row.optInt("profile_limit", 1),
            )
        }
    }

    fun claimFreeTrial(offerId: String) {
        request(
            "/me/free-trials/${encodeSegment(offerId)}/claim", "POST",
            JSONObject().put("deviceIds", JSONArray(DeviceIdentity.hashes(appContext))),
        )
    }

    fun purchaseSubscriptionPackage(planId: String): JSONObject = request(
        "/me/subscription-plans/${encodeSegment(planId)}/activate", "POST", JSONObject(),
    )

    private fun encodeSegment(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    /** Decrypts an `e2e:v2:` credential; legacy plaintext values pass through unchanged. */
    private fun decryptCredential(value: String, profileId: String): String =
        if (SyncCrypto.isEncryptedString(value)) {
            SyncCrypto.decryptString(requireSyncKey(), value, "proxy-credential:$profileId")
        } else {
            value
        }

    /** Library wire form: `{"e2e":"v2","data":"<base64(iv||ciphertext)>"}`. */
    private fun encryptLibrary(profileId: String, library: BrowserLibrary, key: ByteArray): JSONObject {
        val libraryJson = BrowserLibraryCodec.encode(profileId, library)
        val ciphertext = SyncCrypto.encryptBytes(
            key, libraryJson.toByteArray(Charsets.UTF_8), "library:$profileId",
        )
        return JSONObject()
            .put("e2e", "v2")
            .put("data", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
    }

    private fun decryptLibraryJson(profileId: String, encrypted: JSONObject): String {
        val ciphertext = Base64.decode(encrypted.optString("data"), Base64.DEFAULT)
        return SyncCrypto.decryptBytes(requireSyncKey(), ciphertext, "library:$profileId")
            .toString(Charsets.UTF_8)
    }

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
            username = decryptCredential(j.optString("username"), j.getString("id")),
            password = decryptCredential(j.optString("password"), j.getString("id")),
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
            detectedIp = j.optString("detectedIp"),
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

    private fun request(path: String, method: String = "GET", body: JSONObject? = null, authenticated: Boolean = true, allowRefresh: Boolean = true, quick: Boolean = false, compress: Boolean = false, headers: Map<String, String> = emptyMap()): JSONObject {
        if (!AppSecurityGuard.verifyRuntime(appContext)) {
            throw ApiHttpException(403, tr("تعذّر التحقق من سلامة بيئة التشغيل"))
        }
        val url = BuildConfig.API_BASE_URL.trimEnd('/') + path
        val builder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("X-Client-Platform", AppVersionGate.CLIENT_PLATFORM)
            .header("X-App-Version-Code", BuildConfig.VERSION_CODE.toString())
            .header("X-App-Version-Name", BuildConfig.VERSION_NAME)
        headers.forEach { (name, value) -> builder.header(name, value) }
        if (authenticated) accessToken()?.let { builder.header("Authorization", "Bearer $it") }
        if (body == null) {
            builder.method(method, null)
        } else if (compress) {
            val packed = java.io.ByteArrayOutputStream()
            java.util.zip.GZIPOutputStream(packed).use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            builder.header("Content-Encoding", "gzip").method(method, packed.toByteArray().toRequestBody(jsonType))
        } else {
            builder.method(method, body.toString().toRequestBody(jsonType))
        }
        val result = (if (quick) quickClient else client).newCall(builder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            val json = if (raw.isBlank()) JSONObject() else runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
            Triple(response.code, response.isSuccessful, json)
        }
        if (result.first == 426) {
            val update = AppVersionGate.recordServerRejection(appContext, result.third)
            throw ApiHttpException(
                426,
                update.message.ifBlank { tr("هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.") },
            )
        }
        if (result.first == 503 && result.third.optJSONObject("error")?.optString("code") == "APP_DISABLED") {
            val disabled = AppVersionGate.recordAppDisabled(appContext, result.third)
            throw ApiHttpException(
                503,
                disabled.message.ifBlank { tr("التطبيق متوقف مؤقتًا من الإدارة. يرجى المحاولة لاحقًا.") },
            )
        }
        if (result.first == 401 && authenticated && allowRefresh && refreshSession()) {
            return request(path, method, body, authenticated = true, allowRefresh = false, quick = quick, compress = compress, headers = headers)
        }
        if (!result.second) {
            val serverError = result.third.optJSONObject("error")
            val serverMessage = serverError?.optString("message").orEmpty()
            val serverCode = serverError?.optString("code").orEmpty()
            val message = when {
                result.first == 401 && serverCode == "INVALID_CREDENTIALS" -> tr("البريد الإلكتروني أو كلمة المرور غير صحيحة.")
                result.first == 401 -> tr("انتهت الجلسة. سجّل الدخول من جديد.")
                result.first == 409 -> serverMessage.ifBlank { tr("هذا الحساب موجود مسبقًا.") }
                result.first == 400 && path == "/auth/register" -> tr("تحقق من البريد الإلكتروني وكلمة المرور (8 أحرف على الأقل).")
                else -> serverMessage.ifBlank { tr("تعذر الاتصال بالخادم ({0}). حاول مجددًا.", result.first) }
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

internal class SecureStorageException(cause: Throwable) : IllegalStateException(
    tr("تعذّر حفظ جلسة الدخول بأمان على هذا الجهاز. تأكد من تحديث التطبيق والنظام ثم حاول مجددًا."),
    cause,
)

internal class AccountCreatedSecureStorageException(cause: Throwable) : IllegalStateException(
    tr("تم إنشاء الحساب، لكن تعذّر حفظ جلسة الدخول بأمان على هذا الجهاز. الحساب موجود؛ اختر تسجيل الدخول بدل إنشاء حساب جديد."),
    cause,
)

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
        require(profile.name.isNotBlank()) { tr("سمّ ملف التصفح أولًا.") }
        if (profile.proxyId != "direct") {
            require(profile.host.isNotBlank()) { tr("أدخل عنوان البروكسي.") }
            require(profile.port in 1..65535) { tr("رقم المنفذ يجب أن يكون بين 1 و65535.") }
            require(profile.protocol in setOf("http", "socks5")) { tr("اختر HTTP أو SOCKS5.") }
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
            tr("تعذّر حفظ الملفات على الجهاز. تحقق من مساحة التخزين وحاول مجددًا.")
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
        .put("detectedIp", p.detectedIp)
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
            detectedIp = j.optString("detectedIp"),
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
        require(bytes.size > IV_BYTES) { tr("بيانات البروكسي المحفوظة غير صالحة.") }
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
    val udpSupported: Boolean = false,
    val ip: String = "",
) {
    val suggestedLanguage: String get() = BrowserEnvironment.proxyAcceptLanguages(countryCode).substringBefore(',')
}

/** Queries IP geolocation over the configured upstream proxy only; never falls back to a direct socket. */
internal object ProxyGeoProbe {
    private const val GEO_HOST = "ipwho.is"
    private const val GEO_PORT = 443

    fun detect(profile: BrowserProfile): ProxyGeoInfo {
        require(profile.host.isNotBlank() && profile.port in 1..65535) { tr("أدخل بروكسيًا صالحًا أولًا.") }
        val socket = java.net.Socket()
        socket.connect(java.net.InetSocketAddress(profile.host, profile.port), 12_000)
        socket.soTimeout = 12_000
        try {
            when (profile.protocol) {
                "socks5" -> openSocksTunnel(socket, profile)
                "http" -> openHttpTunnel(socket, profile)
                else -> throw IllegalArgumentException(tr("استخدم HTTP أو SOCKS5."))
            }
            val factory = javax.net.ssl.SSLSocketFactory.getDefault() as javax.net.ssl.SSLSocketFactory
            val tls = factory.createSocket(socket, GEO_HOST, GEO_PORT, true) as javax.net.ssl.SSLSocket
            tls.soTimeout = 15_000
            tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            tls.startHandshake()
            tls.outputStream.write("GET / HTTP/1.0\r\nHost: $GEO_HOST\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nConnection: close\r\nUser-Agent: KUN-Browser/1\r\n\r\n".toByteArray(Charsets.US_ASCII))
            tls.outputStream.flush()
            val input = java.io.BufferedInputStream(tls.inputStream)
            val status = readAsciiLine(input)
            if (!status.contains(" 200 ")) throw IllegalStateException(tr("خدمة تحديد موقع البروكسي ردّت: {0}", status.take(90)))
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
            if (!json.optBoolean("success", false)) throw IllegalStateException(json.optString("message").ifBlank { tr("تعذر تحديد موقع البروكسي.") })
            val timezone = BrowserEnvironment.normalizeTimeZone(json.optJSONObject("timezone")?.optString("id").orEmpty()).orEmpty()
            val latitude = json.optDouble("latitude", Double.NaN)
            val longitude = json.optDouble("longitude", Double.NaN)
            if (timezone.isBlank() || !latitude.isFinite() || !longitude.isFinite()) throw IllegalStateException(tr("لم تُرجع خدمة تحديد الموقع بيانات كافية لهذا البروكسي."))
            val udpSupported = if (profile.protocol == "socks5") probeSocks5Udp(profile) else false
            return ProxyGeoInfo(
                country = json.optString("country", ""),
                countryCode = json.optString("country_code", ""),
                timeZone = timezone,
                latitude = latitude,
                longitude = longitude,
                udpSupported = udpSupported,
                ip = json.optString("ip", "").trim(),
            )
        } catch (failure: Exception) {
            runCatching { socket.close() }
            throw IllegalStateException(failure.message ?: tr("تعذر اختبار البروكسي. تحقق من العنوان والمنفذ وبيانات الدخول."), failure)
        }
    }

    /** Tests whether an upstream SOCKS5 proxy accepts RFC 1928 UDP ASSOCIATE (0x03). */
    private fun probeSocks5Udp(profile: BrowserProfile): Boolean = runCatching {
        java.net.Socket().use { s ->
            s.connect(java.net.InetSocketAddress(profile.host, profile.port), 4_000)
            s.soTimeout = 4_000
            val out = s.getOutputStream()
            val input = s.getInputStream()
            val user = profile.username.toByteArray(Charsets.UTF_8)
            val pass = profile.password.toByteArray(Charsets.UTF_8)
            val methods = if (profile.username.isNotBlank() || profile.password.isNotBlank()) byteArrayOf(0, 2) else byteArrayOf(0)
            out.write(byteArrayOf(5, methods.size.toByte()) + methods)
            out.flush()
            val hello = readBytes(input, 2)
            if (hello[0].toInt() != 5) return@runCatching false
            if (hello[1].toInt() == 2) {
                if (user.size > 255 || pass.size > 255) return@runCatching false
                out.write(byteArrayOf(1, user.size.toByte()) + user + byteArrayOf(pass.size.toByte()) + pass)
                out.flush()
                val auth = readBytes(input, 2)
                if (auth[1].toInt() != 0) return@runCatching false
            } else if (hello[1].toInt() != 0) {
                return@runCatching false
            }
            // RFC 1928 UDP ASSOCIATE (CMD=0x03, ATYP=0x01, 0.0.0.0:0)
            out.write(byteArrayOf(5, 3, 0, 1, 0, 0, 0, 0, 0, 0))
            out.flush()
            val reply = readBytes(input, 4)
            if (reply[0].toInt() != 5 || reply[1].toInt() != 0) return@runCatching false
            when (reply[3].toInt() and 0xff) {
                1 -> readBytes(input, 4)
                3 -> readBytes(input, readBytes(input, 1)[0].toInt() and 0xff)
                4 -> readBytes(input, 16)
                else -> return@runCatching false
            }
            val portBytes = readBytes(input, 2)
            val udpPort = ((portBytes[0].toInt() and 0xff) shl 8) or (portBytes[1].toInt() and 0xff)
            udpPort in 1..65535
        }
    }.getOrDefault(false)

    private fun openSocksTunnel(socket: java.net.Socket, profile: BrowserProfile) {
        val out = socket.getOutputStream()
        val input = socket.getInputStream()
        val user = profile.username.toByteArray(Charsets.UTF_8)
        val pass = profile.password.toByteArray(Charsets.UTF_8)
        val methods = if (profile.username.isNotBlank() || profile.password.isNotBlank()) byteArrayOf(0, 2) else byteArrayOf(0)
        out.write(byteArrayOf(5, methods.size.toByte()) + methods)
        out.flush()
        val hello = readBytes(input, 2)
        if (hello[0].toInt() != 5 || hello[1].toInt() == 0xff) throw IllegalStateException(tr("البروكسي لا يقبل مصادقة SOCKS5 المطلوبة."))
        when (hello[1].toInt()) {
            0 -> Unit
            2 -> {
                if (user.isEmpty() || user.size > 255 || pass.size > 255) throw IllegalStateException(tr("بيانات مصادقة SOCKS5 غير صالحة."))
                out.write(byteArrayOf(1, user.size.toByte()) + user + byteArrayOf(pass.size.toByte()) + pass)
                out.flush()
                val auth = readBytes(input, 2)
                if (auth[1].toInt() != 0) throw IllegalStateException(tr("رفض بروكسي SOCKS5 بيانات الدخول."))
            }
            else -> throw IllegalStateException(tr("طريقة مصادقة SOCKS5 غير مدعومة."))
        }
        val host = GEO_HOST.toByteArray(Charsets.US_ASCII)
        out.write(byteArrayOf(5, 1, 0, 3, host.size.toByte()) + host + byteArrayOf((GEO_PORT shr 8).toByte(), GEO_PORT.toByte()))
        out.flush()
        val reply = readBytes(input, 4)
        if (reply[1].toInt() != 0) throw IllegalStateException(tr("فشل فتح مسار عبر بروكسي SOCKS5 (رمز {0}).", reply[1].toInt()))
        val addressLength = when (reply[3].toInt()) {
            1 -> 4
            3 -> readBytes(input, 1)[0].toInt() and 0xff
            4 -> 16
            else -> throw IllegalStateException(tr("رد SOCKS5 غير صالح."))
        }
        readBytes(input, addressLength + 2)
    }

    private fun openHttpTunnel(socket: java.net.Socket, profile: BrowserProfile) {
        val auth = if (profile.username.isNotBlank()) {
            val encoded = Base64.encodeToString("${profile.username}:${profile.password}".toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
            "Proxy-Authorization: Basic $encoded\r\n"
        } else ""
        socket.getOutputStream().write("CONNECT $GEO_HOST:$GEO_PORT HTTP/1.1\r\nHost: $GEO_HOST:$GEO_PORT\r\n${auth}Proxy-Connection: keep-alive\r\n\r\n".toByteArray(Charsets.US_ASCII))
        socket.getOutputStream().flush()
        val input = java.io.BufferedInputStream(socket.getInputStream())
        val status = readAsciiLine(input)
        if (!status.contains(" 200 ")) throw IllegalStateException(tr("رفض بروكسي HTTP إنشاء نفق للموقع (تحقق من CONNECT والمصادقة)."))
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
            if (bytes.size() > 8192) throw IllegalStateException(tr("رد البروكسي أكبر من المتوقع."))
        }
        return bytes.toString(Charsets.US_ASCII.name())
    }

    private fun readBytes(input: java.io.InputStream, count: Int): ByteArray {
        val result = ByteArray(count)
        var offset = 0
        while (offset < count) {
            val read = input.read(result, offset, count - offset)
            if (read < 0) throw IllegalStateException(tr("انقطع الاتصال أثناء تفاوض البروكسي."))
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

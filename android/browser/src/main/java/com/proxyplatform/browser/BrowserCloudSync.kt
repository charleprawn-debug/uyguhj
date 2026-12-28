package com.proxyplatform.browser

import android.content.Context
import java.io.File

internal data class SyncSummary(
    val profiles: List<BrowserProfile>,
    val downloadedCount: Int = 0,
    val uploadedCount: Int = 0,
    val errorCount: Int = 0,
)

/**
 * Coordinates cloud synchronization of browser profiles, locked fingerprints,
 * bookmarks/history/tabs, and full Gecko session archives (cookies,
 * localStorage, IndexedDB, permissions, NSS certs).
 *
 * Proxy credentials, the browser library, and profile-state archives are
 * end-to-end encrypted on-device (see [SyncCrypto]) before upload; profile
 * metadata (name, proxy host/port, fingerprint, ...) is sent in plaintext.
 * Consequently `BrowserProfile.stateSha256` is the server-reported checksum
 * of the wire payload (ciphertext for v2), not of the local plaintext
 * archive — the last synced plaintext SHA-256 is tracked locally instead
 * (see [lastSyncedPlaintextSha]).
 */
internal object BrowserCloudSync {
    private const val LOCAL_SYNC_PREFS = "kun_browser_sync_local"

    /** Shared profiles received, and ones that failed to arrive, during the last sync. */
    @Volatile var lastReceived = 0
        private set
    @Volatile var lastReceiveFailures = 0
        private set

    /** Removes this device's copy of a profile that no longer belongs to the account. */
    private fun forgetLocalProfile(context: Context, profileId: String) {
        profileDirectory(context, profileId).deleteRecursively()
        forgetSyncedPlaintextSha(context, profileId)
    }

    /**
     * Saves pending changes, then hands the profile over to [email]. Any failure
     * before the server confirms leaves the profile where it was.
     */
    fun shareProfile(
        context: Context,
        api: BrowserApi,
        store: BrowserProfileStore,
        profile: BrowserProfile,
        email: String,
    ) {
        val dir = profileDirectory(context, profile.id)
        var current = profile
        if (api.fetchBrowserProfiles().profiles.none { it.id == profile.id }) {
            current = api.upsertBrowserProfile(profile)
            store.save(current)
        }
        if (File(dir, "cookies.sqlite").exists() && !current.needsCloudDownload) {
            uploadProfileState(context, api, store, current, force = false)
        }
        api.sendProfile(profile.id, email)
        store.delete(profile.id)
        forgetLocalProfile(context, profile.id)
    }

    fun profileDirectory(context: Context, profileId: String): File =
        File(context.noBackupFilesDir, "browser-profiles/${BrowserPolicy.profileKey(profileId)}")

    fun syncAccountProfiles(
        context: Context,
        api: BrowserApi,
        store: BrowserProfileStore,
    ): List<BrowserProfile> {
        // Lets others share with this account; the server may not support it yet.
        val transferKey = runCatching { api.ensureTransferKey() }.getOrNull()
        var cloud = api.fetchBrowserProfiles()
        var received = 0
        var failures = 0
        if (cloud.incoming.isNotEmpty() && cloud.access?.suspended != true) {
            for (transfer in cloud.incoming) {
                runCatching { api.claimTransfer(transfer, checkNotNull(transferKey)) }
                    .onSuccess {
                        // Anything left from an earlier ownership of this file is stale.
                        store.delete(transfer.profileId)
                        forgetLocalProfile(context, transfer.profileId)
                        received++
                    }
                    .onFailure { failures++ }
            }
            if (received > 0) cloud = api.fetchBrowserProfiles()
        }
        lastReceived = received
        lastReceiveFailures = failures
        // Deleted, shared away or erased elsewhere: drop the local data too.
        store.load().filter { it.id in cloud.deletedIds }.forEach { forgetLocalProfile(context, it.id) }
        val pendingIds = cloud.incoming.map { it.profileId }.toSet()
        val localList = store.load()
        val localById = localList.associateBy { it.id }
        val cloudById = cloud.profiles.associateBy { it.id }

        val merged = mutableListOf<BrowserProfile>()

        // 1. Merge cloud profiles (cloud is authoritative for metadata, fingerprint, and state revision).
        for (remote in cloud.profiles) {
            val local = localById[remote.id]
            // Only a real download or upload advances this. The stored cloud
            // checksum is copied from the server, so it proves nothing about
            // what is on this device.
            val localRev = local?.localStateRevision ?: 0L
            val sameProxy = local != null &&
                local.host == remote.host &&
                local.port == remote.port &&
                local.protocol == remote.protocol
            val combined = remote.copy(
                localStateRevision = localRev,
                detectedIp = remote.detectedIp.ifBlank { if (sameProxy) local?.detectedIp.orEmpty() else "" },
                fingerprint = remote.fingerprint ?: local?.fingerprint ?: remote.resolvedFingerprint,
            )
            merged.add(combined)

            // Restore lightweight library metadata immediately if this device has none yet.
            val remoteLib = cloud.libraries[remote.id]
            if (remoteLib != null) {
                val dir = profileDirectory(context, remote.id)
                if (dir.isDirectory || dir.mkdirs()) {
                    val libStore = BrowserLibraryStore(dir, remote.id)
                    val existingLib = runCatching { libStore.load() }.getOrNull()
                    if (existingLib == null) {
                        runCatching { libStore.save(remoteLib) }
                    }
                }
            }
        }

        // 2. Push any local-only profiles that are not on the cloud and were not remotely deleted.
        for (local in localList) {
            if (local.id in cloudById || local.id in cloud.deletedIds || local.id in pendingIds) continue
            val dir = profileDirectory(context, local.id)
            val localLib = if (dir.isDirectory) runCatching { BrowserLibraryStore(dir, local.id).load() }.getOrNull() else null
            val pushed = runCatching { api.upsertBrowserProfile(local, localLib) }.getOrElse { local }
            merged.add(pushed)
        }

        return store.replaceAll(merged)
    }

    /**
     * Ensures the local Gecko directory has the latest cloud cookies, storage, and identity
     * before launching GeckoView. Must only be called when the profile's engine is stopped.
     */
    fun prepareProfileForLaunch(
        context: Context,
        api: BrowserApi,
        store: BrowserProfileStore,
        profile: BrowserProfile,
    ): BrowserProfile {
        val dir = profileDirectory(context, profile.id)
        val hasLocalState = File(dir, "cookies.sqlite").exists() || File(dir, "privacy-identity-v2.properties").exists()
        val mustPull = profile.needsCloudDownload || (profile.stateRevision > 0L && !hasLocalState)

        // Another phone may have uploaded since the list was loaded. Ask only for the
        // revision number, and open the local copy if the server is slow or offline.
        if (!mustPull) {
            val cloudRevision = runCatching { api.cloudStateRevision(profile.id, quick = true) }.getOrNull()
                ?: return profile
            if (cloudRevision <= profile.localStateRevision) return profile
        }
        val knownRev = if (hasLocalState) profile.localStateRevision else 0L
        val download = try {
            api.downloadProfileState(profile.id, knownRevision = knownRev)
        } catch (failure: Exception) {
            // Offline with a usable local copy: open it.
            if (mustPull) throw failure
            null
        } ?: return profile
        if (download.unchanged || download.archiveBytes == null) {
            val updated = profile.copy(
                stateRevision = download.revision,
                localStateRevision = download.revision,
                stateSha256 = download.checksumSha256.ifBlank { profile.stateSha256 },
            )
            store.save(updated)
            return updated
        }

        if (!SyncRules.mayReplaceLocal(download.cookieCount, File(dir, "cookies.sqlite").exists())) {
            // Keep this device's logins and let the next upload repair the cloud.
            forgetSyncedPlaintextSha(context, profile.id)
            val kept = profile.copy(stateRevision = download.revision, localStateRevision = download.revision)
            store.save(kept)
            return kept
        }

        // archiveBytes is already decrypted; download.checksumSha256 covers the
        // wire payload (ciphertext for v2), so verify/record the plaintext hash.
        val plaintextSha256 = SyncCrypto.sha256Hex(download.archiveBytes)
        val restored = ProfileStateArchive.unpack(dir, profile.id, download.archiveBytes, plaintextSha256)
        if (restored.library != null) {
            BrowserLibraryStore(dir, profile.id).save(restored.library)
        }
        rememberSyncedPlaintextSha(context, profile.id, plaintextSha256)

        val updated = profile.copy(
            stateRevision = download.revision,
            localStateRevision = download.revision,
            stateSha256 = download.checksumSha256,
            stateSizeBytes = download.compressedSizeBytes,
            stateCookieCount = download.cookieCount,
            stateSyncedAt = download.updatedAt,
            lastDeviceName = download.deviceName.ifBlank { profile.lastDeviceName },
        )
        store.save(updated)
        return updated
    }

    /**
     * Packs and uploads the profile's cookies, localStorage, IndexedDB, permissions,
     * identity, and BrowserLibrary to the cloud; the archive and library are
     * E2E-encrypted by [BrowserApi] before they leave the device. Skips upload
     * when the packed plaintext SHA-256 matches the last synced one recorded
     * locally (the server only knows the ciphertext checksum).
     */
    fun uploadProfileState(
        context: Context,
        api: BrowserApi,
        store: BrowserProfileStore,
        profile: BrowserProfile,
        force: Boolean = false,
    ): Pair<BrowserProfile, Boolean> {
        val dir = profileDirectory(context, profile.id)
        val library = if (dir.isDirectory) runCatching { BrowserLibraryStore(dir, profile.id).load() }.getOrNull() else null
        val packed = ProfileStateArchive.pack(dir, profile.id, library)

        if (!force && packed.fileCount == 0) {
            return profile to false
        }
        if (!force && profile.stateRevision > 0L &&
            packed.sha256.equals(lastSyncedPlaintextSha(context, profile.id), ignoreCase = true)
        ) {
            return profile to false
        }

        // Ask the server, not the cached list, which revision is current.
        val cloudRevision = api.cloudStateRevision(profile.id)
        check(SyncRules.mayUpload(cloudRevision, profile.localStateRevision, File(dir, "cookies.sqlite").exists())) {
            tr("توجد نسخة أحدث في السحابة من جهاز آخر، فلم نستبدلها. افتح الملف لتحميلها.")
        }

        // Make sure the profile record exists on the server before uploading its state blob.
        val syncedMeta = runCatching { api.upsertBrowserProfile(profile) }.getOrElse { profile }
        val receipt = api.uploadProfileState(profile.id, packed, library)
        val updated = syncedMeta.copy(
            stateRevision = receipt.revision,
            localStateRevision = receipt.revision,
            stateSha256 = receipt.checksumSha256,
            stateSizeBytes = receipt.compressedSizeBytes,
            stateCookieCount = receipt.cookieCount,
            stateSyncedAt = receipt.syncedAt,
            lastDeviceName = api.deviceName(),
        )
        store.save(updated)
        rememberSyncedPlaintextSha(context, profile.id, packed.sha256)
        return updated to true
    }

    /**
     * SHA-256 of the plaintext archive last uploaded/downloaded for [profileId]
     * on this device, or null if none is recorded. Kept locally because the
     * server-side `stateSha256` is a ciphertext checksum under protocol v2.
     */
    private fun lastSyncedPlaintextSha(context: Context, profileId: String): String? =
        context.getSharedPreferences(LOCAL_SYNC_PREFS, Context.MODE_PRIVATE)
            .getString(profileId, null)
            ?.takeIf(String::isNotBlank)

    private fun rememberSyncedPlaintextSha(context: Context, profileId: String, sha256: String) {
        context.getSharedPreferences(LOCAL_SYNC_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(profileId, sha256)
            .apply()
    }

    private fun forgetSyncedPlaintextSha(context: Context, profileId: String) {
        context.getSharedPreferences(LOCAL_SYNC_PREFS, Context.MODE_PRIVATE)
            .edit()
            .remove(profileId)
            .apply()
    }

    /** Syncs one profile bidirectionally: pulls if cloud is newer, otherwise pushes local changes. */
    fun syncSingleProfile(
        context: Context,
        api: BrowserApi,
        store: BrowserProfileStore,
        profile: BrowserProfile,
    ): Pair<BrowserProfile, String> {
        if (profile.needsCloudDownload) {
            val updated = prepareProfileForLaunch(context, api, store, profile)
            return updated to tr("تمت استعادة الكوكيز والبيانات من السحابة.")
        }
        val (updated, uploaded) = uploadProfileState(context, api, store, profile, force = false)
        return updated to if (uploaded) tr("تم رفع الكوكيز والبصمة والبيانات إلى السحابة.") else tr("الملف متزامن مسبقًا مع السحابة.")
    }

    /** Full account sync: reconciles profile list, downloads newer states, and uploads local changes. */
    fun syncAllProfiles(
        context: Context,
        api: BrowserApi,
        store: BrowserProfileStore,
    ): SyncSummary {
        val reconciled = syncAccountProfiles(context, api, store).toMutableList()
        var downloaded = 0
        var uploaded = 0
        var errors = 0

        for (i in reconciled.indices) {
            if (api.cachedAccess().isLocked()) break
            val profile = reconciled[i]
            runCatching {
                if (profile.needsCloudDownload) {
                    reconciled[i] = prepareProfileForLaunch(context, api, store, profile)
                    downloaded++
                } else {
                    val dir = profileDirectory(context, profile.id)
                    if (dir.isDirectory) {
                        val (updated, didUpload) = uploadProfileState(context, api, store, profile, force = false)
                        reconciled[i] = updated
                        if (didUpload) uploaded++
                    }
                }
            }.onFailure { errors++ }
        }

        return SyncSummary(
            profiles = store.load(),
            downloadedCount = downloaded,
            uploadedCount = uploaded,
            errorCount = errors,
        )
    }

    fun formatBytes(bytes: Long): String = when {
        bytes <= 0L -> "0 KB"
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> "${(bytes / 1024.0).let { "%.1f".format(it) }} KB"
        else -> "${(bytes / (1024.0 * 1024.0)).let { "%.2f".format(it) }} MB"
    }
}

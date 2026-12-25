package com.proxyplatform.browser

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

internal data class PackedProfileState(
    val bytes: ByteArray,
    val sha256: String,
    val uncompressedSizeBytes: Long,
    val fileCount: Int,
    val hasCookies: Boolean,
)

internal data class RestoredProfileState(
    val library: BrowserLibrary?,
    val fileCount: Int,
    val uncompressedSizeBytes: Long,
)

/**
 * Packs and unpacks a GeckoView profile's portable session state (cookies, localStorage,
 * IndexedDB, permissions, HSTS, NSS certs, privacy identity, and portable BrowserLibrary)
 * into a verified, bounded ZIP archive safe for cross-device cloud sync.
 *
 * Device-bound Keystore files (browser-library-v2.enc), disk caches, runtime YAML, and
 * process lock files are deliberately excluded.
 */
internal object ProfileStateArchive {
    const val FORMAT = "gecko-zip-v1"
    const val MAX_COMPRESSED_BYTES = 15 * 1024 * 1024
    const val MAX_UNCOMPRESSED_BYTES = 64L * 1024L * 1024L
    const val MAX_ENTRY_COUNT = 2_000
    private const val MANIFEST_ENTRY = "manifest.json"
    private const val LIBRARY_ENTRY = "browser-library-sync.json"

    private val exactTopLevelFiles = setOf(
        "cookies.sqlite",
        "cookies.sqlite-wal",
        "cookies.sqlite-shm",
        "webappsstore.sqlite",
        "webappsstore.sqlite-wal",
        "webappsstore.sqlite-shm",
        "permissions.sqlite",
        "permissions.sqlite-wal",
        "permissions.sqlite-shm",
        "content-prefs.sqlite",
        "content-prefs.sqlite-wal",
        "content-prefs.sqlite-shm",
        "storage.sqlite",
        "storage.sqlite-wal",
        "storage.sqlite-shm",
        "SiteSecurityServiceState.bin",
        "SiteSecurityServiceState.txt",
        "cert9.db",
        "key4.db",
        "pkcs11.txt",
        "sessionstore.jsonlz4",
        "privacy-identity-v2.properties",
        "privacy-identity-v1.properties",
    )

    internal fun isPortableRelativePath(relativePath: String): Boolean {
        if (relativePath.isBlank() || relativePath.startsWith("/") || relativePath.contains("\\")) return false
        val segments = relativePath.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." }) return false
        if (relativePath.endsWith(".tmp") || relativePath.endsWith(".bak") || relativePath.endsWith(".lock")) return false
        if (relativePath in exactTopLevelFiles) return true
        if (relativePath.startsWith("storage/")) {
            if (relativePath == "storage/ls-archive.sqlite" ||
                relativePath == "storage/ls-archive.sqlite-wal" ||
                relativePath == "storage/ls-archive.sqlite-shm"
            ) return true
            if (relativePath.startsWith("storage/default/") || relativePath.startsWith("storage/permanent/")) {
                // Exclude ServiceWorker HTTP cache blobs and morgue files; keep idb/, ls/, and metadata.
                if (segments.any { it == "cache" || it == "morgue" }) return false
                return true
            }
            return false
        }
        if (relativePath.startsWith("sessionstore-backups/")) return true
        return false
    }

    fun pack(profileDir: File, profileId: String, library: BrowserLibrary?): PackedProfileState {
        val profileKey = BrowserPolicy.profileKey(profileId)
        val collected = mutableListOf<Pair<String, File>>()
        if (profileDir.isDirectory) {
            collectFiles(profileDir, "", collected)
        }
        collected.sortBy { it.first }
        require(collected.size <= MAX_ENTRY_COUNT - 2) { tr("ملف التصفح يحتوي على عدد ملفات أكبر من الحد المسموح للمزامنة.") }

        var uncompressed = 0L
        var hasCookies = false
        val output = ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            zip.setLevel(Deflater.DEFAULT_COMPRESSION)
            for ((rel, file) in collected) {
                val size = file.length()
                if (size < 0L) continue
                uncompressed += size
                require(uncompressed <= MAX_UNCOMPRESSED_BYTES) { tr("حجم بيانات الكوكيز والتخزين يتجاوز الحد المسموح (64 MB).") }
                if (rel == "cookies.sqlite" && size > 0L) hasCookies = true
                val entry = ZipEntry(rel).apply { time = 0L }
                zip.putNextEntry(entry)
                file.inputStream().use { input -> input.copyTo(zip, 8192) }
                zip.closeEntry()
            }

            if (library != null) {
                val encoded = BrowserLibraryCodec.encode(profileId, library).toByteArray(Charsets.UTF_8)
                uncompressed += encoded.size
                require(uncompressed <= MAX_UNCOMPRESSED_BYTES) { tr("حجم بيانات الملف يتجاوز الحد المسموح (64 MB).") }
                zip.putNextEntry(ZipEntry(LIBRARY_ENTRY).apply { time = 0L })
                zip.write(encoded)
                zip.closeEntry()
            }

            val manifest = JSONObject()
                .put("format", FORMAT)
                .put("profileKey", profileKey)
                .put("fileCount", collected.size)
                .put("uncompressedBytes", uncompressed)
                .put("hasCookies", hasCookies)
                .put("createdAt", System.currentTimeMillis())
                .toString()
                .toByteArray(Charsets.UTF_8)
            zip.putNextEntry(ZipEntry(MANIFEST_ENTRY).apply { time = 0L })
            zip.write(manifest)
            zip.closeEntry()
        }

        val archiveBytes = output.toByteArray()
        require(archiveBytes.size <= MAX_COMPRESSED_BYTES) { tr("حجم الأرشيف المضغوط يتجاوز الحد المسموح (15 MB).") }
        return PackedProfileState(
            bytes = archiveBytes,
            sha256 = sha256Hex(archiveBytes),
            uncompressedSizeBytes = uncompressed,
            fileCount = collected.size,
            hasCookies = hasCookies,
        )
    }

    fun unpack(
        profileDir: File,
        profileId: String,
        archiveBytes: ByteArray,
        expectedSha256: String,
    ): RestoredProfileState {
        require(archiveBytes.isNotEmpty() && archiveBytes.size <= MAX_COMPRESSED_BYTES) {
            tr("حجم الأرشيف السحابي غير صالح.")
        }
        val actualSha = sha256Hex(archiveBytes)
        require(actualSha.equals(expectedSha256, ignoreCase = true)) {
            tr("فشل التحقق من سلامة النسخة السحابية (SHA-256).")
        }

        val expectedProfileKey = BrowserPolicy.profileKey(profileId)
        val parentDir = profileDir.parentFile ?: throw IllegalStateException(tr("مسار الملف غير صالح."))
        check(parentDir.isDirectory || parentDir.mkdirs()) { tr("تعذر تجهيز مجلد ملفات المتصفح.") }

        val staging = File(parentDir, "${profileDir.name}.sync-staging-${System.nanoTime()}")
        check(staging.mkdirs()) { tr("تعذر إنشاء مجلد الاستعادة المؤقت.") }

        var manifestProfileKey: String? = null
        var libraryJsonRaw: String? = null
        var restoredFiles = 0
        var totalUncompressed = 0L

        try {
            val stagingCanonical = staging.canonicalPath + File.separator
            ZipInputStream(ByteArrayInputStream(archiveBytes)).use { zip ->
                var entriesSeen = 0
                while (true) {
                    val entry = zip.nextEntry ?: break
                    entriesSeen++
                    require(entriesSeen <= MAX_ENTRY_COUNT) { tr("الأرشيف السحابي يحتوي على عدد ملفات غير مسموح.") }
                    if (entry.isDirectory) {
                        zip.closeEntry()
                        continue
                    }
                    val name = entry.name
                    val bytes = readBounded(zip, MAX_UNCOMPRESSED_BYTES - totalUncompressed)
                    totalUncompressed += bytes.size
                    zip.closeEntry()

                    when {
                        name == MANIFEST_ENTRY -> {
                            val manifest = JSONObject(bytes.toString(Charsets.UTF_8))
                            require(manifest.optString("format") == FORMAT) { tr("تنسيق النسخة السحابية غير مدعوم.") }
                            manifestProfileKey = manifest.optString("profileKey")
                        }
                        name == LIBRARY_ENTRY -> {
                            libraryJsonRaw = bytes.toString(Charsets.UTF_8)
                        }
                        isPortableRelativePath(name) -> {
                            val target = File(staging, name)
                            require(target.canonicalPath.startsWith(stagingCanonical)) { tr("مسار غير آمن داخل الأرشيف السحابي.") }
                            target.parentFile?.mkdirs()
                            target.writeBytes(bytes)
                            restoredFiles++
                        }
                        else -> throw IllegalArgumentException(tr("ملف غير مسموح داخل الأرشيف السحابي: {0}", name))
                    }
                }
            }

            require(manifestProfileKey == expectedProfileKey) {
                tr("النسخة السحابية لا تطابق هذا الملف (Profile key mismatch).")
            }

            val restoredLibrary = libraryJsonRaw?.let { BrowserLibraryCodec.decode(profileId, it) }

            // Replace only portable state files inside profileDir while preserving dir itself.
            check(profileDir.isDirectory || profileDir.mkdirs()) { tr("تعذر إنشاء مجلد الملف المحلي.") }
            clearPortableFiles(profileDir)
            copyDirectoryContents(staging, profileDir)

            return RestoredProfileState(
                library = restoredLibrary,
                fileCount = restoredFiles,
                uncompressedSizeBytes = totalUncompressed,
            )
        } finally {
            staging.deleteRecursively()
        }
    }

    private fun collectFiles(root: File, prefix: String, out: MutableList<Pair<String, File>>) {
        val children = root.listFiles() ?: return
        for (child in children) {
            val rel = if (prefix.isEmpty()) child.name else "$prefix/${child.name}"
            if (child.isDirectory) {
                if (rel == "storage" || rel.startsWith("storage/default") ||
                    rel.startsWith("storage/permanent") || rel == "sessionstore-backups"
                ) {
                    if (!rel.endsWith("/cache") && !rel.endsWith("/morgue")) {
                        collectFiles(child, rel, out)
                    }
                }
            } else if (child.isFile && isPortableRelativePath(rel)) {
                out.add(rel to child)
            }
        }
    }

    private fun clearPortableFiles(profileDir: File) {
        for (name in exactTopLevelFiles) {
            val file = File(profileDir, name)
            if (file.exists()) file.delete()
        }
        File(profileDir, "storage").takeIf { it.exists() }?.deleteRecursively()
        File(profileDir, "sessionstore-backups").takeIf { it.exists() }?.deleteRecursively()
    }

    private fun copyDirectoryContents(source: File, destination: File) {
        val children = source.listFiles() ?: return
        for (child in children) {
            val target = File(destination, child.name)
            if (child.isDirectory) {
                target.mkdirs()
                copyDirectoryContents(child, target)
            } else {
                target.parentFile?.mkdirs()
                child.copyTo(target, overwrite = true)
            }
        }
    }

    private fun readBounded(input: ZipInputStream, remainingBudget: Long): ByteArray {
        require(remainingBudget >= 0L) { tr("حجم النسخة السحابية يتجاوز الحد المسموح.") }
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var readTotal = 0L
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            readTotal += count
            require(readTotal <= remainingBudget) { tr("حجم النسخة السحابية يتجاوز الحد المسموح.") }
            out.write(buffer, 0, count)
        }
        return out.toByteArray()
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

package com.businz.hrms

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

internal data class CallRecordingSyncOutcome(
    val success: Boolean,
    val uploadedCount: Int,
    val pendingCount: Int,
    val skippedAmbiguous: Int,
    val waitingForWifi: Boolean,
    val stoppedByServer: Boolean,
    val error: String?
)

/**
 * Uploads ONLY existing dialer audio files from the employee's SAF-picked folder
 * that unambiguously match an already-synced Office SIM call made after recording consent.
 *
 * STRICT GUARANTEES:
 * - NEVER records audio.
 * - NEVER deletes or modifies files on the employee's phone (read-only SAF access).
 * - Wi-Fi only by default (auto-queues with WorkManager NetworkType.UNMETERED retry).
 */
internal object CallRecordingEngine {
    private const val WORK_NAME_RECORDING_SYNC = "businz_call_recording_sync"
    private const val MAX_FILE_BYTES = 25L * 1024L * 1024L
    private val ALLOWED_EXTS = setOf(
        "m4a", "mp4", "mp3", "aac", "amr", "awb", "3gp", "3gpp", "ogg", "opus", "wav", "flac"
    )

    fun isOnWifi(context: Context): Boolean {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return false
            val active = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(active) ?: return false
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
        } catch (_: Exception) {
            false
        }
    }

    fun hasPersistedFolderPermission(context: Context, treeUriStr: String): Boolean {
        if (treeUriStr.isBlank()) return false
        return try {
            val target = Uri.parse(treeUriStr)
            context.contentResolver.persistedUriPermissions.any { perm ->
                perm.uri == target && perm.isReadPermission
            }
        } catch (_: Exception) {
            false
        }
    }

    fun extractFriendlyFolderLabel(treeUri: Uri): String {
        return try {
            val docId = DocumentsContract.getTreeDocumentId(treeUri)
            val afterColon = docId.substringAfter(':', docId).trim('/')
            if (afterColon.isNotEmpty()) afterColon else "Selected Recording Folder"
        } catch (_: Exception) {
            treeUri.lastPathSegment?.substringAfter(':') ?: "Selected Recording Folder"
        }
    }

    fun scheduleRecordingSync(
        context: Context,
        delaySeconds: Long = 10L,
        wifiOnly: Boolean = CallRecordingNativeStore.readConfig(context).wifiOnly
    ) {
        try {
            if (!CallTrackingNativeStore.isTrackingActive(context)) return
            if (!CallRecordingNativeStore.isRecordingActive(context)) return

            val constraints = Constraints.Builder()
                .setRequiredNetworkType(
                    if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED
                )
                .build()
            val req = OneTimeWorkRequestBuilder<CallRecordingSyncWorker>()
                .setConstraints(constraints)
                .setInitialDelay(delaySeconds.coerceAtLeast(3L), TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 60, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                WORK_NAME_RECORDING_SYNC,
                ExistingWorkPolicy.REPLACE,
                req
            )
        } catch (_: Throwable) {
        }
    }

    fun cancelRecordingSyncWork(context: Context) {
        try {
            WorkManager.getInstance(context.applicationContext)
                .cancelUniqueWork(WORK_NAME_RECORDING_SYNC)
        } catch (_: Throwable) {
        }
    }

    private fun parseIsoToEpochMs(iso: String): Long {
        val patterns = listOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'"
        )
        for (p in patterns) {
            try {
                val sdf = SimpleDateFormat(p, Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("UTC")
                }
                val parsed = sdf.parse(iso)
                if (parsed != null) return parsed.time
            } catch (_: Exception) {
            }
        }
        return 0L
    }

    private fun listAudioFilesInTree(
        context: Context,
        treeUriStr: String,
        minTimestampMs: Long
    ): List<CandidateRecordingFile> {
        val results = mutableListOf<CandidateRecordingFile>()
        try {
            val treeUri = Uri.parse(treeUriStr)
            val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId)
            val projection = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
            )

            context.contentResolver.query(childrenUri, projection, null, null, null)?.use { c ->
                val idxId = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val idxName = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val idxMime = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                val idxSize = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                val idxMod = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

                while (c.moveToNext()) {
                    if (idxId < 0 || idxName < 0) continue
                    val docId = c.getString(idxId) ?: continue
                    val name = c.getString(idxName)?.trim().orEmpty()
                    if (name.isEmpty()) continue
                    val mime = if (idxMime >= 0) (c.getString(idxMime) ?: "") else ""
                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) continue

                    val ext = name.substringAfterLast('.', "").lowercase(Locale.US)
                    if (!ALLOWED_EXTS.contains(ext)) continue

                    val size = if (idxSize >= 0) c.getLong(idxSize) else 0L
                    if (size <= 0L || size > MAX_FILE_BYTES) continue

                    val lastMod = if (idxMod >= 0) c.getLong(idxMod) else 0L
                    if (lastMod > 0L && lastMod < minTimestampMs - 120_000L) continue

                    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                    val durationSec = readAudioDurationSeconds(context, docUri)
                    results.add(
                        CandidateRecordingFile(
                            documentUri = docUri.toString(),
                            fileName = name,
                            mimeType = resolveAudioMime(ext, mime),
                            sizeBytes = size,
                            lastModifiedMs = lastMod,
                            audioDurationSec = durationSec
                        )
                    )
                }
            }
        } catch (_: Exception) {
        }
        return results.sortedBy { it.lastModifiedMs }
    }

    private fun resolveAudioMime(ext: String, detected: String): String {
        if (detected.startsWith("audio/")) return detected
        return when (ext) {
            "m4a", "mp4" -> "audio/mp4"
            "mp3" -> "audio/mpeg"
            "aac" -> "audio/aac"
            "amr" -> "audio/amr"
            "awb" -> "audio/amr-wb"
            "3gp", "3gpp" -> "audio/3gpp"
            "ogg" -> "audio/ogg"
            "opus" -> "audio/opus"
            "wav" -> "audio/wav"
            "flac" -> "audio/flac"
            else -> "audio/mp4"
        }
    }

    private fun readAudioDurationSeconds(context: Context, docUri: Uri): Int? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, docUri)
            val msStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
            val ms = msStr?.toLongOrNull() ?: return null
            if (ms <= 0L) null else ((ms + 500L) / 1000L).toInt()
        } catch (_: Exception) {
            null
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {
            }
        }
    }

    @Synchronized
    fun syncRecordingsNow(context: Context): CallRecordingSyncOutcome {
        val ctConfig = CallTrackingNativeStore.readConfig(context)
        val recConfig = CallRecordingNativeStore.readConfig(context)

        if (!ctConfig.trackingActive || !recConfig.enabled || recConfig.folderTreeUri.isBlank()) {
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                waitingForWifi = false,
                stoppedByServer = false,
                error = "Call recording sync is not enabled."
            )
        }

        if (!hasPersistedFolderPermission(context, recConfig.folderTreeUri)) {
            val err = "Recording folder permission expired. Please pick your dialer folder again."
            CallRecordingNativeStore.updateSyncState(context, lastError = err)
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                waitingForWifi = false,
                stoppedByServer = false,
                error = err
            )
        }

        // Enforce Wi-Fi only upload by default
        if (recConfig.wifiOnly && !isOnWifi(context)) {
            scheduleRecordingSync(context, delaySeconds = 15L, wifiOnly = true)
            val msg = "Waiting for Wi-Fi to upload call recordings."
            CallRecordingNativeStore.updateSyncState(context, lastError = msg)
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                waitingForWifi = true,
                stoppedByServer = false,
                error = msg
            )
        }

        var accessToken = ctConfig.accessToken
        val eligibleUrl =
            "${ctConfig.apiBaseUrl}/call-tracking/recordings/eligible-calls?deviceIdentifier=${
                URLEncoder.encode(ctConfig.deviceIdentifier, "UTF-8")
            }"
        var eligibleResp = getJson(eligibleUrl, accessToken)
        if (eligibleResp.first == 401 && ctConfig.refreshToken.isNotBlank()) {
            val refreshed = CallTrackingEngine.tryRefreshToken(context, ctConfig)
            if (refreshed != null) {
                accessToken = refreshed
                eligibleResp = getJson(eligibleUrl, accessToken)
            }
        }

        if (eligibleResp.first == 403 &&
            (eligibleResp.second.contains("MODULE_NOT_ENABLED") ||
                eligibleResp.second.contains("RECORDING_SYNC_DISABLED") ||
                eligibleResp.second.contains("RECORDING_CONSENT_REQUIRED"))
        ) {
            cancelRecordingSyncWork(context)
            CallRecordingNativeStore.clearRecordingConfigAndPending(context)
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = 0,
                skippedAmbiguous = 0,
                waitingForWifi = false,
                stoppedByServer = true,
                error = "Recording sync disabled by company policy or consent withdrawal."
            )
        }

        if (eligibleResp.first !in 200..299) {
            scheduleRecordingSync(context, delaySeconds = 30L, wifiOnly = recConfig.wifiOnly)
            val err = "Recording sync delayed — will retry automatically."
            CallRecordingNativeStore.updateSyncState(context, lastError = err)
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                waitingForWifi = false,
                stoppedByServer = false,
                error = err
            )
        }

        val parsedJson = try {
            JSONObject(eligibleResp.second).optJSONObject("data")
        } catch (_: Exception) {
            null
        } ?: return CallRecordingSyncOutcome(false, 0, recConfig.pendingCount, 0, false, false, "Invalid server response")

        val companyEnabled = parsedJson.optBoolean("companyEnabled", false)
        val hasServerConsent = parsedJson.optBoolean("hasActiveRecordingConsent", false)
        if (!companyEnabled || !hasServerConsent) {
            cancelRecordingSyncWork(context)
            CallRecordingNativeStore.clearRecordingConfigAndPending(context)
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = 0,
                skippedAmbiguous = 0,
                waitingForWifi = false,
                stoppedByServer = true,
                error = "Call recording sync is turned off."
            )
        }

        val serverConsentMs = parseIsoToEpochMs(parsedJson.optString("recordingConsentAcceptedAt", ""))
        val effectiveConsentMs = maxOf(recConfig.consentAcceptedAtMs, serverConsentMs)

        val callsArr = parsedJson.optJSONArray("calls")
        val eligibleCalls = mutableListOf<SyncedOfficeCall>()
        if (callsArr != null) {
            for (i in 0 until callsArr.length()) {
                val obj = callsArr.optJSONObject(i) ?: continue
                val startedMs = parseIsoToEpochMs(obj.optString("startedAt", ""))
                if (startedMs < effectiveConsentMs) continue
                eligibleCalls.add(
                    SyncedOfficeCall(
                        callLogId = obj.optString("id"),
                        deviceCallId = obj.optString("deviceCallId"),
                        phoneNumber = obj.optString("phoneNumber"),
                        contactName = obj.optString("contactName", "").ifBlank { null },
                        callType = obj.optString("callType"),
                        startedAtMs = startedMs,
                        durationSeconds = obj.optInt("durationSeconds", 0),
                        simSlot = obj.optString("simSlot")
                    )
                )
            }
        }

        if (eligibleCalls.isEmpty()) {
            val nowMs = System.currentTimeMillis()
            CallRecordingNativeStore.updateSyncState(context, lastSyncAtMs = nowMs, clearError = true)
            return CallRecordingSyncOutcome(true, 0, 0, 0, false, false, null)
        }

        val uploadedKeys = CallRecordingNativeStore.readUploadedFileKeys(context)
        val candidateFiles = listAudioFilesInTree(context, recConfig.folderTreeUri, effectiveConsentMs)
        val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
        val matchedCallIdsInPass = HashSet<String>()

        var uploadedCount = 0
        var skippedAmbiguous = 0
        var failedCount = 0

        for (file in candidateFiles) {
            val fileKey = "${file.documentUri}|${file.sizeBytes}|${file.lastModifiedMs}"
            if (uploadedKeys.contains(fileKey)) continue

            val remainingCalls = eligibleCalls.filter {
                !matchedCallIdsInPass.contains(it.callLogId) &&
                    !uploadedKeys.contains("call:${it.callLogId}")
            }
            if (remainingCalls.isEmpty()) break

            when (
                val match = CallRecordingMatcher.matchRecordingToCalls(
                    file = file,
                    eligibleCalls = remainingCalls,
                    recordingConsentAcceptedAtMs = effectiveConsentMs,
                    manufacturer = manufacturer
                )
            ) {
                is RecordingMatchResult.Ambiguous -> {
                    // STRICT RULE: If two calls could match, DO NOT upload!
                    skippedAmbiguous++
                }
                is RecordingMatchResult.NoMatch -> {
                    // Not a matched post-consent office SIM call — ignore cleanly
                }
                is RecordingMatchResult.Matched -> {
                    val bytes = readBytesFromDocumentUri(context, file.documentUri) ?: continue
                    val matchDetailsJson = JSONObject().apply {
                        put("parserBrand", match.brandParserKey)
                        put("timeDiffSeconds", match.timeDiffSeconds)
                        if (match.durationDiffSeconds != null) {
                            put("durationDiffSeconds", match.durationDiffSeconds)
                        }
                        put("matchMethod", match.matchMethod)
                    }.toString()

                    var upResp = uploadRecordingBinary(
                        urlStr = "${ctConfig.apiBaseUrl}/call-tracking/recordings/upload",
                        bearerToken = accessToken,
                        audioBytes = bytes,
                        mimeType = file.mimeType,
                        callLogId = match.call.callLogId,
                        deviceId = ctConfig.deviceId,
                        deviceIdentifier = ctConfig.deviceIdentifier,
                        originalFileName = file.fileName,
                        durationSeconds = file.audioDurationSec ?: match.call.durationSeconds,
                        phoneBrand = match.brandParserKey,
                        matchDetailsJson = matchDetailsJson
                    )
                    if (upResp.first == 401 && ctConfig.refreshToken.isNotBlank()) {
                        val refreshed = CallTrackingEngine.tryRefreshToken(context, ctConfig)
                        if (refreshed != null) {
                            accessToken = refreshed
                            upResp = uploadRecordingBinary(
                                urlStr = "${ctConfig.apiBaseUrl}/call-tracking/recordings/upload",
                                bearerToken = accessToken,
                                audioBytes = bytes,
                                mimeType = file.mimeType,
                                callLogId = match.call.callLogId,
                                deviceId = ctConfig.deviceId,
                                deviceIdentifier = ctConfig.deviceIdentifier,
                                originalFileName = file.fileName,
                                durationSeconds = file.audioDurationSec ?: match.call.durationSeconds,
                                phoneBrand = match.brandParserKey,
                                matchDetailsJson = matchDetailsJson
                            )
                        }
                    }

                    if (upResp.first in 200..299) {
                        uploadedCount++
                        matchedCallIdsInPass.add(match.call.callLogId)
                        CallRecordingNativeStore.recordUploadedKey(context, fileKey, match.call.callLogId)
                    } else if (upResp.first == 403 &&
                        (upResp.second.contains("RECORDING_SYNC_DISABLED") ||
                            upResp.second.contains("RECORDING_CONSENT_REQUIRED") ||
                            upResp.second.contains("MODULE_NOT_ENABLED"))
                    ) {
                        cancelRecordingSyncWork(context)
                        CallRecordingNativeStore.clearRecordingConfigAndPending(context)
                        return CallRecordingSyncOutcome(
                            success = false,
                            uploadedCount = uploadedCount,
                            pendingCount = 0,
                            skippedAmbiguous = skippedAmbiguous,
                            waitingForWifi = false,
                            stoppedByServer = true,
                            error = "Recording sync stopped by server policy."
                        )
                    } else {
                        failedCount++
                        CallRecordingNativeStore.enqueuePendingDeduplicated(
                            context,
                            JSONObject().apply {
                                put("callLogId", match.call.callLogId)
                                put("documentUri", file.documentUri)
                                put("fileName", file.fileName)
                            }
                        )
                    }
                }
            }
        }

        if (failedCount > 0) {
            scheduleRecordingSync(context, delaySeconds = 45L, wifiOnly = recConfig.wifiOnly)
            val err = "$failedCount recording(s) waiting to retry."
            CallRecordingNativeStore.updateSyncState(context, lastError = err)
            return CallRecordingSyncOutcome(
                success = false,
                uploadedCount = uploadedCount,
                pendingCount = failedCount,
                skippedAmbiguous = skippedAmbiguous,
                waitingForWifi = false,
                stoppedByServer = false,
                error = err
            )
        }

        CallRecordingNativeStore.writePendingRecordings(context, emptyList())
        CallRecordingNativeStore.updateSyncState(
            context,
            lastSyncAtMs = System.currentTimeMillis(),
            clearError = true
        )
        return CallRecordingSyncOutcome(
            success = true,
            uploadedCount = uploadedCount,
            pendingCount = 0,
            skippedAmbiguous = skippedAmbiguous,
            waitingForWifi = false,
            stoppedByServer = false,
            error = null
        )
    }

    private fun readBytesFromDocumentUri(context: Context, docUriStr: String): ByteArray? {
        return try {
            val uri = Uri.parse(docUriStr)
            context.contentResolver.openInputStream(uri)?.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0L
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_FILE_BYTES) return null
                    out.write(buf, 0, read)
                }
                out.toByteArray()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun getJson(urlStr: String, bearerToken: String): Pair<Int, String> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 15_000
                readTimeout = 20_000
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-Client-Platform", "mobile")
                if (bearerToken.isNotBlank()) {
                    setRequestProperty("Authorization", "Bearer $bearerToken")
                }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = if (stream != null) {
                BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            } else {
                ""
            }
            Pair(code, body)
        } catch (e: Exception) {
            Pair(-1, e.localizedMessage ?: "Network error")
        } finally {
            conn?.disconnect()
        }
    }

    private fun uploadRecordingBinary(
        urlStr: String,
        bearerToken: String,
        audioBytes: ByteArray,
        mimeType: String,
        callLogId: String,
        deviceId: String,
        deviceIdentifier: String,
        originalFileName: String,
        durationSeconds: Int,
        phoneBrand: String,
        matchDetailsJson: String
    ): Pair<Int, String> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 20_000
                readTimeout = 45_000
                doOutput = true
                setFixedLengthStreamingMode(audioBytes.size)
                setRequestProperty("Content-Type", mimeType)
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-Client-Platform", "mobile")
                setRequestProperty("X-Call-Log-Id", callLogId)
                if (deviceId.isNotBlank()) setRequestProperty("X-Device-Id", deviceId)
                if (deviceIdentifier.isNotBlank()) {
                    setRequestProperty("X-Device-Identifier", deviceIdentifier)
                }
                setRequestProperty(
                    "X-Original-File-Name",
                    URLEncoder.encode(originalFileName, "UTF-8").replace("+", "%20")
                )
                setRequestProperty("X-Duration-Seconds", durationSeconds.toString())
                setRequestProperty("X-Phone-Brand", phoneBrand)
                setRequestProperty("X-Match-Details", matchDetailsJson)
                if (bearerToken.isNotBlank()) {
                    setRequestProperty("Authorization", "Bearer $bearerToken")
                }
            }
            conn.outputStream.use { os ->
                os.write(audioBytes)
                os.flush()
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = if (stream != null) {
                BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            } else {
                ""
            }
            Pair(code, body)
        } catch (e: Exception) {
            Pair(-1, e.localizedMessage ?: "Network error")
        } finally {
            conn?.disconnect()
        }
    }
}

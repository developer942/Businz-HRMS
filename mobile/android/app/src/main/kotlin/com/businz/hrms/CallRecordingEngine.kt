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
    val foundCount: Int,
    val uploadedCount: Int,
    val skippedCount: Int,
    val pendingCount: Int,
    val skippedAmbiguous: Int,
    val wrongFolder: Boolean,
    val waitingForWifi: Boolean,
    val stoppedByServer: Boolean,
    val summary: String,
    val error: String?
)

internal data class FolderScanResult(
    val effectiveFolderLabel: String,
    val usedCallSubfolder: Boolean,
    val totalAudioFilesInFolder: Int,
    val preConsentCount: Int,
    val candidateFiles: List<CandidateRecordingFile>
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
    const val WRONG_FOLDER_MESSAGE = "Wrong folder, please select Recordings/Call"
    private const val WORK_NAME_RECORDING_SYNC = "businz_call_recording_sync"
    private const val MAX_FILE_BYTES = 25L * 1024L * 1024L
    private val ALLOWED_EXTS = setOf(
        "m4a", "mp4", "mp3", "aac", "amr", "awb", "3gp", "3gpp", "ogg", "opus", "wav", "flac"
    )
    private val CALL_SUBFOLDER_NAMES = setOf(
        "call", "calls", "call recordings", "call_recordings", "callrecording", "call record"
    )

    internal fun buildSyncSummary(
        foundCount: Int,
        uploadedCount: Int,
        skippedAlreadyUploaded: Int = 0,
        skippedPreConsent: Int = 0,
        skippedNoMatch: Int = 0,
        skippedAmbiguous: Int = 0,
        skippedExcluded: Int = 0,
        wrongFolder: Boolean = false,
        waitingForWifi: Boolean = false
    ): String {
        if (wrongFolder) return WRONG_FOLDER_MESSAGE
        if (waitingForWifi) {
            return if (foundCount > 0) {
                "Found $foundCount · Waiting for Wi-Fi to upload"
            } else {
                "Waiting for Wi-Fi to check and upload recordings"
            }
        }
        val totalSkipped =
            skippedAlreadyUploaded + skippedPreConsent + skippedNoMatch + skippedAmbiguous + skippedExcluded
        if (totalSkipped <= 0) {
            return "Found $foundCount · Uploaded $uploadedCount · Skipped 0"
        }
        val reasons = mutableListOf<String>()
        if (skippedAlreadyUploaded > 0) reasons.add("$skippedAlreadyUploaded already uploaded")
        if (skippedPreConsent > 0) reasons.add("$skippedPreConsent before consent")
        if (skippedExcluded > 0) reasons.add("$skippedExcluded excluded number")
        if (skippedAmbiguous > 0) reasons.add("$skippedAmbiguous matched 2+ calls")
        if (skippedNoMatch > 0) reasons.add("$skippedNoMatch no matching office SIM call")
        return "Found $foundCount · Uploaded $uploadedCount · Skipped $totalSkipped (${reasons.joinToString(", ")})"
    }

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

    /**
     * If the employee picked the parent "Recordings" folder, detects its "Call"
     * subfolder automatically (read-only) and returns "Recordings/Call".
     */
    fun resolveEffectiveFolderLabel(context: Context, treeUri: Uri): String {
        val baseLabel = extractFriendlyFolderLabel(treeUri)
        val sub = findCallSubfolderDocId(context, treeUri)
        return if (sub != null) {
            val baseTrim = baseLabel.trimEnd('/')
            if (baseTrim.lowercase(Locale.US).endsWith("/${sub.second.lowercase(Locale.US)}")) {
                baseTrim
            } else {
                "$baseTrim/${sub.second}"
            }
        } else {
            baseLabel
        }
    }

    private fun findCallSubfolderDocId(context: Context, treeUri: Uri): Pair<String, String>? {
        return try {
            val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val rootLabelLower = extractFriendlyFolderLabel(treeUri).trimEnd('/').lowercase(Locale.US)
            // Already inside a Call folder -> scan directly
            if (rootLabelLower == "call" || rootLabelLower.endsWith("/call")) {
                return null
            }
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, rootDocId)
            val projection = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE
            )
            var exactCall: Pair<String, String>? = null
            var fallbackCall: Pair<String, String>? = null
            context.contentResolver.query(childrenUri, projection, null, null, null)?.use { c ->
                val idxId = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val idxName = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val idxMime = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                while (c.moveToNext()) {
                    if (idxId < 0 || idxName < 0 || idxMime < 0) continue
                    val mime = c.getString(idxMime) ?: ""
                    if (mime != DocumentsContract.Document.MIME_TYPE_DIR) continue
                    val name = c.getString(idxName)?.trim().orEmpty()
                    val docId = c.getString(idxId) ?: continue
                    val lower = name.lowercase(Locale.US)
                    if (lower == "call") {
                        exactCall = Pair(docId, name)
                        break
                    } else if (CALL_SUBFOLDER_NAMES.contains(lower) && fallbackCall == null) {
                        fallbackCall = Pair(docId, name)
                    }
                }
            }
            exactCall ?: fallbackCall
        } catch (_: Exception) {
            null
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

    private fun scanAudioFilesInTree(
        context: Context,
        treeUriStr: String,
        minTimestampMs: Long
    ): FolderScanResult {
        val results = mutableListOf<CandidateRecordingFile>()
        var totalAudioFilesInFolder = 0
        var preConsentCount = 0
        var effectiveLabel = "Selected Recording Folder"
        var usedSubfolder = false

        try {
            val treeUri = Uri.parse(treeUriStr)
            val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val baseLabel = extractFriendlyFolderLabel(treeUri)
            effectiveLabel = baseLabel

            // Auto-descend into "Call" subfolder when employee picked parent "Recordings" folder
            val callSubfolder = findCallSubfolderDocId(context, treeUri)
            val targetDocId = if (callSubfolder != null) {
                usedSubfolder = true
                effectiveLabel = "${baseLabel.trimEnd('/')}/${callSubfolder.second}"
                callSubfolder.first
            } else {
                rootDocId
            }

            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, targetDocId)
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

                    totalAudioFilesInFolder++

                    val lastMod = if (idxMod >= 0) c.getLong(idxMod) else 0L
                    if (lastMod > 0L && lastMod < minTimestampMs - 120_000L) {
                        preConsentCount++
                        continue
                    }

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
        return FolderScanResult(
            effectiveFolderLabel = effectiveLabel,
            usedCallSubfolder = usedSubfolder,
            totalAudioFilesInFolder = totalAudioFilesInFolder,
            preConsentCount = preConsentCount,
            candidateFiles = results.sortedBy { it.lastModifiedMs }
        )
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
                foundCount = 0,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                wrongFolder = false,
                waitingForWifi = false,
                stoppedByServer = false,
                summary = "Call recording sync is turned off.",
                error = "Call recording sync is not enabled."
            )
        }

        if (!hasPersistedFolderPermission(context, recConfig.folderTreeUri)) {
            val err = "Recording folder permission expired. Please pick Recordings/Call again."
            CallRecordingNativeStore.updateSyncState(
                context,
                lastError = err,
                lastSyncSummary = err,
                wrongFolder = true
            )
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = 0,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                wrongFolder = true,
                waitingForWifi = false,
                stoppedByServer = false,
                summary = err,
                error = err
            )
        }

        // First scan folder (read-only, works offline too!) so we can auto-detect
        // Recordings/Call and warn immediately if the wrong folder was selected.
        val initialScan = scanAudioFilesInTree(
            context = context,
            treeUriStr = recConfig.folderTreeUri,
            minTimestampMs = recConfig.consentAcceptedAtMs
        )
        if (initialScan.usedCallSubfolder && initialScan.effectiveFolderLabel.isNotBlank()) {
            CallRecordingNativeStore.updateSyncState(
                context,
                resolvedFolderLabel = initialScan.effectiveFolderLabel
            )
        }

        if (initialScan.totalAudioFilesInFolder == 0) {
            CallRecordingNativeStore.updateSyncState(
                context,
                lastSyncAtMs = System.currentTimeMillis(),
                lastError = WRONG_FOLDER_MESSAGE,
                lastSyncSummary = WRONG_FOLDER_MESSAGE,
                wrongFolder = true,
                resolvedFolderLabel = initialScan.effectiveFolderLabel
            )
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = 0,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = 0,
                skippedAmbiguous = 0,
                wrongFolder = true,
                waitingForWifi = false,
                stoppedByServer = false,
                summary = WRONG_FOLDER_MESSAGE,
                error = WRONG_FOLDER_MESSAGE
            )
        }

        // Enforce Wi-Fi only upload by default
        if (recConfig.wifiOnly && !isOnWifi(context)) {
            scheduleRecordingSync(context, delaySeconds = 15L, wifiOnly = true)
            val summary = buildSyncSummary(
                foundCount = initialScan.candidateFiles.size,
                uploadedCount = 0,
                waitingForWifi = true
            )
            CallRecordingNativeStore.updateSyncState(
                context,
                lastError = summary,
                lastSyncSummary = summary,
                wrongFolder = false
            )
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = initialScan.candidateFiles.size,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = initialScan.candidateFiles.size,
                skippedAmbiguous = 0,
                wrongFolder = false,
                waitingForWifi = true,
                stoppedByServer = false,
                summary = summary,
                error = summary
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
            val msg = "Recording sync disabled by company policy or consent withdrawal."
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = 0,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = 0,
                skippedAmbiguous = 0,
                wrongFolder = false,
                waitingForWifi = false,
                stoppedByServer = true,
                summary = msg,
                error = msg
            )
        }

        if (eligibleResp.first !in 200..299) {
            scheduleRecordingSync(context, delaySeconds = 30L, wifiOnly = recConfig.wifiOnly)
            val err = "Recording sync delayed — will retry automatically."
            CallRecordingNativeStore.updateSyncState(
                context,
                lastError = err,
                lastSyncSummary = err,
                wrongFolder = false
            )
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = initialScan.candidateFiles.size,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = recConfig.pendingCount,
                skippedAmbiguous = 0,
                wrongFolder = false,
                waitingForWifi = false,
                stoppedByServer = false,
                summary = err,
                error = err
            )
        }

        val parsedJson = try {
            JSONObject(eligibleResp.second).optJSONObject("data")
        } catch (_: Exception) {
            null
        } ?: return CallRecordingSyncOutcome(
            false, 0, 0, 0, recConfig.pendingCount, 0, false, false, false,
            "Invalid server response", "Invalid server response"
        )

        val companyEnabled = parsedJson.optBoolean("companyEnabled", false)
        val hasServerConsent = parsedJson.optBoolean("hasActiveRecordingConsent", false)
        if (!companyEnabled || !hasServerConsent) {
            cancelRecordingSyncWork(context)
            CallRecordingNativeStore.clearRecordingConfigAndPending(context)
            val msg = "Call recording sync is turned off."
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = 0,
                uploadedCount = 0,
                skippedCount = 0,
                pendingCount = 0,
                skippedAmbiguous = 0,
                wrongFolder = false,
                waitingForWifi = false,
                stoppedByServer = true,
                summary = msg,
                error = msg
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

        // Refresh excluded numbers cache when online so phone never uploads excluded recordings
        CallTrackingEngine.refreshExcludedNumbersBestEffort(context, ctConfig)
        val excludedLast10 = CallTrackingNativeStore.readExcludedLast10(context)

        val uploadedKeys = CallRecordingNativeStore.readUploadedFileKeys(context)
        val scan = if (effectiveConsentMs > recConfig.consentAcceptedAtMs) {
            scanAudioFilesInTree(context, recConfig.folderTreeUri, effectiveConsentMs)
        } else {
            initialScan
        }
        val candidateFiles = scan.candidateFiles
        val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
        val matchedCallIdsInPass = HashSet<String>()

        val foundCount = scan.totalAudioFilesInFolder
        var uploadedCount = 0
        var skippedAlreadyUploaded = 0
        var skippedPreConsent = scan.preConsentCount
        var skippedNoMatch = 0
        var skippedAmbiguous = 0
        var skippedExcluded = 0
        var failedCount = 0

        for (file in candidateFiles) {
            val fileKey = "${file.documentUri}|${file.sizeBytes}|${file.lastModifiedMs}"
            if (uploadedKeys.contains(fileKey)) {
                skippedAlreadyUploaded++
                continue
            }

            // Phone-side excluded number check on unsaved-number filenames before matching
            val parsedPreview = CallRecordingParserRegistry
                .parserForManufacturer(manufacturer)
                .parseFilename(file.fileName, TimeZone.getDefault())
            if (parsedPreview != null && parsedPreview.isUnsavedPhoneNumber) {
                val fileLast10 = CallRecordingMatcher.phoneLastDigits(parsedPreview.digitsInLabel)
                if (fileLast10.length >= 7 && excludedLast10.contains(fileLast10)) {
                    skippedExcluded++
                    continue
                }
            }

            val remainingCalls = eligibleCalls.filter {
                !matchedCallIdsInPass.contains(it.callLogId) &&
                    !uploadedKeys.contains("call:${it.callLogId}")
            }
            if (remainingCalls.isEmpty()) {
                skippedNoMatch++
                continue
            }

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
                    if (match.reason.contains("pre-dates", ignoreCase = true)) {
                        skippedPreConsent++
                    } else {
                        skippedNoMatch++
                    }
                }
                is RecordingMatchResult.Matched -> {
                    // Phone-side excluded check on matched call's phone number
                    val matchedLast10 = CallRecordingMatcher.phoneLastDigits(match.call.phoneNumber)
                    if (matchedLast10.length >= 7 && excludedLast10.contains(matchedLast10)) {
                        skippedExcluded++
                        continue
                    }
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
                    } else if (upResp.first == 403 && upResp.second.contains("CALL_NUMBER_EXCLUDED")) {
                        skippedExcluded++
                        CallRecordingNativeStore.recordUploadedKey(context, fileKey, match.call.callLogId)
                    } else if (upResp.first == 403 &&
                        (upResp.second.contains("RECORDING_SYNC_DISABLED") ||
                            upResp.second.contains("RECORDING_CONSENT_REQUIRED") ||
                            upResp.second.contains("MODULE_NOT_ENABLED"))
                    ) {
                        cancelRecordingSyncWork(context)
                        CallRecordingNativeStore.clearRecordingConfigAndPending(context)
                        val msg = "Recording sync stopped by server policy."
                        return CallRecordingSyncOutcome(
                            success = false,
                            foundCount = foundCount,
                            uploadedCount = uploadedCount,
                            skippedCount = skippedAlreadyUploaded + skippedPreConsent + skippedNoMatch + skippedAmbiguous,
                            pendingCount = 0,
                            skippedAmbiguous = skippedAmbiguous,
                            wrongFolder = false,
                            waitingForWifi = false,
                            stoppedByServer = true,
                            summary = msg,
                            error = msg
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

        val totalSkipped =
            skippedAlreadyUploaded + skippedPreConsent + skippedNoMatch + skippedAmbiguous + skippedExcluded
        val summary = buildSyncSummary(
            foundCount = foundCount,
            uploadedCount = uploadedCount,
            skippedAlreadyUploaded = skippedAlreadyUploaded,
            skippedPreConsent = skippedPreConsent,
            skippedNoMatch = skippedNoMatch,
            skippedAmbiguous = skippedAmbiguous,
            skippedExcluded = skippedExcluded
        )

        if (failedCount > 0) {
            scheduleRecordingSync(context, delaySeconds = 45L, wifiOnly = recConfig.wifiOnly)
            val err = "$summary · $failedCount waiting to retry."
            CallRecordingNativeStore.updateSyncState(
                context,
                lastError = err,
                lastSyncSummary = err,
                wrongFolder = false
            )
            return CallRecordingSyncOutcome(
                success = false,
                foundCount = foundCount,
                uploadedCount = uploadedCount,
                skippedCount = totalSkipped,
                pendingCount = failedCount,
                skippedAmbiguous = skippedAmbiguous,
                wrongFolder = false,
                waitingForWifi = false,
                stoppedByServer = false,
                summary = err,
                error = err
            )
        }

        CallRecordingNativeStore.writePendingRecordings(context, emptyList())
        CallRecordingNativeStore.updateSyncState(
            context,
            lastSyncAtMs = System.currentTimeMillis(),
            clearError = true,
            lastSyncSummary = summary,
            wrongFolder = false,
            resolvedFolderLabel = scan.effectiveFolderLabel
        )
        return CallRecordingSyncOutcome(
            success = true,
            foundCount = foundCount,
            uploadedCount = uploadedCount,
            skippedCount = totalSkipped,
            pendingCount = 0,
            skippedAmbiguous = skippedAmbiguous,
            wrongFolder = false,
            waitingForWifi = false,
            stoppedByServer = false,
            summary = summary,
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

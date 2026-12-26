package com.businz.hrms

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.CallLog
import android.telecom.TelecomManager
import android.telephony.SubscriptionInfo
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

internal data class CallSyncOutcome(
    val success: Boolean,
    val uploadedCount: Int,
    val pendingCount: Int,
    val skippedUnidentifiedSim: Int,
    val skippedOtherSim: Int,
    val lastSyncAtMs: Long,
    val error: String?,
    val stoppedByServer: Boolean = false
)

internal object CallTrackingEngine {
    private const val WORK_NAME_PERIODIC = "businz_call_tracking_periodic_sync"
    private const val WORK_NAME_POST_CALL = "businz_call_tracking_post_call_sync"
    private const val WORK_NAME_OFFLINE_FLUSH = "businz_call_tracking_offline_flush"
    const val INPUT_TRIGGER = "trigger"
    const val TRIGGER_PERIODIC = "periodic"
    const val TRIGGER_POST_CALL = "post_call"
    const val TRIGGER_OFFLINE_FLUSH = "offline_flush"
    private const val MAX_BATCH_SIZE = 100

    fun hasCallPermissions(context: Context): Boolean {
        val callLog = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_CALL_LOG
        ) == PackageManager.PERMISSION_GRANTED
        val phoneState = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED
        return callLog && phoneState
    }

    @SuppressLint("MissingPermission")
    fun getActiveSims(context: Context): List<Map<String, Any>> {
        if (ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_PHONE_STATE
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return emptyList()
        }
        val list = mutableListOf<Map<String, Any>>()
        try {
            val subMgr = context.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as? SubscriptionManager
            val subs: List<SubscriptionInfo> = subMgr?.activeSubscriptionInfoList ?: emptyList()
            for (sub in subs.sortedBy { it.simSlotIndex }) {
                val slotNum = sub.simSlotIndex + 1
                if (slotNum !in 1..2) continue
                val carrier = sub.carrierName?.toString()?.trim().orEmpty()
                val display = sub.displayName?.toString()?.trim().orEmpty()
                val label = when {
                    carrier.isNotEmpty() && display.isNotEmpty() && !display.equals(carrier, ignoreCase = true) ->
                        "$carrier ($display)"
                    carrier.isNotEmpty() -> carrier
                    display.isNotEmpty() -> display
                    else -> "SIM $slotNum"
                }
                val iccId = try {
                    sub.iccId?.trim().orEmpty()
                } catch (_: SecurityException) {
                    ""
                }
                list.add(
                    mapOf(
                        "slot" to slotNum,
                        "simSlotLabel" to "SIM $slotNum",
                        "carrierName" to carrier,
                        "displayName" to label,
                        "subscriptionId" to sub.subscriptionId.toString(),
                        "iccId" to iccId
                    )
                )
            }
        } catch (_: Exception) {
        }
        return list
    }

    fun schedulePeriodicSync(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val input = Data.Builder().putString(INPUT_TRIGGER, TRIGGER_PERIODIC).build()
        val request = PeriodicWorkRequestBuilder<CallTrackingSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .setInputData(input)
            .build()
        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            WORK_NAME_PERIODIC,
            ExistingPeriodicWorkPolicy.UPDATE,
            request
        )
    }

    /**
     * Schedules a one-shot sync [delaySeconds] after a call ends (even when offline or app closed).
     * Runs without a network constraint so offline calls are read and saved to the local queue
     * right away, then immediately triggers [scheduleOfflineFlushWhenConnected] if offline.
     */
    fun schedulePostCallSync(context: Context, delaySeconds: Long = 5L) {
        try {
            val input = Data.Builder().putString(INPUT_TRIGGER, TRIGGER_POST_CALL).build()
            val request = OneTimeWorkRequestBuilder<CallTrackingSyncWorker>()
                .setInitialDelay(delaySeconds.coerceAtLeast(3L), TimeUnit.SECONDS)
                .setInputData(input)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                WORK_NAME_POST_CALL,
                ExistingWorkPolicy.REPLACE,
                request
            )
        } catch (_: Throwable) {
        }
    }

    /**
     * Enqueues a network-constrained one-shot upload so saved offline calls upload
     * automatically the moment internet returns without waiting for the 15-minute backup.
     */
    fun scheduleOfflineFlushWhenConnected(context: Context) {
        try {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val input = Data.Builder().putString(INPUT_TRIGGER, TRIGGER_OFFLINE_FLUSH).build()
            val request = OneTimeWorkRequestBuilder<CallTrackingSyncWorker>()
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .setInputData(input)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                WORK_NAME_OFFLINE_FLUSH,
                ExistingWorkPolicy.KEEP,
                request
            )
        } catch (_: Throwable) {
        }
    }

    fun cancelPeriodicSync(context: Context) {
        cancelAllSyncWork(context)
    }

    fun cancelAllSyncWork(context: Context) {
        try {
            val wm = WorkManager.getInstance(context.applicationContext)
            wm.cancelUniqueWork(WORK_NAME_PERIODIC)
            wm.cancelUniqueWork(WORK_NAME_POST_CALL)
            wm.cancelUniqueWork(WORK_NAME_OFFLINE_FLUSH)
            CallRecordingEngine.cancelRecordingSyncWork(context)
        } catch (_: Throwable) {
        }
    }

    private fun toUtcIso(epochMs: Long): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(Date(epochMs))
    }

    /**
     * Reads call log entries strictly made AFTER [config.consentAcceptedAtMs], matching
     * ONLY the employee's selected Office SIM. Any call whose SIM cannot be unambiguously
     * identified is strictly SKIPPED (never uploaded).
     */
    @SuppressLint("MissingPermission")
    private fun readNewOfficeSimCalls(
        context: Context,
        config: CallTrackingLocalConfig
    ): Triple<List<JSONObject>, Int, Int> {
        if (!hasCallPermissions(context)) return Triple(emptyList(), 0, 0)
        if (config.consentAcceptedAtMs <= 0L || config.selectedSimSlot !in 1..2) {
            return Triple(emptyList(), 0, 0)
        }

        val activeSims = getActiveSims(context)
        val subIdToSlot = HashMap<String, Int>()
        val iccToSlot = HashMap<String, Int>()
        for (sim in activeSims) {
            val slot = (sim["slot"] as? Int) ?: continue
            val subId = (sim["subscriptionId"] as? String)?.trim().orEmpty()
            val icc = (sim["iccId"] as? String)?.trim().orEmpty()
            if (subId.isNotEmpty()) subIdToSlot[subId] = slot
            if (icc.isNotEmpty()) iccToSlot[icc.lowercase(Locale.US)] = slot
        }
        // Also seed directly from configured office SIM selection
        if (config.selectedSimSubId.isNotBlank()) {
            subIdToSlot[config.selectedSimSubId.trim()] = config.selectedSimSlot
        }
        if (config.selectedSimIccId.isNotBlank()) {
            iccToSlot[config.selectedSimIccId.trim().lowercase(Locale.US)] = config.selectedSimSlot
        }

        // Also map TelecomManager PhoneAccountHandle IDs where available (Android 11+
        // TelephonyManager.getSubscriptionId resolves opaque vendor PhoneAccountHandle IDs).
        try {
            val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
            val accounts = telecom?.callCapablePhoneAccounts ?: emptyList()
            for (handle in accounts) {
                val handleId = handle.id?.trim().orEmpty()
                if (handleId.isEmpty()) continue
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && telephony != null) {
                    try {
                        val subId = telephony.getSubscriptionId(handle)
                        if (subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                            subIdToSlot[subId.toString()]?.let { slot ->
                                subIdToSlot[handleId] = slot
                            }
                        }
                    } catch (_: SecurityException) {
                    }
                }
                val lower = handleId.lowercase(Locale.US)
                for ((icc, slot) in iccToSlot) {
                    if (icc.length >= 8 && lower.contains(icc)) {
                        subIdToSlot[handleId] = slot
                    }
                }
            }
        } catch (_: Exception) {
        }

        // Look back up to 2 hours (always strictly clamped >= consentAcceptedAtMs) so even
        // long calls overlapping with missed/call-waiting calls are never skipped, while
        // filtering out already-uploaded keys locally to avoid redundant network uploads.
        val overlapMs = 2L * 60L * 60L * 1000L
        val sinceMs = maxOf(
            config.consentAcceptedAtMs,
            if (config.lastReadAtMs > config.consentAcceptedAtMs) config.lastReadAtMs - overlapMs else config.consentAcceptedAtMs
        )
        val alreadyUploadedKeys = CallTrackingNativeStore.readUploadedCallKeys(context)
        val excludedLast10 = CallTrackingNativeStore.readExcludedLast10(context)

        val collected = mutableListOf<JSONObject>()
        var skippedUnidentifiedSim = 0
        var skippedOtherSim = 0
        var maxSeenDateMs = config.lastReadAtMs

        val cursor = try {
            context.contentResolver.query(
                CallLog.Calls.CONTENT_URI,
                null,
                "${CallLog.Calls.DATE} >= ?",
                arrayOf(sinceMs.toString()),
                "${CallLog.Calls.DATE} ASC"
            )
        } catch (_: Exception) {
            null
        } ?: return Triple(emptyList(), 0, 0)

        cursor.use { c ->
            val idxId = c.getColumnIndex(CallLog.Calls._ID)
            val idxNumber = c.getColumnIndex(CallLog.Calls.NUMBER)
            val idxName = c.getColumnIndex(CallLog.Calls.CACHED_NAME)
            val idxType = c.getColumnIndex(CallLog.Calls.TYPE)
            val idxDate = c.getColumnIndex(CallLog.Calls.DATE)
            val idxDuration = c.getColumnIndex(CallLog.Calls.DURATION)
            val idxPhoneAccountId = c.getColumnIndex(CallLog.Calls.PHONE_ACCOUNT_ID)
            val idxSimId = listOf("sim_id", "simid", "sub_id", "subscription_id")
                .map { c.getColumnIndex(it) }
                .firstOrNull { it >= 0 } ?: -1

            while (c.moveToNext()) {
                if (idxId < 0 || idxNumber < 0 || idxType < 0 || idxDate < 0 || idxDuration < 0) continue
                val dateMs = c.getLong(idxDate)
                if (dateMs < config.consentAcceptedAtMs) continue
                if (dateMs > maxSeenDateMs) maxSeenDateMs = dateMs

                val rawNumber = c.getString(idxNumber)?.trim().orEmpty()
                val digitsOnly = rawNumber.replace(Regex("\\D"), "")
                if (digitsOnly.length < 3) continue
                val last10 = if (digitsOnly.length >= 10) digitsOnly.takeLast(10) else digitsOnly
                // Strictly skip company internal & employee personal excluded numbers on the phone
                if (last10.length >= 7 && excludedLast10.contains(last10)) continue

                val callType = when (c.getInt(idxType)) {
                    CallLog.Calls.INCOMING_TYPE -> "incoming"
                    CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                    CallLog.Calls.MISSED_TYPE -> "missed"
                    CallLog.Calls.REJECTED_TYPE -> "rejected"
                    else -> continue
                }

                // Resolve SIM slot STRICTLY. If SIM cannot be identified, SKIP the call!
                val accountId = if (idxPhoneAccountId >= 0) c.getString(idxPhoneAccountId)?.trim().orEmpty() else ""
                val extraSimVal = if (idxSimId >= 0) c.getString(idxSimId)?.trim().orEmpty() else ""
                val resolvedSlot = resolveSlotForCall(
                    accountId = accountId,
                    extraSimVal = extraSimVal,
                    subIdToSlot = subIdToSlot,
                    iccToSlot = iccToSlot,
                    activeSimsCount = activeSims.size,
                    singleActiveSimSlot = if (activeSims.size == 1) (activeSims[0]["slot"] as? Int) else null
                )

                if (resolvedSlot == null) {
                    skippedUnidentifiedSim++
                    continue
                }
                if (resolvedSlot != config.selectedSimSlot) {
                    skippedOtherSim++
                    continue
                }

                val deviceCallId = c.getString(idxId)?.trim().orEmpty()
                if (deviceCallId.isEmpty()) continue
                val contactName = if (idxName >= 0) c.getString(idxName)?.trim() else null
                val durationSec = c.getInt(idxDuration).coerceAtLeast(0)

                val item = JSONObject().apply {
                    put("deviceCallId", deviceCallId)
                    put("phoneNumber", rawNumber)
                    if (!contactName.isNullOrBlank()) put("contactName", contactName)
                    put("callType", callType)
                    put("startedAt", toUtcIso(dateMs))
                    put("durationSeconds", durationSec)
                    put("simSlot", "SIM ${config.selectedSimSlot}")
                }
                if (alreadyUploadedKeys.contains(CallTrackingNativeStore.callDedupKey(item))) {
                    continue
                }
                collected.add(item)
            }
        }

        if (maxSeenDateMs > config.lastReadAtMs) {
            CallTrackingNativeStore.updateReadAndSyncState(context, lastReadAtMs = maxSeenDateMs)
        }
        return Triple(collected, skippedUnidentifiedSim, skippedOtherSim)
    }

    private fun resolveSlotForCall(
        accountId: String,
        extraSimVal: String,
        subIdToSlot: Map<String, Int>,
        iccToSlot: Map<String, Int>,
        activeSimsCount: Int,
        singleActiveSimSlot: Int?
    ): Int? {
        val candidates = listOf(accountId, extraSimVal).filter { it.isNotBlank() }
        for (raw in candidates) {
            // Exact subscriptionId match
            subIdToSlot[raw]?.let { return it }
            // Exact or substring ICCID match (Android often stores ICCID or ICCID-derived phone_account_id)
            val lower = raw.lowercase(Locale.US)
            iccToSlot[lower]?.let { return it }
            for ((icc, slot) in iccToSlot) {
                if (icc.length >= 8 && (lower.contains(icc) || icc.contains(lower))) {
                    return slot
                }
            }
            // Match exact numeric subscription ID embedded as prefix/suffix
            for ((subId, slot) in subIdToSlot) {
                if (subId.isNotEmpty() && (raw == subId || raw.endsWith("_$subId") || raw.endsWith(":$subId"))) {
                    return slot
                }
            }
            // Explicit vendor slot markers like "SIM 1", "sim1", "slot_0"
            when (lower.replace(Regex("[\\s_-]+"), "")) {
                "sim1", "slot1" -> return 1
                "sim2", "slot2" -> return 2
            }
        }
        // Single-SIM device where Android omits PHONE_ACCOUNT_ID on the only physical SIM:
        // STILL require non-empty accountId OR exactly 1 active SIM detected by SubscriptionManager
        if (activeSimsCount == 1 && singleActiveSimSlot != null && candidates.isNotEmpty()) {
            return singleActiveSimSlot
        }
        // Dual-SIM or missing SIM metadata -> strictly unidentified -> SKIP!
        return null
    }

    @Synchronized
    fun syncNow(
        context: Context,
        updateLastSyncIfEmpty: Boolean = true,
        connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 25_000,
        maxBatches: Int = Int.MAX_VALUE
    ): CallSyncOutcome {
        val config = CallTrackingNativeStore.readConfig(context)
        if (!config.trackingActive || config.employeeId.isBlank() || config.apiBaseUrl.isBlank()) {
            return CallSyncOutcome(
                success = false,
                uploadedCount = 0,
                pendingCount = CallTrackingNativeStore.readPendingCalls(context).size,
                skippedUnidentifiedSim = 0,
                skippedOtherSim = 0,
                lastSyncAtMs = config.lastSyncAtMs,
                error = "Call tracking is not active."
            )
        }

        // 0. Refresh excluded numbers list from server (best-effort when online)
        refreshExcludedNumbersBestEffort(context, config, connectTimeoutMs, readTimeoutMs)

        // 1. Read any newly completed office-SIM calls & save into local offline queue first
        val (newCalls, skippedUnknown, skippedOther) = readNewOfficeSimCalls(context, config)
        var pending = if (newCalls.isNotEmpty()) {
            CallTrackingNativeStore.enqueueCallsDeduplicated(context, newCalls)
            CallTrackingNativeStore.readPendingCalls(context)
        } else {
            CallTrackingNativeStore.readPendingCalls(context)
        }

        if (pending.isEmpty()) {
            val effectiveLastSync = if (updateLastSyncIfEmpty) {
                val nowMs = System.currentTimeMillis()
                CallTrackingNativeStore.updateReadAndSyncState(context, lastSyncAtMs = nowMs, clearError = true)
                nowMs
            } else {
                config.lastSyncAtMs
            }
            return CallSyncOutcome(
                success = true,
                uploadedCount = 0,
                pendingCount = 0,
                skippedUnidentifiedSim = skippedUnknown,
                skippedOtherSim = skippedOther,
                lastSyncAtMs = effectiveLastSync,
                error = null
            )
        }

        // 2. Upload pending queue in safe chunks of MAX_BATCH_SIZE (100)
        var currentAccessToken = config.accessToken
        var uploadedTotal = 0
        var batchesUploaded = 0

        while (pending.isNotEmpty() && batchesUploaded < maxBatches) {
            val chunk = pending.take(MAX_BATCH_SIZE)
            val bodyObj = JSONObject().apply {
                if (config.deviceId.isNotBlank()) put("deviceId", config.deviceId)
                put("deviceIdentifier", config.deviceIdentifier)
                val arr = JSONArray()
                for (c in chunk) arr.put(c)
                put("calls", arr)
            }

            var response = postJson(
                urlStr = "${config.apiBaseUrl}/call-tracking/calls/batch",
                jsonBody = bodyObj.toString(),
                bearerToken = currentAccessToken,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs
            )

            // If access token expired while in background, refresh once using stored refresh token
            if (response.first == 401 && config.refreshToken.isNotBlank()) {
                val refreshed = tryRefreshToken(context, config, connectTimeoutMs, readTimeoutMs)
                if (refreshed != null) {
                    currentAccessToken = refreshed
                    response = postJson(
                        urlStr = "${config.apiBaseUrl}/call-tracking/calls/batch",
                        jsonBody = bodyObj.toString(),
                        bearerToken = currentAccessToken,
                        connectTimeoutMs = connectTimeoutMs,
                        readTimeoutMs = readTimeoutMs
                    )
                }
            }

            val status = response.first
            val respBody = response.second

            if (status in 200..299) {
                uploadedTotal += chunk.size
                batchesUploaded++
                CallTrackingNativeStore.recordUploadedCallKeys(context, chunk)
                pending = pending.drop(chunk.size).toMutableList()
                CallTrackingNativeStore.writePendingCalls(context, pending)
                continue
            }

            if (
                status == 403 &&
                (
                    respBody.contains("CONSENT_REQUIRED") ||
                    respBody.contains("MODULE_NOT_ENABLED") ||
                    respBody.contains("CALL_DEVICE_INACTIVE")
                )
            ) {
                cancelAllSyncWork(context)
                CallTrackingNativeStore.clearTrackingAndPendingQueue(context)
                return CallSyncOutcome(
                    success = false,
                    uploadedCount = uploadedTotal,
                    pendingCount = 0,
                    skippedUnidentifiedSim = skippedUnknown,
                    skippedOtherSim = skippedOther,
                    lastSyncAtMs = config.lastSyncAtMs,
                    error = "Tracking stopped by server policy or consent withdrawal.",
                    stoppedByServer = true
                )
            }

            // Transient / offline failure: keep remaining calls safely in local offline queue
            // and arm automatic upload as soon as internet connectivity returns!
            scheduleOfflineFlushWhenConnected(context)
            val friendlyErr = if (status <= 0) {
                "Offline — ${pending.size} call(s) saved on phone and will upload when online."
            } else {
                "Sync delayed (HTTP $status) — ${pending.size} call(s) queued locally."
            }
            CallTrackingNativeStore.updateReadAndSyncState(context, lastSyncError = friendlyErr)
            return CallSyncOutcome(
                success = false,
                uploadedCount = uploadedTotal,
                pendingCount = pending.size,
                skippedUnidentifiedSim = skippedUnknown,
                skippedOtherSim = skippedOther,
                lastSyncAtMs = config.lastSyncAtMs,
                error = friendlyErr
            )
        }

        val nowMs = System.currentTimeMillis()
        CallTrackingNativeStore.updateReadAndSyncState(context, lastSyncAtMs = nowMs, clearError = true)
        if (pending.isNotEmpty()) {
            scheduleOfflineFlushWhenConnected(context)
        }
        // Automatically trigger dialer recording sync right after new office SIM calls upload
        if (uploadedTotal > 0 && CallRecordingNativeStore.isRecordingActive(context)) {
            CallRecordingEngine.scheduleRecordingSync(context, delaySeconds = 6L)
        }
        return CallSyncOutcome(
            success = pending.isEmpty(),
            uploadedCount = uploadedTotal,
            pendingCount = pending.size,
            skippedUnidentifiedSim = skippedUnknown,
            skippedOtherSim = skippedOther,
            lastSyncAtMs = nowMs,
            error = null
        )
    }

    internal fun refreshExcludedNumbersBestEffort(
        context: Context,
        config: CallTrackingLocalConfig,
        connectTimeoutMs: Int = 5_000,
        readTimeoutMs: Int = 5_000
    ) {
        if (config.apiBaseUrl.isBlank() || config.accessToken.isBlank()) return
        var conn: HttpURLConnection? = null
        try {
            conn = (URL("${config.apiBaseUrl}/call-tracking/excluded-numbers/sync-list").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = connectTimeoutMs.coerceAtMost(6_000)
                readTimeout = readTimeoutMs.coerceAtMost(6_000)
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-Client-Platform", "mobile")
                setRequestProperty("Authorization", "Bearer ${config.accessToken}")
            }
            if (conn.responseCode in 200..299) {
                val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                val arr = JSONObject(body).optJSONObject("data")?.optJSONArray("excludedLast10")
                if (arr != null) {
                    val items = mutableListOf<String>()
                    for (i in 0 until arr.length()) {
                        val s = arr.optString(i, "")
                        if (s.isNotBlank()) items.add(s)
                    }
                    CallTrackingNativeStore.saveExcludedLast10(context, items)
                }
            }
        } catch (_: Exception) {
            // Keep previously cached excluded numbers when offline
        } finally {
            conn?.disconnect()
        }
    }

    internal fun tryRefreshToken(
        context: Context,
        config: CallTrackingLocalConfig,
        connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 25_000
    ): String? {
        return try {
            val req = JSONObject().put("refreshToken", config.refreshToken).toString()
            val (code, body) = postJson(
                urlStr = "${config.apiBaseUrl}/auth/refresh",
                jsonBody = req,
                bearerToken = null,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs
            )
            if (code !in 200..299) return null
            val parsed = JSONObject(body)
            val data = parsed.optJSONObject("data") ?: return null
            val newAccess = data.optString("accessToken", "").trim()
            val newRefresh = data.optString("refreshToken", "").trim()
            if (newAccess.isEmpty()) return null
            CallTrackingNativeStore.updateTokensIfMatchingUser(
                context = context,
                companyId = config.companyId,
                employeeId = config.employeeId,
                accessToken = newAccess,
                refreshToken = newRefresh.ifEmpty { null }
            )
            newAccess
        } catch (_: Exception) {
            null
        }
    }

    private fun postJson(
        urlStr: String,
        jsonBody: String,
        bearerToken: String?,
        connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 25_000
    ): Pair<Int, String> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-Client-Platform", "mobile")
                if (!bearerToken.isNullOrBlank()) {
                    setRequestProperty("Authorization", "Bearer $bearerToken")
                }
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(jsonBody)
                writer.flush()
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

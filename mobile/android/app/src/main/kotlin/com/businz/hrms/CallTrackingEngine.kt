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
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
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
    private const val WORK_NAME = "businz_call_tracking_periodic_sync"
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
        val request = PeriodicWorkRequestBuilder<CallTrackingSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request
        )
    }

    fun cancelPeriodicSync(context: Context) {
        try {
            WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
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

        val sinceMs = maxOf(
            config.consentAcceptedAtMs,
            if (config.lastReadAtMs > config.consentAcceptedAtMs) config.lastReadAtMs - 2000L else config.consentAcceptedAtMs
        )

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
                if (rawNumber.replace(Regex("\\D"), "").length < 3) continue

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
    fun syncNow(context: Context): CallSyncOutcome {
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

        // 1. Read any newly completed office-SIM calls & save into local offline queue first
        val (newCalls, skippedUnknown, skippedOther) = readNewOfficeSimCalls(context, config)
        var pending = if (newCalls.isNotEmpty()) {
            CallTrackingNativeStore.enqueueCallsDeduplicated(context, newCalls)
            CallTrackingNativeStore.readPendingCalls(context)
        } else {
            CallTrackingNativeStore.readPendingCalls(context)
        }

        if (pending.isEmpty()) {
            val nowMs = System.currentTimeMillis()
            CallTrackingNativeStore.updateReadAndSyncState(context, lastSyncAtMs = nowMs, clearError = true)
            return CallSyncOutcome(
                success = true,
                uploadedCount = 0,
                pendingCount = 0,
                skippedUnidentifiedSim = skippedUnknown,
                skippedOtherSim = skippedOther,
                lastSyncAtMs = nowMs,
                error = null
            )
        }

        // 2. Upload pending queue in safe chunks of MAX_BATCH_SIZE (100)
        var currentAccessToken = config.accessToken
        var uploadedTotal = 0

        while (pending.isNotEmpty()) {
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
                bearerToken = currentAccessToken
            )

            // If access token expired while in background, refresh once using stored refresh token
            if (response.first == 401 && config.refreshToken.isNotBlank()) {
                val refreshed = tryRefreshToken(context, config)
                if (refreshed != null) {
                    currentAccessToken = refreshed
                    response = postJson(
                        urlStr = "${config.apiBaseUrl}/call-tracking/calls/batch",
                        jsonBody = bodyObj.toString(),
                        bearerToken = currentAccessToken
                    )
                }
            }

            val status = response.first
            val respBody = response.second

            if (status in 200..299) {
                uploadedTotal += chunk.size
                pending = pending.drop(chunk.size).toMutableList()
                CallTrackingNativeStore.writePendingCalls(context, pending)
                continue
            }

            if (status == 403 && (respBody.contains("CONSENT_REQUIRED") || respBody.contains("MODULE_NOT_ENABLED"))) {
                cancelPeriodicSync(context)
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

            // Transient / offline failure: keep remaining calls safely in local offline queue!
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
        return CallSyncOutcome(
            success = true,
            uploadedCount = uploadedTotal,
            pendingCount = 0,
            skippedUnidentifiedSim = skippedUnknown,
            skippedOtherSim = skippedOther,
            lastSyncAtMs = nowMs,
            error = null
        )
    }

    private fun tryRefreshToken(context: Context, config: CallTrackingLocalConfig): String? {
        return try {
            val req = JSONObject().put("refreshToken", config.refreshToken).toString()
            val (code, body) = postJson("${config.apiBaseUrl}/auth/refresh", req, null)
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

    private fun postJson(urlStr: String, jsonBody: String, bearerToken: String?): Pair<Int, String> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 25_000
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

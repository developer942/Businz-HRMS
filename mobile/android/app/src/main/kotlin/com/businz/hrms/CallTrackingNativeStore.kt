package com.businz.hrms

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal data class CallTrackingLocalConfig(
    val trackingActive: Boolean,
    val companyId: String,
    val employeeId: String,
    val userEmail: String,
    val apiBaseUrl: String,
    val accessToken: String,
    val refreshToken: String,
    val deviceId: String,
    val deviceIdentifier: String,
    val selectedOfficeSim: String,
    val selectedSimSlot: Int,
    val selectedSimSubId: String,
    val selectedSimIccId: String,
    val selectedSimLabel: String,
    val consentAcceptedAtMs: Long,
    val lastReadAtMs: Long,
    val lastSyncAtMs: Long,
    val lastSyncError: String?
)

internal object CallTrackingNativeStore {
    private const val PREFS_NAME = "businz_call_tracking_native_store"
    private const val KEY_DEVICE_IDENTIFIER = "stable_device_identifier"
    private const val KEY_TRACKING_ACTIVE = "tracking_active"
    private const val KEY_COMPANY_ID = "company_id"
    private const val KEY_EMPLOYEE_ID = "employee_id"
    private const val KEY_USER_EMAIL = "user_email"
    private const val KEY_API_BASE_URL = "api_base_url"
    private const val KEY_ACCESS_TOKEN = "access_token"
    private const val KEY_REFRESH_TOKEN = "refresh_token"
    private const val KEY_DEVICE_ID = "device_id"
    private const val KEY_SELECTED_OFFICE_SIM = "selected_office_sim"
    private const val KEY_SELECTED_SIM_SLOT = "selected_sim_slot"
    private const val KEY_SELECTED_SIM_SUB_ID = "selected_sim_sub_id"
    private const val KEY_SELECTED_SIM_ICC_ID = "selected_sim_icc_id"
    private const val KEY_SELECTED_SIM_LABEL = "selected_sim_label"
    private const val KEY_CONSENT_ACCEPTED_AT_MS = "consent_accepted_at_ms"
    private const val KEY_LAST_READ_AT_MS = "last_read_at_ms"
    private const val KEY_LAST_SYNC_AT_MS = "last_sync_at_ms"
    private const val KEY_LAST_SYNC_ERROR = "last_sync_error"
    private const val KEY_PENDING_CALLS = "pending_calls_json"
    private const val KEY_UPLOADED_CALL_KEYS = "uploaded_call_keys_json"
    private const val KEY_EXCLUDED_LAST10 = "excluded_phone_last10_json"
    private const val KEY_LAST_PHONE_STATE = "last_phone_state"
    private const val KEY_STORE_SCHEMA_VERSION = "store_schema_version"
    // v2 (build 59+): clears any old pre-fix pending calls & stale cross-device
    // consent timestamps stored in earlier app versions upon update.
    private const val CURRENT_STORE_SCHEMA_VERSION = 2
    private const val MAX_PENDING_CALLS = 1000
    private const val MAX_UPLOADED_CALL_KEYS = 500

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /**
     * One-time upgrade migration on update to build 59+:
     * Immediately clears any old pending calls and stale pre-fix tracking state
     * stored inside the app by earlier versions, while preserving the stable
     * device identifier and leaving the user's HRMS login session untouched.
     */
    @Synchronized
    fun ensureMigratedToCurrentVersion(context: Context): Boolean {
        val p = prefs(context)
        val storedVersion = p.getInt(KEY_STORE_SCHEMA_VERSION, 0)
        if (storedVersion >= CURRENT_STORE_SCHEMA_VERSION) {
            return false
        }
        val stableId = p.getString(KEY_DEVICE_IDENTIFIER, null)
            ?.takeIf { it.isNotBlank() }
            ?: "android-${UUID.randomUUID()}"
        p.edit()
            .clear()
            .putString(KEY_DEVICE_IDENTIFIER, stableId)
            .putBoolean(KEY_TRACKING_ACTIVE, false)
            .putString(KEY_PENDING_CALLS, "[]")
            .putInt(KEY_STORE_SCHEMA_VERSION, CURRENT_STORE_SCHEMA_VERSION)
            .commit()
        CallTrackingEngine.cancelAllSyncWork(context)
        CallRecordingNativeStore.clearRecordingConfigAndPending(context)
        return true
    }

    /**
     * Atomically reads the previous telephony state and persists [newState].
     * Survives Android killing the process between call start (RINGING/OFFHOOK)
     * and call end (IDLE), and deduplicates Android's twin PHONE_STATE broadcasts.
     */
    @Synchronized
    fun swapLastPhoneState(context: Context, newState: String): String {
        val p = prefs(context)
        val prev = p.getString(KEY_LAST_PHONE_STATE, "") ?: ""
        if (prev != newState) {
            p.edit().putString(KEY_LAST_PHONE_STATE, newState).commit()
        }
        return prev
    }

    @Synchronized
    fun getOrCreateDeviceIdentifier(context: Context): String {
        ensureMigratedToCurrentVersion(context)
        val p = prefs(context)
        val existing = p.getString(KEY_DEVICE_IDENTIFIER, null)
        if (!existing.isNullOrBlank()) return existing
        val created = "android-${UUID.randomUUID()}"
        p.edit().putString(KEY_DEVICE_IDENTIFIER, created).commit()
        return created
    }

    @Synchronized
    fun readConfig(context: Context): CallTrackingLocalConfig {
        ensureMigratedToCurrentVersion(context)
        val p = prefs(context)
        return CallTrackingLocalConfig(
            trackingActive = p.getBoolean(KEY_TRACKING_ACTIVE, false),
            companyId = p.getString(KEY_COMPANY_ID, "") ?: "",
            employeeId = p.getString(KEY_EMPLOYEE_ID, "") ?: "",
            userEmail = p.getString(KEY_USER_EMAIL, "") ?: "",
            apiBaseUrl = p.getString(KEY_API_BASE_URL, "") ?: "",
            accessToken = p.getString(KEY_ACCESS_TOKEN, "") ?: "",
            refreshToken = p.getString(KEY_REFRESH_TOKEN, "") ?: "",
            deviceId = p.getString(KEY_DEVICE_ID, "") ?: "",
            deviceIdentifier = getOrCreateDeviceIdentifier(context),
            selectedOfficeSim = p.getString(KEY_SELECTED_OFFICE_SIM, "") ?: "",
            selectedSimSlot = p.getInt(KEY_SELECTED_SIM_SLOT, 0),
            selectedSimSubId = p.getString(KEY_SELECTED_SIM_SUB_ID, "") ?: "",
            selectedSimIccId = p.getString(KEY_SELECTED_SIM_ICC_ID, "") ?: "",
            selectedSimLabel = p.getString(KEY_SELECTED_SIM_LABEL, "") ?: "",
            consentAcceptedAtMs = p.getLong(KEY_CONSENT_ACCEPTED_AT_MS, 0L),
            lastReadAtMs = p.getLong(KEY_LAST_READ_AT_MS, 0L),
            lastSyncAtMs = p.getLong(KEY_LAST_SYNC_AT_MS, 0L),
            lastSyncError = p.getString(KEY_LAST_SYNC_ERROR, null)
        )
    }

    @Synchronized
    fun isTrackingActive(context: Context): Boolean {
        ensureMigratedToCurrentVersion(context)
        return prefs(context).getBoolean(KEY_TRACKING_ACTIVE, false)
    }

    @Synchronized
    fun saveConfig(
        context: Context,
        companyId: String,
        employeeId: String,
        userEmail: String,
        apiBaseUrl: String,
        accessToken: String,
        refreshToken: String,
        deviceId: String,
        selectedOfficeSim: String,
        selectedSimSlot: Int,
        selectedSimSubId: String,
        selectedSimIccId: String,
        selectedSimLabel: String,
        consentAcceptedAtMs: Long
    ) {
        ensureMigratedToCurrentVersion(context)
        val p = prefs(context)
        val wasActive = p.getBoolean(KEY_TRACKING_ACTIVE, false)
        val prevEmp = p.getString(KEY_EMPLOYEE_ID, "") ?: ""
        val prevComp = p.getString(KEY_COMPANY_ID, "") ?: ""
        val prevConsent = p.getLong(KEY_CONSENT_ACCEPTED_AT_MS, 0L)

        // Strict account, device & consent isolation: if starting fresh, switching employee/company,
        // or moving to a newer consent window, wipe any pending offline calls so no call from
        // another employee or before enrolment on this phone is ever uploaded.
        val identityOrConsentChanged =
            !wasActive ||
            (prevEmp.isNotEmpty() && prevEmp != employeeId) ||
            (prevComp.isNotEmpty() && prevComp != companyId) ||
            (prevConsent > 0L && consentAcceptedAtMs > prevConsent)

        val editor = p.edit()
            .putInt(KEY_STORE_SCHEMA_VERSION, CURRENT_STORE_SCHEMA_VERSION)
            .putBoolean(KEY_TRACKING_ACTIVE, true)
            .putString(KEY_COMPANY_ID, companyId)
            .putString(KEY_EMPLOYEE_ID, employeeId)
            .putString(KEY_USER_EMAIL, userEmail)
            .putString(KEY_API_BASE_URL, apiBaseUrl.trimEnd('/'))
            .putString(KEY_ACCESS_TOKEN, accessToken)
            .putString(KEY_REFRESH_TOKEN, refreshToken)
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_SELECTED_OFFICE_SIM, selectedOfficeSim)
            .putInt(KEY_SELECTED_SIM_SLOT, selectedSimSlot)
            .putString(KEY_SELECTED_SIM_SUB_ID, selectedSimSubId)
            .putString(KEY_SELECTED_SIM_ICC_ID, selectedSimIccId)
            .putString(KEY_SELECTED_SIM_LABEL, selectedSimLabel)
            .putLong(KEY_CONSENT_ACCEPTED_AT_MS, consentAcceptedAtMs)
            .putString(KEY_LAST_SYNC_ERROR, null)

        if (identityOrConsentChanged || p.getLong(KEY_LAST_READ_AT_MS, 0L) < consentAcceptedAtMs) {
            editor.putLong(KEY_LAST_READ_AT_MS, consentAcceptedAtMs)
        }
        if (identityOrConsentChanged) {
            editor.putString(KEY_PENDING_CALLS, "[]")
            editor.putString(KEY_UPLOADED_CALL_KEYS, "[]")
            editor.putString(KEY_EXCLUDED_LAST10, "[]")
            CallRecordingNativeStore.clearRecordingConfigAndPending(context)
        }
        editor.commit()
    }

    @Synchronized
    fun updateTokensIfMatchingUser(
        context: Context,
        companyId: String,
        employeeId: String,
        accessToken: String,
        refreshToken: String?
    ) {
        val p = prefs(context)
        val storedComp = p.getString(KEY_COMPANY_ID, "") ?: ""
        val storedEmp = p.getString(KEY_EMPLOYEE_ID, "") ?: ""
        if (storedComp != companyId || storedEmp != employeeId) return
        val ed = p.edit().putString(KEY_ACCESS_TOKEN, accessToken)
        if (!refreshToken.isNullOrBlank()) {
            ed.putString(KEY_REFRESH_TOKEN, refreshToken)
        }
        ed.commit()
    }

    @Synchronized
    fun readPendingCalls(context: Context): MutableList<JSONObject> {
        ensureMigratedToCurrentVersion(context)
        val raw = prefs(context).getString(KEY_PENDING_CALLS, "[]") ?: "[]"
        val out = mutableListOf<JSONObject>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i)
                if (obj != null) out.add(obj)
            }
        } catch (_: Exception) {
        }
        return out
    }

    @Synchronized
    fun writePendingCalls(context: Context, items: List<JSONObject>) {
        val arr = JSONArray()
        val trimmed = if (items.size > MAX_PENDING_CALLS) {
            items.subList(items.size - MAX_PENDING_CALLS, items.size)
        } else {
            items
        }
        for (obj in trimmed) arr.put(obj)
        prefs(context).edit().putString(KEY_PENDING_CALLS, arr.toString()).commit()
    }

    @Synchronized
    fun enqueueCallsDeduplicated(context: Context, newCalls: List<JSONObject>): Int {
        if (newCalls.isEmpty()) return readPendingCalls(context).size
        val existing = readPendingCalls(context)
        val keys = HashSet<String>(existing.size + newCalls.size)
        for (c in existing) {
            keys.add(callDedupKey(c))
        }
        for (c in newCalls) {
            val k = callDedupKey(c)
            if (keys.add(k)) {
                existing.add(c)
            }
        }
        writePendingCalls(context, existing)
        return existing.size
    }

    internal fun callDedupKey(obj: JSONObject): String =
        "${obj.optString("deviceCallId")}|${obj.optString("startedAt")}|${obj.optString("phoneNumber")}"

    @Synchronized
    fun readUploadedCallKeys(context: Context): Set<String> {
        ensureMigratedToCurrentVersion(context)
        val raw = prefs(context).getString(KEY_UPLOADED_CALL_KEYS, "[]") ?: "[]"
        val out = LinkedHashSet<String>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val key = arr.optString(i, "")
                if (key.isNotEmpty()) out.add(key)
            }
        } catch (_: Exception) {
        }
        return out
    }

    @Synchronized
    fun readExcludedLast10(context: Context): Set<String> {
        ensureMigratedToCurrentVersion(context)
        val raw = prefs(context).getString(KEY_EXCLUDED_LAST10, "[]") ?: "[]"
        val out = HashSet<String>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val digits = arr.optString(i, "").replace(Regex("\\D"), "")
                val last10 = if (digits.length >= 10) digits.takeLast(10) else digits
                if (last10.length >= 7) out.add(last10)
            }
        } catch (_: Exception) {
        }
        return out
    }

    @Synchronized
    fun saveExcludedLast10(context: Context, numbers: Collection<String>) {
        ensureMigratedToCurrentVersion(context)
        val arr = JSONArray()
        val seen = HashSet<String>()
        for (raw in numbers) {
            val digits = raw.replace(Regex("\\D"), "")
            val last10 = if (digits.length >= 10) digits.takeLast(10) else digits
            if (last10.length >= 7 && seen.add(last10)) {
                arr.put(last10)
            }
        }
        prefs(context).edit().putString(KEY_EXCLUDED_LAST10, arr.toString()).commit()
    }

    @Synchronized
    fun recordUploadedCallKeys(context: Context, uploaded: List<JSONObject>) {
        if (uploaded.isEmpty()) return
        val keys = LinkedHashSet(readUploadedCallKeys(context))
        for (c in uploaded) {
            keys.add(callDedupKey(c))
        }
        val list = keys.toList()
        val trimmed = if (list.size > MAX_UPLOADED_CALL_KEYS) {
            list.subList(list.size - MAX_UPLOADED_CALL_KEYS, list.size)
        } else {
            list
        }
        val arr = JSONArray()
        for (k in trimmed) arr.put(k)
        prefs(context).edit().putString(KEY_UPLOADED_CALL_KEYS, arr.toString()).commit()
    }

    @Synchronized
    fun updateReadAndSyncState(
        context: Context,
        lastReadAtMs: Long? = null,
        lastSyncAtMs: Long? = null,
        lastSyncError: String? = null,
        clearError: Boolean = false
    ) {
        val ed = prefs(context).edit()
        if (lastReadAtMs != null && lastReadAtMs > 0L) {
            ed.putLong(KEY_LAST_READ_AT_MS, lastReadAtMs)
        }
        if (lastSyncAtMs != null && lastSyncAtMs > 0L) {
            ed.putLong(KEY_LAST_SYNC_AT_MS, lastSyncAtMs)
        }
        if (clearError) {
            ed.remove(KEY_LAST_SYNC_ERROR)
        } else if (lastSyncError != null) {
            ed.putString(KEY_LAST_SYNC_ERROR, lastSyncError)
        }
        ed.commit()
    }

    /**
     * Stops tracking and completely wipes employee binding, tokens, consent timestamp,
     * and pending offline calls while preserving the stable device identifier.
     */
    @Synchronized
    fun clearTrackingAndPendingQueue(context: Context) {
        val p = prefs(context)
        val stableId = getOrCreateDeviceIdentifier(context)
        p.edit()
            .clear()
            .putString(KEY_DEVICE_IDENTIFIER, stableId)
            .putBoolean(KEY_TRACKING_ACTIVE, false)
            .putString(KEY_PENDING_CALLS, "[]")
            .putInt(KEY_STORE_SCHEMA_VERSION, CURRENT_STORE_SCHEMA_VERSION)
            .commit()
        CallRecordingNativeStore.clearRecordingConfigAndPending(context)
    }
}

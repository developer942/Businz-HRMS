package com.businz.hrms

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

internal data class CallRecordingLocalConfig(
    val enabled: Boolean,
    val consentAcceptedAtMs: Long,
    val folderTreeUri: String,
    val folderLabel: String,
    val wifiOnly: Boolean,
    val lastSyncAtMs: Long,
    val lastError: String?,
    val lastSyncSummary: String?,
    val wrongFolder: Boolean,
    val pendingCount: Int
)

internal object CallRecordingNativeStore {
    private const val PREFS_NAME = "businz_call_recording_native_store"
    private const val KEY_ENABLED = "rec_enabled"
    private const val KEY_CONSENT_ACCEPTED_AT_MS = "rec_consent_accepted_at_ms"
    private const val KEY_FOLDER_TREE_URI = "rec_folder_tree_uri"
    private const val KEY_FOLDER_LABEL = "rec_folder_label"
    private const val KEY_WIFI_ONLY = "rec_wifi_only"
    private const val KEY_LAST_SYNC_AT_MS = "rec_last_sync_at_ms"
    private const val KEY_LAST_ERROR = "rec_last_error"
    private const val KEY_LAST_SYNC_SUMMARY = "rec_last_sync_summary"
    private const val KEY_WRONG_FOLDER = "rec_wrong_folder"
    private const val KEY_UPLOADED_FILE_KEYS = "rec_uploaded_file_keys"
    private const val KEY_PENDING_RECORDINGS = "rec_pending_recordings"
    private const val MAX_UPLOADED_KEYS = 500
    private const val MAX_PENDING = 200

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun isRecordingActive(context: Context): Boolean {
        val p = prefs(context)
        return p.getBoolean(KEY_ENABLED, false) &&
            p.getLong(KEY_CONSENT_ACCEPTED_AT_MS, 0L) > 0L &&
            !p.getString(KEY_FOLDER_TREE_URI, "").isNullOrBlank()
    }

    @Synchronized
    fun readConfig(context: Context): CallRecordingLocalConfig {
        val p = prefs(context)
        return CallRecordingLocalConfig(
            enabled = p.getBoolean(KEY_ENABLED, false),
            consentAcceptedAtMs = p.getLong(KEY_CONSENT_ACCEPTED_AT_MS, 0L),
            folderTreeUri = p.getString(KEY_FOLDER_TREE_URI, "") ?: "",
            folderLabel = p.getString(KEY_FOLDER_LABEL, "") ?: "",
            wifiOnly = p.getBoolean(KEY_WIFI_ONLY, true),
            lastSyncAtMs = p.getLong(KEY_LAST_SYNC_AT_MS, 0L),
            lastError = p.getString(KEY_LAST_ERROR, null),
            lastSyncSummary = p.getString(KEY_LAST_SYNC_SUMMARY, null),
            wrongFolder = p.getBoolean(KEY_WRONG_FOLDER, false),
            pendingCount = readPendingRecordings(context).size
        )
    }

    @Synchronized
    fun saveConfig(
        context: Context,
        consentAcceptedAtMs: Long,
        folderTreeUri: String,
        folderLabel: String,
        wifiOnly: Boolean
    ) {
        val p = prefs(context)
        val prevConsent = p.getLong(KEY_CONSENT_ACCEPTED_AT_MS, 0L)
        val ed = p.edit()
            .putBoolean(KEY_ENABLED, true)
            .putLong(KEY_CONSENT_ACCEPTED_AT_MS, consentAcceptedAtMs)
            .putString(KEY_FOLDER_TREE_URI, folderTreeUri.trim())
            .putString(KEY_FOLDER_LABEL, folderLabel.trim())
            .putBoolean(KEY_WIFI_ONLY, wifiOnly)
            .putBoolean(KEY_WRONG_FOLDER, false)
            .remove(KEY_LAST_ERROR)
            .remove(KEY_LAST_SYNC_SUMMARY)
        if (prevConsent > 0L && consentAcceptedAtMs > prevConsent) {
            ed.putString(KEY_PENDING_RECORDINGS, "[]")
        }
        ed.commit()
    }

    @Synchronized
    fun updateSyncState(
        context: Context,
        lastSyncAtMs: Long? = null,
        lastError: String? = null,
        clearError: Boolean = false,
        lastSyncSummary: String? = null,
        wrongFolder: Boolean? = null,
        resolvedFolderLabel: String? = null
    ) {
        val ed = prefs(context).edit()
        if (lastSyncAtMs != null && lastSyncAtMs > 0L) {
            ed.putLong(KEY_LAST_SYNC_AT_MS, lastSyncAtMs)
        }
        if (clearError) {
            ed.remove(KEY_LAST_ERROR)
        } else if (lastError != null) {
            ed.putString(KEY_LAST_ERROR, lastError)
        }
        if (lastSyncSummary != null) {
            ed.putString(KEY_LAST_SYNC_SUMMARY, lastSyncSummary)
        }
        if (wrongFolder != null) {
            ed.putBoolean(KEY_WRONG_FOLDER, wrongFolder)
        }
        if (!resolvedFolderLabel.isNullOrBlank()) {
            ed.putString(KEY_FOLDER_LABEL, resolvedFolderLabel.trim())
        }
        ed.commit()
    }

    @Synchronized
    fun readUploadedFileKeys(context: Context): Set<String> {
        val raw = prefs(context).getString(KEY_UPLOADED_FILE_KEYS, "[]") ?: "[]"
        val out = LinkedHashSet<String>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val k = arr.optString(i, "")
                if (k.isNotEmpty()) out.add(k)
            }
        } catch (_: Exception) {
        }
        return out
    }

    @Synchronized
    fun recordUploadedKey(context: Context, fileKey: String, callLogId: String) {
        val keys = LinkedHashSet(readUploadedFileKeys(context))
        if (fileKey.isNotEmpty()) keys.add(fileKey)
        if (callLogId.isNotEmpty()) keys.add("call:$callLogId")
        val list = keys.toList()
        val trimmed = if (list.size > MAX_UPLOADED_KEYS) {
            list.subList(list.size - MAX_UPLOADED_KEYS, list.size)
        } else {
            list
        }
        val arr = JSONArray()
        for (k in trimmed) arr.put(k)
        prefs(context).edit().putString(KEY_UPLOADED_FILE_KEYS, arr.toString()).commit()
    }

    @Synchronized
    fun readPendingRecordings(context: Context): MutableList<JSONObject> {
        val raw = prefs(context).getString(KEY_PENDING_RECORDINGS, "[]") ?: "[]"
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
    fun writePendingRecordings(context: Context, items: List<JSONObject>) {
        val trimmed = if (items.size > MAX_PENDING) {
            items.subList(items.size - MAX_PENDING, items.size)
        } else {
            items
        }
        val arr = JSONArray()
        for (obj in trimmed) arr.put(obj)
        prefs(context).edit().putString(KEY_PENDING_RECORDINGS, arr.toString()).commit()
    }

    @Synchronized
    fun enqueuePendingDeduplicated(context: Context, item: JSONObject): Int {
        val existing = readPendingRecordings(context)
        val callId = item.optString("callLogId")
        val uri = item.optString("documentUri")
        val already = existing.any {
            it.optString("callLogId") == callId || it.optString("documentUri") == uri
        }
        if (!already) {
            existing.add(item)
            writePendingRecordings(context, existing)
        }
        return existing.size
    }

    /**
     * Stops recording sync & clears pending recording queue without EVER touching
     * or deleting any audio files on the phone.
     */
    @Synchronized
    fun clearRecordingConfigAndPending(context: Context) {
        prefs(context).edit().clear().commit()
    }
}

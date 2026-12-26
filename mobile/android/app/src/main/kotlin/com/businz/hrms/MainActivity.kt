package com.businz.hrms

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.AudioAttributes
import android.media.ExifInterface
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.it_nomads.fluttersecurestorage.FlutterSecureStoragePlugin
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream

class MainActivity : FlutterActivity() {
    companion object {
        private const val DOCUMENT_PICKER_CHANNEL = "com.businz.hrms/document_picker"
        private const val PERMISSIONS_CHANNEL = "com.businz.hrms/permissions"
        private const val SESSION_STORAGE_CHANNEL = "com.businz.hrms/session_storage"
        private const val CALL_TRACKING_CHANNEL = "com.businz.hrms/call_tracking"
        private const val TEST_CRASH_CHANNEL = "com.businz.hrms/test_crash"
        private const val SESSION_STORAGE_PREFS = "businz_hrms_session_fallback"
        private const val REQUEST_CODE_PICK_DOCUMENT = 9421
        private const val REQUEST_CODE_CAMERA_PERMISSION = 9422
        private const val REQUEST_CODE_NOTIFICATION_PERMISSION = 9423
        private const val REQUEST_CODE_CALL_TRACKING_PERMISSIONS = 9424
        private const val REQUEST_CODE_PICK_RECORDING_FOLDER = 9425
    }

    private var pendingPickerResult: MethodChannel.Result? = null
    private var pendingCameraPermissionResult: MethodChannel.Result? = null
    private var pendingNotificationPermissionResult: MethodChannel.Result? = null
    private var pendingCallTrackingPermissionResult: MethodChannel.Result? = null
    private var pendingRecordingFolderResult: MethodChannel.Result? = null
    private var recordingMediaPlayer: MediaPlayer? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Clear any old pending calls & stale pre-fix tracking state immediately on app update
        CallTrackingNativeStore.ensureMigratedToCurrentVersion(applicationContext)
        try {
            if (!flutterEngine.plugins.has(FlutterSecureStoragePlugin::class.java)) {
                flutterEngine.plugins.add(FlutterSecureStoragePlugin())
            }
        } catch (_: Exception) {
            // Fallback session storage channel below still guarantees persistence.
        }
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            SESSION_STORAGE_CHANNEL
        ).setMethodCallHandler { call, result ->
            val prefs = applicationContext.getSharedPreferences(
                SESSION_STORAGE_PREFS,
                Context.MODE_PRIVATE
            )
            when (call.method) {
                "read" -> {
                    val key = call.argument<String>("key")
                    if (key.isNullOrEmpty()) {
                        result.success(null)
                    } else {
                        result.success(prefs.getString(key, null))
                    }
                }
                "write" -> {
                    val key = call.argument<String>("key")
                    val value = call.argument<String>("value")
                    if (key.isNullOrEmpty() || value == null) {
                        result.success(null)
                    } else {
                        prefs.edit().putString(key, value).commit()
                        result.success(null)
                    }
                }
                "delete" -> {
                    val key = call.argument<String>("key")
                    if (!key.isNullOrEmpty()) {
                        prefs.edit().remove(key).commit()
                    }
                    result.success(null)
                }
                "deleteAll" -> {
                    prefs.edit().clear().commit()
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            PERMISSIONS_CHANNEL
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "checkCameraPermission" -> {
                    val granted = ContextCompat.checkSelfPermission(
                        this,
                        Manifest.permission.CAMERA
                    ) == PackageManager.PERMISSION_GRANTED
                    result.success(if (granted) "granted" else "denied")
                }
                "requestCameraPermission" -> {
                    val granted = ContextCompat.checkSelfPermission(
                        this,
                        Manifest.permission.CAMERA
                    ) == PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        result.success("granted")
                        return@setMethodCallHandler
                    }
                    if (pendingCameraPermissionResult != null) {
                        result.error("ALREADY_ACTIVE", "Camera permission prompt already active.", null)
                        return@setMethodCallHandler
                    }
                    pendingCameraPermissionResult = result
                    ActivityCompat.requestPermissions(
                        this,
                        arrayOf(Manifest.permission.CAMERA),
                        REQUEST_CODE_CAMERA_PERMISSION
                    )
                }
                "requestNotificationPermission" -> {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                        result.success("granted")
                        return@setMethodCallHandler
                    }
                    val granted = ContextCompat.checkSelfPermission(
                        this,
                        Manifest.permission.POST_NOTIFICATIONS
                    ) == PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        result.success("granted")
                        return@setMethodCallHandler
                    }
                    if (pendingNotificationPermissionResult != null) {
                        result.success("pending")
                        return@setMethodCallHandler
                    }
                    pendingNotificationPermissionResult = result
                    ActivityCompat.requestPermissions(
                        this,
                        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                        REQUEST_CODE_NOTIFICATION_PERMISSION
                    )
                }
                else -> result.notImplemented()
            }
        }
        if (BuildConfig.ENABLE_TEST_CRASH_SCREEN) {
            TestCrashReporter.install(applicationContext)
            MethodChannel(
                flutterEngine.dartExecutor.binaryMessenger,
                TEST_CRASH_CHANNEL
            ).setMethodCallHandler { call, result ->
                when (call.method) {
                    "reportFlutterCrash" -> {
                        val mainError = call.argument<String>("mainError") ?: "Flutter error"
                        val stackTrace = call.argument<String>("stackTrace") ?: ""
                        TestCrashReporter.reportFlutterCrash(applicationContext, mainError, stackTrace)
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
        }
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            CALL_TRACKING_CHANNEL
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "checkPermissions" -> {
                    result.success(CallTrackingEngine.hasCallPermissions(applicationContext))
                }
                "requestPermissions" -> {
                    if (CallTrackingEngine.hasCallPermissions(applicationContext)) {
                        result.success("granted")
                        return@setMethodCallHandler
                    }
                    if (pendingCallTrackingPermissionResult != null) {
                        result.error("ALREADY_ACTIVE", "Call permission prompt is already active.", null)
                        return@setMethodCallHandler
                    }
                    pendingCallTrackingPermissionResult = result
                    ActivityCompat.requestPermissions(
                        this,
                        arrayOf(
                            Manifest.permission.READ_CALL_LOG,
                            Manifest.permission.READ_PHONE_STATE
                        ),
                        REQUEST_CODE_CALL_TRACKING_PERMISSIONS
                    )
                }
                "getActiveSims" -> {
                    result.success(CallTrackingEngine.getActiveSims(applicationContext))
                }
                "getDeviceInfo" -> {
                    val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
                    val model = Build.MODEL?.trim().orEmpty()
                    val fullModel = if (manufacturer.isNotEmpty() && !model.startsWith(manufacturer, ignoreCase = true)) {
                        "$manufacturer $model"
                    } else {
                        model.ifEmpty { "Android Device" }
                    }
                    result.success(
                        mapOf(
                            "deviceIdentifier" to CallTrackingNativeStore.getOrCreateDeviceIdentifier(applicationContext),
                            "phoneModel" to fullModel,
                            "androidVersion" to "Android ${Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT}",
                            "manufacturer" to manufacturer
                        )
                    )
                }
                "configureAndStartSync" -> {
                    val companyId = (call.argument<String>("companyId") ?: "").trim()
                    val employeeId = (call.argument<String>("employeeId") ?: "").trim()
                    val userEmail = (call.argument<String>("userEmail") ?: "").trim()
                    val apiBaseUrl = (call.argument<String>("apiBaseUrl") ?: "").trim()
                    val accessToken = (call.argument<String>("accessToken") ?: "").trim()
                    val refreshToken = (call.argument<String>("refreshToken") ?: "").trim()
                    val deviceId = (call.argument<String>("deviceId") ?: "").trim()
                    val selectedOfficeSim = (call.argument<String>("selectedOfficeSim") ?: "").trim()
                    val selectedSimSlot = (call.argument<Number>("selectedSimSlot")?.toInt()) ?: 0
                    val selectedSimSubId = (call.argument<String>("selectedSimSubId") ?: "").trim()
                    val selectedSimIccId = (call.argument<String>("selectedSimIccId") ?: "").trim()
                    val selectedSimLabel = (call.argument<String>("selectedSimLabel") ?: "").trim()
                    val consentAcceptedAtMs = (call.argument<Number>("consentAcceptedAtMs")?.toLong()) ?: 0L

                    if (companyId.isEmpty() || employeeId.isEmpty() || apiBaseUrl.isEmpty() || selectedSimSlot !in 1..2 || consentAcceptedAtMs <= 0L) {
                        result.error("INVALID_ARGS", "Incomplete call tracking configuration.", null)
                        return@setMethodCallHandler
                    }
                    CallTrackingNativeStore.saveConfig(
                        context = applicationContext,
                        companyId = companyId,
                        employeeId = employeeId,
                        userEmail = userEmail,
                        apiBaseUrl = apiBaseUrl,
                        accessToken = accessToken,
                        refreshToken = refreshToken,
                        deviceId = deviceId,
                        selectedOfficeSim = selectedOfficeSim,
                        selectedSimSlot = selectedSimSlot,
                        selectedSimSubId = selectedSimSubId,
                        selectedSimIccId = selectedSimIccId,
                        selectedSimLabel = selectedSimLabel,
                        consentAcceptedAtMs = consentAcceptedAtMs
                    )
                    CallTrackingEngine.schedulePeriodicSync(applicationContext)
                    result.success(true)
                }
                "updateAuthTokens" -> {
                    val companyId = (call.argument<String>("companyId") ?: "").trim()
                    val employeeId = (call.argument<String>("employeeId") ?: "").trim()
                    val accessToken = (call.argument<String>("accessToken") ?: "").trim()
                    val refreshToken = call.argument<String>("refreshToken")
                    if (companyId.isNotEmpty() && employeeId.isNotEmpty() && accessToken.isNotEmpty()) {
                        CallTrackingNativeStore.updateTokensIfMatchingUser(
                            context = applicationContext,
                            companyId = companyId,
                            employeeId = employeeId,
                            accessToken = accessToken,
                            refreshToken = refreshToken
                        )
                    }
                    result.success(true)
                }
                "syncNow" -> {
                    Thread {
                        val outcome = CallTrackingEngine.syncNow(applicationContext)
                        runOnUiThread {
                            result.success(
                                mapOf(
                                    "success" to outcome.success,
                                    "uploadedCount" to outcome.uploadedCount,
                                    "pendingCount" to outcome.pendingCount,
                                    "skippedUnidentifiedSim" to outcome.skippedUnidentifiedSim,
                                    "skippedOtherSim" to outcome.skippedOtherSim,
                                    "lastSyncAtMs" to outcome.lastSyncAtMs,
                                    "error" to outcome.error,
                                    "stoppedByServer" to outcome.stoppedByServer
                                )
                            )
                        }
                    }.start()
                }
                "stopAndClearAll" -> {
                    val hadTracking = CallTrackingNativeStore.isTrackingActive(applicationContext)
                    val hadPending = CallTrackingNativeStore.readPendingCalls(applicationContext).isNotEmpty()
                    if (hadTracking || hadPending) {
                        CallTrackingEngine.cancelAllSyncWork(applicationContext)
                    }
                    CallTrackingNativeStore.clearTrackingAndPendingQueue(applicationContext)
                    result.success(true)
                }
                "getLocalStatus" -> {
                    val cfg = CallTrackingNativeStore.readConfig(applicationContext)
                    val pendingCount = CallTrackingNativeStore.readPendingCalls(applicationContext).size
                    result.success(
                        mapOf(
                            "trackingActive" to cfg.trackingActive,
                            "companyId" to cfg.companyId,
                            "employeeId" to cfg.employeeId,
                            "deviceId" to cfg.deviceId,
                            "deviceIdentifier" to cfg.deviceIdentifier,
                            "selectedOfficeSim" to cfg.selectedOfficeSim,
                            "selectedSimSlot" to cfg.selectedSimSlot,
                            "selectedSimLabel" to cfg.selectedSimLabel,
                            "consentAcceptedAtMs" to cfg.consentAcceptedAtMs,
                            "lastSyncAtMs" to cfg.lastSyncAtMs,
                            "lastSyncError" to cfg.lastSyncError,
                            "pendingCount" to pendingCount,
                            "hasPermissions" to CallTrackingEngine.hasCallPermissions(applicationContext)
                        )
                    )
                }
                "openBatterySettings" -> {
                    try {
                        val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                        startActivity(intent)
                        result.success(true)
                    } catch (_: Exception) {
                        try {
                            val fallback = Intent(
                                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:$packageName")
                            )
                            startActivity(fallback)
                            result.success(true)
                        } catch (e: Exception) {
                            result.error("SETTINGS_ERROR", e.localizedMessage ?: "Unable to open battery settings.", null)
                        }
                    }
                }
                "openAppSettings" -> {
                    try {
                        val intent = Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:$packageName")
                        )
                        startActivity(intent)
                        result.success(true)
                    } catch (e: Exception) {
                        result.error("SETTINGS_ERROR", e.localizedMessage ?: "Unable to open app settings.", null)
                    }
                }
                "pickRecordingFolder" -> {
                    if (pendingRecordingFolderResult != null) {
                        result.error("ALREADY_ACTIVE", "Folder picker is already open.", null)
                        return@setMethodCallHandler
                    }
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                        addFlags(
                            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        )
                    }
                    pendingRecordingFolderResult = result
                    try {
                        startActivityForResult(intent, REQUEST_CODE_PICK_RECORDING_FOLDER)
                    } catch (_: Exception) {
                        pendingRecordingFolderResult = null
                        // Device does not support SAF folder picker -> UI shows "Recording not available"
                        result.success(null)
                    }
                }
                "configureRecordingSync" -> {
                    val consentMs = (call.argument<Number>("consentAcceptedAtMs")?.toLong()) ?: 0L
                    val folderTreeUri = (call.argument<String>("folderTreeUri") ?: "").trim()
                    val folderLabel = (call.argument<String>("folderLabel") ?: "").trim()
                    val wifiOnly = call.argument<Boolean>("wifiOnly") ?: true
                    if (consentMs <= 0L || folderTreeUri.isEmpty()) {
                        result.error("INVALID_ARGS", "Incomplete recording sync configuration.", null)
                        return@setMethodCallHandler
                    }
                    CallRecordingNativeStore.saveConfig(
                        context = applicationContext,
                        consentAcceptedAtMs = consentMs,
                        folderTreeUri = folderTreeUri,
                        folderLabel = folderLabel,
                        wifiOnly = wifiOnly
                    )
                    CallRecordingEngine.scheduleRecordingSync(
                        context = applicationContext,
                        delaySeconds = 5L,
                        wifiOnly = wifiOnly
                    )
                    result.success(true)
                }
                "stopRecordingSync" -> {
                    CallRecordingEngine.cancelRecordingSyncWork(applicationContext)
                    CallRecordingNativeStore.clearRecordingConfigAndPending(applicationContext)
                    result.success(true)
                }
                "syncRecordingsNow" -> {
                    Thread {
                        val outcome = CallRecordingEngine.syncRecordingsNow(applicationContext)
                        runOnUiThread {
                            result.success(
                                mapOf(
                                    "success" to outcome.success,
                                    "foundCount" to outcome.foundCount,
                                    "uploadedCount" to outcome.uploadedCount,
                                    "skippedCount" to outcome.skippedCount,
                                    "pendingCount" to outcome.pendingCount,
                                    "skippedAmbiguous" to outcome.skippedAmbiguous,
                                    "wrongFolder" to outcome.wrongFolder,
                                    "waitingForWifi" to outcome.waitingForWifi,
                                    "stoppedByServer" to outcome.stoppedByServer,
                                    "summary" to outcome.summary,
                                    "error" to outcome.error
                                )
                            )
                        }
                    }.start()
                }
                "getRecordingStatus" -> {
                    val cfg = CallRecordingNativeStore.readConfig(applicationContext)
                    val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
                    val parser = CallRecordingParserRegistry.parserForManufacturer(manufacturer)
                    result.success(
                        mapOf(
                            "enabled" to cfg.enabled,
                            "consentAcceptedAtMs" to cfg.consentAcceptedAtMs,
                            "folderTreeUri" to cfg.folderTreeUri,
                            "folderLabel" to cfg.folderLabel,
                            "wifiOnly" to cfg.wifiOnly,
                            "lastSyncAtMs" to cfg.lastSyncAtMs,
                            "lastError" to cfg.lastError,
                            "lastSyncSummary" to cfg.lastSyncSummary,
                            "wrongFolder" to cfg.wrongFolder,
                            "pendingCount" to cfg.pendingCount,
                            "hasFolderPermission" to CallRecordingEngine.hasPersistedFolderPermission(
                                applicationContext,
                                cfg.folderTreeUri
                            ),
                            "isOnWifi" to CallRecordingEngine.isOnWifi(applicationContext),
                            "brandParserKey" to parser.brandKey
                        )
                    )
                }
                "playRecordingUrl" -> {
                    val url = (call.argument<String>("url") ?: "").trim()
                    if (url.isEmpty()) {
                        result.error("INVALID_ARGS", "Missing recording URL.", null)
                        return@setMethodCallHandler
                    }
                    stopAndReleaseMediaPlayer()
                    Thread {
                        try {
                            val mp = MediaPlayer().apply {
                                setAudioAttributes(
                                    AudioAttributes.Builder()
                                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                        .setUsage(AudioAttributes.USAGE_MEDIA)
                                        .build()
                                )
                                setDataSource(url)
                                setOnCompletionListener {
                                    stopAndReleaseMediaPlayer()
                                }
                                prepare()
                                start()
                            }
                            recordingMediaPlayer = mp
                            runOnUiThread { result.success(true) }
                        } catch (e: Exception) {
                            stopAndReleaseMediaPlayer()
                            runOnUiThread {
                                result.error(
                                    "PLAYBACK_ERROR",
                                    e.localizedMessage ?: "Unable to play call recording.",
                                    null
                                )
                            }
                        }
                    }.start()
                }
                "stopRecordingPlayback" -> {
                    stopAndReleaseMediaPlayer()
                    result.success(true)
                }
                "setExcludedNumbers" -> {
                    val nums = call.argument<List<String>>("numbers") ?: emptyList()
                    CallTrackingNativeStore.saveExcludedLast10(applicationContext, nums)
                    result.success(true)
                }
                else -> result.notImplemented()
            }
        }
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            DOCUMENT_PICKER_CHANNEL
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "pickDocument" -> {
                    if (pendingPickerResult != null) {
                        result.error("ALREADY_ACTIVE", "A file picker is already open.", null)
                        return@setMethodCallHandler
                    }
                    val mimeTypes = call.argument<List<String>>("mimeTypes") ?: listOf("*/*")
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        if (mimeTypes.size == 1) {
                            type = mimeTypes[0]
                        } else {
                            type = "*/*"
                            putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
                        }
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    pendingPickerResult = result
                    try {
                        startActivityForResult(intent, REQUEST_CODE_PICK_DOCUMENT)
                    } catch (e: Exception) {
                        pendingPickerResult = null
                        result.error("PICKER_ERROR", e.localizedMessage ?: "Unable to open file picker.", null)
                    }
                }
                "shareFile" -> {
                    val fileName = call.argument<String>("fileName") ?: "report.xls"
                    val mimeType = call.argument<String>("mimeType") ?: "application/octet-stream"
                    val bytes = call.argument<ByteArray>("bytes")
                    if (bytes == null) {
                        result.error("INVALID_ARGS", "Missing file bytes to share.", null)
                        return@setMethodCallHandler
                    }
                    try {
                        val outFile = writeExportCacheFile(fileName, bytes)
                        val uri = FileProvider.getUriForFile(
                            this,
                            "${packageName}.businz.fileprovider",
                            outFile
                        )
                        val shareIntent = Intent(Intent.ACTION_SEND).apply {
                            type = mimeType
                            putExtra(Intent.EXTRA_STREAM, uri)
                            putExtra(Intent.EXTRA_SUBJECT, outFile.name)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(Intent.createChooser(shareIntent, "Share ${outFile.name}"))
                        result.success(outFile.absolutePath)
                    } catch (e: Exception) {
                        result.error("SHARE_ERROR", e.localizedMessage ?: "Failed to export file.", null)
                    }
                }
                "saveToDownloads" -> {
                    val fileName = call.argument<String>("fileName") ?: "attachment"
                    val mimeType = call.argument<String>("mimeType") ?: "application/octet-stream"
                    val bytes = call.argument<ByteArray>("bytes")
                    if (bytes == null) {
                        result.error("INVALID_ARGS", "Missing file bytes to save.", null)
                        return@setMethodCallHandler
                    }
                    Thread {
                        try {
                            val savedLocation = saveBytesToDownloads(fileName, mimeType, bytes)
                            runOnUiThread { result.success(savedLocation) }
                        } catch (e: Exception) {
                            runOnUiThread {
                                result.error("SAVE_ERROR", e.localizedMessage ?: "Failed to save file to Downloads.", null)
                            }
                        }
                    }.start()
                }
                "openFile" -> {
                    val fileName = call.argument<String>("fileName") ?: "attachment"
                    val mimeType = call.argument<String>("mimeType") ?: "application/octet-stream"
                    val bytes = call.argument<ByteArray>("bytes")
                    if (bytes == null) {
                        result.error("INVALID_ARGS", "Missing file bytes to open.", null)
                        return@setMethodCallHandler
                    }
                    try {
                        val outFile = writeExportCacheFile(fileName, bytes)
                        val uri = FileProvider.getUriForFile(
                            this,
                            "${packageName}.businz.fileprovider",
                            outFile
                        )
                        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, mimeType)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        try {
                            startActivity(viewIntent)
                        } catch (_: ActivityNotFoundException) {
                            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                type = mimeType
                                putExtra(Intent.EXTRA_STREAM, uri)
                                putExtra(Intent.EXTRA_SUBJECT, outFile.name)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            startActivity(Intent.createChooser(shareIntent, "Open ${outFile.name}"))
                        }
                        result.success(outFile.absolutePath)
                    } catch (e: Exception) {
                        result.error("OPEN_ERROR", e.localizedMessage ?: "Failed to open file.", null)
                    }
                }
                "dialPhone" -> {
                    val rawPhone = (call.argument<String>("phone") ?: "").trim()
                    val cleaned = rawPhone.replace(Regex("[^+0-9]"), "")
                    if (cleaned.isEmpty()) {
                        result.error("INVALID_ARGS", "Missing phone number.", null)
                        return@setMethodCallHandler
                    }
                    try {
                        val dialIntent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:$cleaned"))
                        startActivity(dialIntent)
                        result.success(true)
                    } catch (e: Exception) {
                        result.error("DIAL_ERROR", e.localizedMessage ?: "Unable to open phone dialer.", null)
                    }
                }
                "compressImage" -> {
                    val bytes = call.argument<ByteArray>("bytes")
                    val maxDim = (call.argument<Int>("maxDimension") ?: 420).coerceIn(160, 800)
                    val initialQuality = (call.argument<Int>("quality") ?: 62).coerceIn(30, 85)
                    val targetMaxBytes = (call.argument<Int>("targetMaxBytes") ?: 55 * 1024).coerceAtLeast(15 * 1024)
                    if (bytes == null || bytes.isEmpty()) {
                        result.success(bytes)
                        return@setMethodCallHandler
                    }
                    Thread {
                        try {
                            val compressed = compressJpegBytes(bytes, maxDim, initialQuality, targetMaxBytes)
                            runOnUiThread { result.success(compressed) }
                        } catch (_: Exception) {
                            runOnUiThread { result.success(bytes) }
                        }
                    }.start()
                }
                else -> result.notImplemented()
            }
        }
    }

    private fun compressJpegBytes(
        input: ByteArray,
        maxDimension: Int,
        initialQuality: Int,
        targetMaxBytes: Int
    ): ByteArray {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(input, 0, input.size, bounds)
        var sampleSize = 1
        val longestRaw = maxOf(bounds.outWidth, bounds.outHeight)
        while (longestRaw / (sampleSize * 2) >= maxDimension) {
            sampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        var bitmap = BitmapFactory.decodeByteArray(input, 0, input.size, decodeOpts) ?: return input

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                val exif = ExifInterface(ByteArrayInputStream(input))
                val orientation = exif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_NORMAL
                )
                val rotationDegrees = when (orientation) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                    else -> 0f
                }
                if (rotationDegrees != 0f) {
                    val m = Matrix().apply { postRotate(rotationDegrees) }
                    val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, m, true)
                    if (rotated !== bitmap) {
                        bitmap.recycle()
                        bitmap = rotated
                    }
                }
            }
        } catch (_: Exception) {
            // Keep decoded orientation if EXIF metadata is absent
        }

        val w = bitmap.width
        val h = bitmap.height
        val longest = maxOf(w, h)
        if (longest > maxDimension) {
            val scale = maxDimension.toFloat() / longest.toFloat()
            val nw = (w * scale).toInt().coerceAtLeast(1)
            val nh = (h * scale).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(bitmap, nw, nh, true)
            if (scaled !== bitmap) {
                bitmap.recycle()
                bitmap = scaled
            }
        }

        var quality = initialQuality
        var outBytes = input
        while (quality >= 38) {
            val baos = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, baos)
            outBytes = baos.toByteArray()
            if (outBytes.size <= targetMaxBytes) break
            quality -= 10
        }
        bitmap.recycle()
        return if (outBytes.size < input.size || input.size > targetMaxBytes) outBytes else input
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        if (requestCode == REQUEST_CODE_CAMERA_PERMISSION) {
            val result = pendingCameraPermissionResult
            pendingCameraPermissionResult = null
            if (result != null) {
                val granted = grantResults.isNotEmpty() &&
                    grantResults[0] == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    result.success("granted")
                } else {
                    val canAskAgain = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.CAMERA
                    )
                    result.success(if (canAskAgain) "denied" else "permanentlyDenied")
                }
            }
            return
        }
        if (requestCode == REQUEST_CODE_NOTIFICATION_PERMISSION) {
            val result = pendingNotificationPermissionResult
            pendingNotificationPermissionResult = null
            if (result != null) {
                val granted = grantResults.isNotEmpty() &&
                    grantResults[0] == PackageManager.PERMISSION_GRANTED
                result.success(if (granted) "granted" else "denied")
            }
            return
        }
        if (requestCode == REQUEST_CODE_CALL_TRACKING_PERMISSIONS) {
            val result = pendingCallTrackingPermissionResult
            pendingCallTrackingPermissionResult = null
            if (result != null) {
                val allGranted = CallTrackingEngine.hasCallPermissions(applicationContext)
                if (allGranted) {
                    result.success("granted")
                } else {
                    val canAskCallLog = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.READ_CALL_LOG
                    )
                    val canAskPhoneState = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.READ_PHONE_STATE
                    )
                    result.success(if (canAskCallLog || canAskPhoneState) "denied" else "permanentlyDenied")
                }
            }
            return
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQUEST_CODE_PICK_DOCUMENT) {
            val result = pendingPickerResult
            pendingPickerResult = null
            if (result == null) return
            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                result.success(null)
                return
            }
            val uri: Uri = data.data!!
            Thread {
                try {
                    val displayName = resolveDisplayName(uri)
                    val safeName = displayName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                    val cacheFile = File(cacheDir, "wa_pick_${System.currentTimeMillis()}_$safeName")
                    contentResolver.openInputStream(uri)?.use { input ->
                        FileOutputStream(cacheFile).use { output ->
                            input.copyTo(output)
                        }
                    } ?: throw IllegalStateException("Could not open selected file.")

                    val payload = mapOf(
                        "path" to cacheFile.absolutePath,
                        "name" to displayName,
                        "size" to cacheFile.length()
                    )
                    runOnUiThread { result.success(payload) }
                } catch (e: Exception) {
                    runOnUiThread {
                        result.error("READ_ERROR", e.localizedMessage ?: "Failed to read selected file.", null)
                    }
                }
            }.start()
            return
        }
        if (requestCode == REQUEST_CODE_PICK_RECORDING_FOLDER) {
            val result = pendingRecordingFolderResult
            pendingRecordingFolderResult = null
            if (result == null) return
            val treeUri = data?.data
            if (resultCode != Activity.RESULT_OK || treeUri == null) {
                result.success(null)
                return
            }
            try {
                // Persist read-only SAF tree permission (NEVER write/delete permission)
                contentResolver.takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
                val label = CallRecordingEngine.resolveEffectiveFolderLabel(applicationContext, treeUri)
                result.success(
                    mapOf(
                        "treeUri" to treeUri.toString(),
                        "folderLabel" to label
                    )
                )
            } catch (e: Exception) {
                result.error(
                    "FOLDER_PERMISSION_ERROR",
                    e.localizedMessage ?: "Could not access selected recording folder.",
                    null
                )
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    private fun stopAndReleaseMediaPlayer() {
        try {
            recordingMediaPlayer?.let { mp ->
                if (mp.isPlaying) mp.stop()
                mp.reset()
                mp.release()
            }
        } catch (_: Exception) {
        } finally {
            recordingMediaPlayer = null
        }
    }

    override fun onDestroy() {
        stopAndReleaseMediaPlayer()
        super.onDestroy()
    }

    private fun sanitizeFileName(raw: String): String {
        val cleaned = raw.trim().replace(Regex("[^a-zA-Z0-9._-]"), "_")
        return if (cleaned.isBlank() || cleaned == "." || cleaned == "..") "attachment" else cleaned
    }

    private fun writeExportCacheFile(fileName: String, bytes: ByteArray): File {
        val safeName = sanitizeFileName(fileName)
        val exportDir = File(cacheDir, "exports").apply { mkdirs() }
        val outFile = File(exportDir, safeName)
        FileOutputStream(outFile).use { it.write(bytes) }
        return outFile
    }

    private fun saveBytesToDownloads(fileName: String, mimeType: String, bytes: ByteArray): String {
        val safeName = sanitizeFileName(fileName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val resolver = contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Could not create Downloads entry.")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    out.write(bytes)
                    out.flush()
                } ?: throw IllegalStateException("Could not open Downloads output stream.")
                val doneValues = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }
                resolver.update(uri, doneValues, null, null)
                return "Downloads/$safeName"
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
        }

        @Suppress("DEPRECATION")
        val targetDir = try {
            val pubDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            if (pubDir != null && (pubDir.exists() || pubDir.mkdirs()) && pubDir.canWrite()) {
                pubDir
            } else {
                getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: File(cacheDir, "exports").apply { mkdirs() }
            }
        } catch (_: SecurityException) {
            getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: File(cacheDir, "exports").apply { mkdirs() }
        }
        val outFile = File(targetDir, safeName)
        FileOutputStream(outFile).use { it.write(bytes) }
        return outFile.absolutePath
    }

    private fun resolveDisplayName(uri: Uri): String {
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) {
                        val name = cursor.getString(idx)
                        if (!name.isNullOrBlank()) return name
                    }
                }
            }
        } catch (_: Exception) {
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "selected_file"
    }
}

package com.businz.hrms

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Process
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * TEST-APK-ONLY crash capture helper.
 * Active strictly when BuildConfig.ENABLE_TEST_CRASH_SCREEN == true.
 * Never enabled in final staff release APKs.
 */
object TestCrashReporter {
    const val CRASH_FILE_NAME = "businz_last_test_crash.txt"
    const val EXTRA_CRASH_FILE_PATH = "extra_crash_file_path"
    const val EXTRA_MAIN_ERROR = "extra_main_error"
    const val EXTRA_FULL_REPORT = "extra_full_report"

    @Volatile
    private var installed = false

    @Volatile
    private var handlingCrash = false

    fun install(context: Context) {
        if (!BuildConfig.ENABLE_TEST_CRASH_SCREEN) return
        if (installed) return
        if (isCrashReporterProcess(context)) return

        val appCtx = context.applicationContext ?: context
        val previousHandler = Thread.getDefaultUncaughtExceptionHandler()
        installed = true

        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            if (handlingCrash) {
                previousHandler?.uncaughtException(thread, throwable)
                return@setDefaultUncaughtExceptionHandler
            }
            handlingCrash = true
            try {
                val mainError = extractMainError(throwable)
                val fullReport = buildSanitizedReport(
                    context = appCtx,
                    source = "Android Native (${thread.name})",
                    mainError = mainError,
                    rawTrace = stackTraceOf(throwable)
                )
                val savedFile = persistCrashFile(appCtx, fullReport)
                launchCrashScreen(appCtx, mainError, fullReport, savedFile?.absolutePath)
                try {
                    Thread.sleep(250)
                } catch (_: InterruptedException) {
                }
            } catch (_: Throwable) {
                // Never crash while reporting a crash
            } finally {
                Process.killProcess(Process.myPid())
                kotlin.system.exitProcess(10)
            }
        }
    }

    fun reportFlutterCrash(context: Context, mainError: String, rawTrace: String) {
        if (!BuildConfig.ENABLE_TEST_CRASH_SCREEN) return
        if (handlingCrash) return
        handlingCrash = true
        val appCtx = context.applicationContext ?: context
        try {
            val cleanMain = sanitizeSensitiveText(mainError).ifBlank { "Flutter runtime error" }
            val fullReport = buildSanitizedReport(
                context = appCtx,
                source = "Flutter / Dart",
                mainError = cleanMain,
                rawTrace = rawTrace
            )
            val savedFile = persistCrashFile(appCtx, fullReport)
            launchCrashScreen(appCtx, cleanMain, fullReport, savedFile?.absolutePath)
        } catch (_: Throwable) {
        } finally {
            handlingCrash = false
        }
    }

    private fun isCrashReporterProcess(context: Context): Boolean {
        return try {
            val processName = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                android.app.Application.getProcessName()
            } else {
                val pid = Process.myPid()
                val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                am?.runningAppProcesses?.firstOrNull { it.pid == pid }?.processName
            }
            processName?.endsWith(":crash_reporter") == true
        } catch (_: Throwable) {
            false
        }
    }

    private fun extractMainError(t: Throwable): String {
        var root: Throwable = t
        var depth = 0
        while (root.cause != null && root.cause !== root && depth < 12) {
            root = root.cause!!
            depth++
        }
        val topLine = "${t.javaClass.name}: ${t.message ?: "(no message)"}"
        val rootLine = if (root !== t) {
            "\nRoot cause: ${root.javaClass.name}: ${root.message ?: "(no message)"}"
        } else {
            ""
        }
        return sanitizeSensitiveText(topLine + rootLine)
    }

    private fun stackTraceOf(t: Throwable): String {
        val sw = StringWriter()
        val pw = PrintWriter(sw)
        t.printStackTrace(pw)
        pw.flush()
        return sw.toString()
    }

    private fun formatIstNow(): String {
        val sdf = SimpleDateFormat("dd-MM-yyyy hh:mm:ss a 'IST'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("Asia/Kolkata")
        return sdf.format(Date())
    }

    fun sanitizeSensitiveText(input: String?): String {
        if (input.isNullOrEmpty()) return ""
        var text = input
        // 1. Redact JWTs (header.payload.signature)
        text = text.replace(
            Regex("""eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"""),
            "[REDACTED_TOKEN]"
        )
        // 2. Redact Bearer / Authorization headers
        text = text.replace(
            Regex("""(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._\-+/=]{8,}"""),
            "$1 [REDACTED]"
        )
        // 3. Redact password/token/secret/cookie key-value pairs
        text = text.replace(
            Regex("""(?i)\b(password|passwd|pwd|access_?token|refresh_?token|auth_?token|token|secret|api_?key|authorization|cookie)\s*([:=])\s*["']?[^"'\s,;}\]]+["']?"""),
            "$1$2[REDACTED]"
        )
        // 4. Redact phone numbers (+91/international or 10-digit mobile or tel: URIs) without breaking stack trace line numbers or dates
        text = text.replace(Regex("""(?i)\btel:\+?[0-9\-\s().]{6,}"""), "tel:[REDACTED_PHONE]")
        text = text.replace(
            Regex("""(?i)\b(phone|phone_?number|mobile|contact_?number)\s*([:=])\s*["']?[+\d\s\-().]{7,}["']?"""),
            "$1$2[REDACTED_PHONE]"
        )
        text = text.replace(
            Regex("""(?<!\d)\+\d{1,3}[\s\-]?\d{4,5}[\s\-]?\d{4,6}(?!\d)"""),
            "[REDACTED_PHONE]"
        )
        text = text.replace(
            Regex("""(?<![\dA-Za-z:])[6-9]\d{9}(?![\dA-Za-z])"""),
            "[REDACTED_PHONE]"
        )
        return text
    }

    private fun buildSanitizedReport(
        context: Context,
        source: String,
        mainError: String,
        rawTrace: String
    ): String {
        val versionLine = try {
            val pi = context.packageManager.getPackageInfo(context.packageName, 0)
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
            "${pi.versionName ?: "unknown"} (build $code)"
        } catch (_: Throwable) {
            "unknown"
        }
        val deviceLine = "${Build.MANUFACTURER} ${Build.MODEL} | Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"
        val safeMain = sanitizeSensitiveText(mainError)
        val safeTrace = sanitizeSensitiveText(rawTrace)
        return buildString {
            appendLine("BUSINZ HRMS TEST — CRASH REPORT")
            appendLine("Time: ${formatIstNow()}")
            appendLine("App: ${context.packageName} $versionLine")
            appendLine("Device: $deviceLine")
            appendLine("Source: $source")
            appendLine("----------------------------------------")
            appendLine("MAIN ERROR:")
            appendLine(safeMain)
            appendLine("----------------------------------------")
            appendLine("STACK TRACE:")
            appendLine(safeTrace)
        }
    }

    private fun persistCrashFile(context: Context, report: String): File? {
        return try {
            val file = File(context.filesDir, CRASH_FILE_NAME)
            file.writeText(report, Charsets.UTF_8)
            file
        } catch (_: Throwable) {
            null
        }
    }

    private fun launchCrashScreen(
        context: Context,
        mainError: String,
        fullReport: String,
        filePath: String?
    ) {
        val intent = Intent(context, CrashReportActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TASK or
                    Intent.FLAG_ACTIVITY_NO_ANIMATION
            )
            putExtra(EXTRA_MAIN_ERROR, mainError.take(1500))
            putExtra(EXTRA_FULL_REPORT, fullReport.take(24_000))
            if (!filePath.isNullOrBlank()) {
                putExtra(EXTRA_CRASH_FILE_PATH, filePath)
            }
        }
        context.startActivity(intent)
    }
}

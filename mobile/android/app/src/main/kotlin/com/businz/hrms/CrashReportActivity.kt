package com.businz.hrms

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.io.File

/**
 * TEST-APK-ONLY full-screen crash report screen running in its own separate
 * Android process (`android:process=":crash_reporter"`), using only core Android
 * framework widgets so it always opens even when the main process crashes early.
 * Disabled in final staff APKs (`android:enabled="false"`).
 */
class CrashReportActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (!BuildConfig.ENABLE_TEST_CRASH_SCREEN) {
            finish()
            return
        }

        val filePath = intent?.getStringExtra(TestCrashReporter.EXTRA_CRASH_FILE_PATH)
        val fileContent = if (!filePath.isNullOrBlank()) {
            try {
                val f = File(filePath)
                if (f.exists()) f.readText(Charsets.UTF_8) else null
            } catch (_: Throwable) {
                null
            }
        } else {
            null
        }

        val fullReport = (
            fileContent
                ?: intent?.getStringExtra(TestCrashReporter.EXTRA_FULL_REPORT)
                ?: "No crash report details available."
            ).let { TestCrashReporter.sanitizeSensitiveText(it) }

        val mainError = (
            intent?.getStringExtra(TestCrashReporter.EXTRA_MAIN_ERROR)
                ?: fullReport.lineSequence().firstOrNull { it.isNotBlank() }
                ?: "Unexpected app crash"
            ).let { TestCrashReporter.sanitizeSensitiveText(it) }

        fun dp(v: Int): Int = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            v.toFloat(),
            resources.displayMetrics
        ).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F8FAFC"))
            setPadding(dp(16), dp(36), dp(16), dp(20))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        // Header banner
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#B45309"))
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        header.addView(TextView(this).apply {
            text = "BUSINZ HRMS TEST — Crash Report"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            setTypeface(null, Typeface.BOLD)
        })
        header.addView(TextView(this).apply {
            text = "Tap Copy Error and share this error text with the developer. No passwords, tokens, or phone numbers are included."
            setTextColor(Color.parseColor("#FEF3C7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(0, dp(4), 0, 0)
        })
        root.addView(header, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ))

        // Main error highlight box
        val mainBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#FEF2F2"))
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        mainBox.addView(TextView(this).apply {
            text = "MAIN ERROR"
            setTextColor(Color.parseColor("#991B1B"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTypeface(null, Typeface.BOLD)
        })
        mainBox.addView(TextView(this).apply {
            text = mainError
            setTextColor(Color.parseColor("#7F1D1D"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            setTextIsSelectable(true)
            setPadding(0, dp(4), 0, 0)
        })
        root.addView(mainBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(12) })

        // Action buttons row
        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val copyBtn = Button(this).apply {
            text = "Copy error"
            isAllCaps = false
            setBackgroundColor(Color.parseColor("#0E7490"))
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            setOnClickListener {
                try {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newPlainText("BUSINZ HRMS Crash Report", fullReport))
                    Toast.makeText(this@CrashReportActivity, "Error copied to clipboard", Toast.LENGTH_SHORT).show()
                } catch (_: Throwable) {
                    Toast.makeText(this@CrashReportActivity, "Unable to access clipboard", Toast.LENGTH_SHORT).show()
                }
            }
        }
        val closeBtn = Button(this).apply {
            text = "Close"
            isAllCaps = false
            setBackgroundColor(Color.parseColor("#E2E8F0"))
            setTextColor(Color.parseColor("#0F172A"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            setOnClickListener {
                finishAffinity()
            }
        }
        btnRow.addView(copyBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = dp(10)
        })
        btnRow.addView(closeBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(btnRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(12); bottomMargin = dp(10) })

        // Full scrollable stack trace
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.WHITE)
            setPadding(dp(10), dp(10), dp(10), dp(10))
        }
        scroll.addView(TextView(this).apply {
            text = fullReport
            setTextColor(Color.parseColor("#1E293B"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
        })
        root.addView(scroll, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        ))

        setContentView(root)
    }
}

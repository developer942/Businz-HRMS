package com.businz.hrms

import android.app.Application
import android.content.Context

/**
 * TEST-APK-ONLY Application class.
 * Referenced in AndroidManifest.xml strictly when `-PenableTestCrashScreen=true`.
 * Installs the uncaught exception handler in attachBaseContext() — BEFORE any
 * ContentProvider (including AndroidX WorkManagerInitializer) executes.
 */
class BusinzTestApplication : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        if (BuildConfig.ENABLE_TEST_CRASH_SCREEN) {
            TestCrashReporter.install(this)
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (BuildConfig.ENABLE_TEST_CRASH_SCREEN) {
            TestCrashReporter.install(this)
        }
    }
}

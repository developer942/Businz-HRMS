package com.businz.hrms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.telephony.TelephonyManager
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Pure transition policy deciding whether a PHONE_STATE broadcast represents a
 * completed call (answered, missed, or rejected) that should trigger post-call sync.
 */
internal object CallTrackingPostCallPolicy {
    fun shouldTriggerPostCallSync(
        previousState: String,
        newState: String,
        trackingActive: Boolean,
        hasPermissions: Boolean
    ): Boolean {
        if (!trackingActive || !hasPermissions) return false
        if (newState != TelephonyManager.EXTRA_STATE_IDLE) return false
        return previousState == TelephonyManager.EXTRA_STATE_RINGING ||
            previousState == TelephonyManager.EXTRA_STATE_OFFHOOK
    }
}

/**
 * Automatically syncs Office SIM calls a few seconds after every phone call ends
 * (answered, missed, or rejected), even when the BUSINZ HRMS app is closed.
 *
 * Uses ONLY the existing READ_PHONE_STATE permission (no new permissions, no Accessibility,
 * no call recording). Immediately does nothing when tracking is stopped, the employee is
 * logged out, or the Call Tracking module has been turned OFF.
 *
 * Reliability strategy:
 * 1. Schedules a guaranteed WorkManager post-call job (8s delay) immediately so slow dialers
 *    or OS process kills never lose a call.
 * 2. Runs a bounded fast-path via goAsync() (3.5s wait for CallLog commit + 2.5s HTTP timeout,
 *    with a strict 7s main-looper watchdog guaranteeing zero ANR risk) so calls appear on the
 *    dashboard within ~4-5 seconds even on aggressive OEMs (Samsung/Vivo/Xiaomi).
 * 3. Offline calls are saved locally and uploaded automatically when internet returns via
 *    WorkManager's NetworkType.CONNECTED flush worker, backed up by the 15-minute periodic sync.
 */
class CallTrackingPhoneStateReceiver : BroadcastReceiver() {
    companion object {
        private const val FAST_PATH_DIAL_COMMIT_WAIT_MS = 3_500L
        private const val FAST_PATH_WATCHDOG_MS = 7_000L
        private const val WORKMANAGER_FALLBACK_DELAY_SECONDS = 8L
        private val fastSyncExecutor = Executors.newSingleThreadExecutor()
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return

        // Ensure one-time upgrade queue cleanup has run before touching any call state
        CallTrackingNativeStore.ensureMigratedToCurrentVersion(context)

        val trackingActive = CallTrackingNativeStore.isTrackingActive(context)
        val hasPermissions = CallTrackingEngine.hasCallPermissions(context)
        if (!trackingActive || !hasPermissions) {
            return
        }

        val newState = intent.getStringExtra(TelephonyManager.EXTRA_STATE)?.trim().orEmpty()
        if (newState.isEmpty()) return

        val previousState = CallTrackingNativeStore.swapLastPhoneState(context, newState)
        if (
            CallTrackingPostCallPolicy.shouldTriggerPostCallSync(
                previousState = previousState,
                newState = newState,
                trackingActive = trackingActive,
                hasPermissions = hasPermissions
            )
        ) {
            val appContext = context.applicationContext
            // 1. Always arm WorkManager fallback first (survives process death & slow dialer writes)
            CallTrackingEngine.schedulePostCallSync(
                appContext,
                delaySeconds = WORKMANAGER_FALLBACK_DELAY_SECONDS
            )

            // 2. Bounded goAsync() fast-path for ~4s post-call upload even when app is closed
            val pendingResult = goAsync() ?: return
            val finished = AtomicBoolean(false)
            val mainHandler = Handler(Looper.getMainLooper())
            val finishOnce = Runnable {
                if (finished.compareAndSet(false, true)) {
                    try {
                        pendingResult.finish()
                    } catch (_: Throwable) {
                    }
                }
            }
            mainHandler.postDelayed(finishOnce, FAST_PATH_WATCHDOG_MS)

            fastSyncExecutor.execute {
                try {
                    Thread.sleep(FAST_PATH_DIAL_COMMIT_WAIT_MS)
                    if (
                        CallTrackingNativeStore.isTrackingActive(appContext) &&
                        CallTrackingEngine.hasCallPermissions(appContext)
                    ) {
                        CallTrackingEngine.syncNow(
                            context = appContext,
                            updateLastSyncIfEmpty = false,
                            connectTimeoutMs = 2_500,
                            readTimeoutMs = 2_500,
                            maxBatches = 1
                        )
                    }
                } catch (_: Throwable) {
                } finally {
                    mainHandler.removeCallbacks(finishOnce)
                    finishOnce.run()
                }
            }
        }
    }
}

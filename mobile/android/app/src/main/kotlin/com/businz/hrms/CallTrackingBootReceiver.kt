package com.businz.hrms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Ensures periodic 15-minute Call Tracking sync resumes cleanly after a phone
 * restart or APK update ONLY when the employee has active consent enabled.
 */
class CallTrackingBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (
            action == Intent.ACTION_BOOT_COMPLETED ||
            action == Intent.ACTION_MY_PACKAGE_REPLACED ||
            action == "android.intent.action.QUICKBOOT_POWERON"
        ) {
            CallTrackingNativeStore.ensureMigratedToCurrentVersion(context)
            if (CallTrackingNativeStore.isTrackingActive(context)) {
                CallTrackingEngine.schedulePeriodicSync(context)
                if (CallTrackingNativeStore.readPendingCalls(context).isNotEmpty()) {
                    CallTrackingEngine.scheduleOfflineFlushWhenConnected(context)
                }
                if (CallRecordingNativeStore.isRecordingActive(context)) {
                    CallRecordingEngine.scheduleRecordingSync(context, delaySeconds = 15L)
                }
            }
        }
    }
}

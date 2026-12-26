package com.businz.hrms

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

class CallTrackingSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters
) : Worker(appContext, workerParams) {

    override fun doWork(): Result {
        CallTrackingNativeStore.ensureMigratedToCurrentVersion(applicationContext)
        if (!CallTrackingNativeStore.isTrackingActive(applicationContext)) {
            CallTrackingEngine.cancelAllSyncWork(applicationContext)
            return Result.success()
        }
        val trigger = inputData.getString(CallTrackingEngine.INPUT_TRIGGER) ?: CallTrackingEngine.TRIGGER_PERIODIC
        val isPostCall = trigger == CallTrackingEngine.TRIGGER_POST_CALL
        val outcome = CallTrackingEngine.syncNow(
            context = applicationContext,
            updateLastSyncIfEmpty = !isPostCall
        )
        if (outcome.success || outcome.stoppedByServer) {
            return Result.success()
        }
        if (outcome.pendingCount > 0) {
            CallTrackingEngine.scheduleOfflineFlushWhenConnected(applicationContext)
            // Post-call worker hands offline retry cleanly to the network-constrained flush worker
            if (isPostCall) {
                return Result.success()
            }
        }
        return Result.retry()
    }
}

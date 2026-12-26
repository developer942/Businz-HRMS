package com.businz.hrms

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

class CallRecordingSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters
) : Worker(appContext, workerParams) {

    override fun doWork(): Result {
        CallTrackingNativeStore.ensureMigratedToCurrentVersion(applicationContext)
        if (!CallTrackingNativeStore.isTrackingActive(applicationContext) ||
            !CallRecordingNativeStore.isRecordingActive(applicationContext)
        ) {
            CallRecordingEngine.cancelRecordingSyncWork(applicationContext)
            return Result.success()
        }

        val outcome = CallRecordingEngine.syncRecordingsNow(applicationContext)
        if (outcome.success || outcome.stoppedByServer) {
            return Result.success()
        }
        return Result.retry()
    }
}

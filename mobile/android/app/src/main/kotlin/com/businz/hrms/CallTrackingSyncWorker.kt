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
            CallTrackingEngine.cancelPeriodicSync(applicationContext)
            return Result.success()
        }
        val outcome = CallTrackingEngine.syncNow(applicationContext)
        return if (outcome.success || outcome.stoppedByServer) {
            Result.success()
        } else {
            Result.retry()
        }
    }
}

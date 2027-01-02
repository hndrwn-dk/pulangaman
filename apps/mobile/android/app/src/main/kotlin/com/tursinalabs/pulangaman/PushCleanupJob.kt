package com.tursinalabs.pulangaman

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.messaging.FirebaseMessaging

/** Removes the push token after a sign-out, as soon as there is internet. */
class PushCleanupJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        // Someone signed in again: the token is in use.
        if (FirebaseAuth.getInstance().currentUser != null) return false
        FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener { task ->
            jobFinished(params, !task.isSuccessful)
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    companion object {
        private const val JOB_ID = 7301

        fun schedule(context: Context) {
            val job = JobInfo.Builder(JOB_ID, ComponentName(context, PushCleanupJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build()
            scheduler(context).schedule(job)
        }

        fun cancel(context: Context) = scheduler(context).cancel(JOB_ID)

        private fun scheduler(context: Context) =
            context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
    }
}

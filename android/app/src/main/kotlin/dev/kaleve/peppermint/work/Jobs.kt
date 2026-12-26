package dev.kaleve.peppermint.work

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.util.Log
import dev.kaleve.device.TokenVault
import dev.kaleve.device.Unauthorized
import dev.kaleve.peppermint.data.Account
import dev.kaleve.peppermint.data.Api
import dev.kaleve.peppermint.data.Settings
import java.io.File
import java.io.IOException
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

/** Runs one [Sync] for the periodic job and for the one-off. */
class SyncJob : JobService() {
    private val main = Handler(Looper.getMainLooper())
    private val running = HashMap<Int, Future<*>>()

    override fun onStartJob(params: JobParameters): Boolean {
        val ctx = applicationContext
        lateinit var run: Future<*>
        run = pool.submit {
            val again = try {
                sync(ctx)
            } catch (_: CancellationException) {
                return@submit // stopped: onStopJob has answered for it
            } catch (_: InterruptedException) {
                return@submit
            } catch (e: Exception) { // an answer that is not what it should be: the next period tries again
                Log.w("peppermint", "sync failed", e)
                false
            }
            // posted, so a stop that arrived meanwhile wins
            main.post { if (running.remove(params.jobId, run)) jobFinished(params, again) }
        }
        running[params.jobId] = run
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running.remove(params.jobId)?.cancel(true)
        return true
    }

    /** True when it should run again soon: offline, or a publisher or the server failing. */
    private fun sync(ctx: Context): Boolean {
        val token = TokenVault(ctx).load() ?: return false
        val settings = Settings(ctx)
        return try {
            Sync(ctx, Api(settings.server, token), settings).run()
            false
        } catch (_: Unauthorized) {
            main.post { Account.disconnect(ctx); SyncState.unauthorized = true; SyncState.changed() }
            false
        } catch (_: IOException) {
            true
        }
    }

    private companion object { val pool = Executors.newCachedThreadPool() }
}

object Scheduler {
    private const val PERIODIC = 1
    private const val NOW = 2

    private fun jobs(ctx: Context) = ctx.getSystemService(JobScheduler::class.java)

    private fun job(ctx: Context, id: Int): JobInfo.Builder = JobInfo.Builder(id, ComponentName(ctx, SyncJob::class.java))
        .setRequiredNetworkType(if (Settings(ctx).wifiOnly) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY)
        .setRequiresBatteryNotLow(true)
        .setPersisted(true)

    /** Every 2 hours. Call again whenever the Wi-Fi switch changes. */
    fun configure(ctx: Context) {
        val old = jobs(ctx).getPendingJob(PERIODIC)
        // scheduling again would restart the period and stop a sync that is running
        if (old?.requiredNetwork?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == Settings(ctx).wifiOnly) return
        jobs(ctx).schedule(job(ctx, PERIODIC).setPeriodic(TimeUnit.HOURS.toMillis(2)).build())
    }

    /** One run now, under the switches. [replace] restarts a queued run, which the changed Wi-Fi switch needs. */
    fun kick(ctx: Context, replace: Boolean = false) {
        if (!replace && jobs(ctx).getPendingJob(NOW) != null) return
        jobs(ctx).schedule(job(ctx, NOW).build())
    }

    fun cancel(ctx: Context) = jobs(ctx).cancelAll()
}

/**
 * After an update: the versions up to 0.1 scheduled their syncs through WorkManager, whose jobs and database would
 * stay behind. The new jobs are scheduled by the Application, which starts before this receiver.
 */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        context.getSystemService(JobScheduler::class.java).forNamespace("androidx.work.systemjobscheduler").cancelAll()
        File(context.noBackupFilesDir, "androidx.work.workdb").let { db ->
            for (suffix in listOf("", "-wal", "-shm", "-journal")) File(db.path + suffix).delete()
        }
    }
}

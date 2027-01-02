package com.tursinalabs.pulangaman

import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The notifications that tell the child the app is watching over them. Google
 * Play requires them to stay visible the whole time a monitoring app runs.
 */
object MonitoringNotice {
    private const val TAG = "MonitoringNotice"
    const val LOCATION_CHANNEL = "location_tracking"
    const val SCREEN_TIME_CHANNEL = "screen_time_protection"

    /** Sent when the child swipes the notice away; the service posts it again. */
    const val ACTION_SHOW = "com.tursinalabs.pulangaman.SHOW_NOTICE"

    fun ensureChannel(context: Context, channelId: String) {
        val english = AppLocalePrefs.isEnglish(context)
        val name = when (channelId) {
            LOCATION_CHANNEL -> if (english) "Location tracking" else "Pelacakan lokasi"
            else -> if (english) "Screen time protection" else "Perlindungan waktu layar"
        }
        NotificationManagerCompat.from(context).createNotificationChannel(
            NotificationChannelCompat.Builder(
                channelId,
                NotificationManagerCompat.IMPORTANCE_LOW,
            ).setName(name).build(),
        )
    }

    /** False when notifications are off for the app or for this channel. */
    fun isVisible(context: Context, channelId: String = LOCATION_CHANNEL): Boolean {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return false
        val channel = manager.getNotificationChannelCompat(channelId) ?: return true
        return channel.importance != NotificationManagerCompat.IMPORTANCE_NONE
    }

    fun builder(
        service: Service,
        channelId: String,
        title: String,
        text: String,
    ): NotificationCompat.Builder {
        ensureChannel(service, channelId)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val open = PendingIntent.getActivity(
            service,
            0,
            Intent(service, MainActivity::class.java),
            flags,
        )
        val showAgain = PendingIntent.getService(
            service,
            0,
            Intent(service, service.javaClass).setAction(ACTION_SHOW),
            flags,
        )
        return NotificationCompat.Builder(service, channelId)
            .setSmallIcon(R.drawable.ic_stat_pulangaman)
            .setColor(ContextCompat.getColor(service, R.color.ic_launcher_background))
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(open)
            // Android 14 and later let people swipe away ongoing notifications.
            .setDeleteIntent(showAgain)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
    }

    /**
     * Brings the services, and with them the notices, back after a restart or
     * an app update, and when a zone is crossed while the app is closed.
     */
    fun resumeServices(context: Context) {
        if (LocationTrackingService.canResume(context)) {
            start(context, LocationTrackingService::class.java)
        }
        if (AppBlockAccessibilityService.isBlocking(context)) {
            start(context, ScreenTimeForegroundService::class.java)
        }
    }

    private fun start(context: Context, service: Class<out Service>) {
        try {
            ContextCompat.startForegroundService(context, Intent(context, service))
        } catch (error: IllegalStateException) {
            Log.w(TAG, "${service.simpleName} not allowed to start", error)
        } catch (error: SecurityException) {
            Log.w(TAG, "${service.simpleName} not allowed to start", error)
        }
    }
}

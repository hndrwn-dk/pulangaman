package com.tursinalabs.pulangaman

import android.app.Service
import android.content.Intent
import android.os.IBinder
import android.util.Log

class ScreenTimeForegroundService : Service() {
    // Also runs when the notice was swiped away, which posts it again.
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return try {
            showNotice()
            START_STICKY
        } catch (error: IllegalStateException) {
            // Android may refuse this when it restarts the service by itself.
            Log.w("ScreenTimeService", "not allowed to run", error)
            stopSelf()
            START_NOT_STICKY
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun showNotice() {
        val english = AppLocalePrefs.isEnglish(this)
        val notification = MonitoringNotice.builder(
            this,
            MonitoringNotice.SCREEN_TIME_CHANNEL,
            if (english) "PulangAman is on" else "PulangAman aktif",
            if (english) {
                "Screen time rules and emergency access are protected"
            } else {
                "Aturan waktu layar dan akses darurat terlindungi"
            },
        ).build()
        startForeground(NOTIFICATION_ID, notification)
    }

    private companion object {
        const val NOTIFICATION_ID = 3108
    }
}

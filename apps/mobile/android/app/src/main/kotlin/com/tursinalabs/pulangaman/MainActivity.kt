package com.tursinalabs.pulangaman

import android.app.AlarmManager
import android.app.AppOpsManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Build
import android.os.Process
import android.provider.Settings
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class MainActivity : FlutterActivity() {
    private val screenTimeChannel = "com.tursinalabs.pulangaman/screen_time"
    private val locationChannel = "com.tursinalabs.pulangaman/location_tracking"
    private val remindersChannel = "com.tursinalabs.pulangaman/reminders"

    private var pendingPreviewResult: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "com.tursinalabs.pulangaman/push")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "schedule" -> {
                        PushCleanupJob.schedule(applicationContext)
                        result.success(null)
                    }
                    "cancel" -> {
                        PushCleanupJob.cancel(applicationContext)
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, screenTimeChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "hasUsageAccess" -> result.success(hasUsageAccess())
                    "isAccessibilityEnabled" -> result.success(AppBlockAccessibilityService.isEnabled(this))
                    "openUsageAccessSettings" -> {
                        startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                        result.success(null)
                    }
                    "openAccessibilitySettings" -> {
                        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        result.success(null)
                    }
                    // Android 13+ locks accessibility for sideloaded apps until the
                    // user taps "Allow restricted settings" on this page.
                    "openAppInfoSettings" -> {
                        startActivity(
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                data = Uri.parse("package:$packageName")
                            },
                        )
                        result.success(null)
                    }
                    "getTodayUsage" -> result.success(getUsageStats("today"))
                    "getUsageStats" -> {
                        val period = call.argument<String>("period") ?: "today"
                        result.success(getUsageStats(period))
                    }
                    "getHourlyUsage" -> {
                        val days = call.argument<Int>("days") ?: 7
                        result.success(getHourlyUsage(days.coerceIn(1, 14)))
                    }
                    "applyPolicy" -> {
                        savePolicy(call.arguments as? Map<*, *> ?: emptyMap<String, Any>())
                        result.success(null)
                    }
                    "startEnforcement" -> {
                        ContextCompat.startForegroundService(
                            this,
                            Intent(this, ScreenTimeForegroundService::class.java),
                        )
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, locationChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "startLocationTracking" -> {
                        val token = call.argument<String>("token") ?: ""
                        val apiBaseUrl = call.argument<String>("apiBaseUrl") ?: ""
                        val panic = call.argument<Boolean>("panic") ?: false
                        if (token.isBlank() || apiBaseUrl.isBlank()) {
                            result.error("invalid_args", "token and apiBaseUrl required", null)
                            return@setMethodCallHandler
                        }
                        LocationTrackingService.saveConfig(this, token, apiBaseUrl, panic)
                        if (!LocationTrackingService.mayRun(this)) {
                            stopService(Intent(this, LocationTrackingService::class.java))
                            result.success(false)
                            return@setMethodCallHandler
                        }
                        ContextCompat.startForegroundService(
                            this,
                            Intent(this, LocationTrackingService::class.java),
                        )
                        result.success(true)
                    }
                    "updateLocationTracking" -> {
                        val token = call.argument<String>("token")
                        val apiBaseUrl = call.argument<String>("apiBaseUrl")
                        val panic = call.argument<Boolean>("panic") ?: false
                        val prefs = getSharedPreferences(
                            LocationTrackingService.PREFS_NAME,
                            MODE_PRIVATE,
                        )
                        val resolvedToken =
                            token ?: prefs.getString(LocationTrackingService.KEY_TOKEN, "") ?: ""
                        val resolvedBase = apiBaseUrl
                            ?: prefs.getString(LocationTrackingService.KEY_API_BASE, "")
                            ?: ""
                        LocationTrackingService.saveConfig(
                            this,
                            resolvedToken,
                            resolvedBase,
                            panic,
                        )
                        if (!LocationTrackingService.mayRun(this)) {
                            stopService(Intent(this, LocationTrackingService::class.java))
                            result.success(false)
                            return@setMethodCallHandler
                        }
                        val intent = Intent(this, LocationTrackingService::class.java).apply {
                            action = LocationTrackingService.ACTION_UPDATE_CONFIG
                        }
                        ContextCompat.startForegroundService(this, intent)
                        result.success(true)
                    }
                    "stopLocationTracking" -> {
                        LocationTrackingService.clearConfig(this)
                        stopService(Intent(this, LocationTrackingService::class.java))
                        result.success(true)
                    }
                    "isNoticeVisible" -> result.success(MonitoringNotice.isVisible(this))
                    "openNoticeSettings" -> {
                        openNoticeSettings()
                        result.success(null)
                    }
                    "isLocationTrackingRunning" -> {
                        result.success(isServiceRunning(LocationTrackingService::class.java))
                    }
                    "syncZoneGeofences" -> {
                        val list = call.arguments as? List<*> ?: emptyList<Any>()
                        val zones = buildList {
                            for (item in list) {
                                val map = item as? Map<*, *> ?: continue
                                val id = map["id"]?.toString()?.trim().orEmpty()
                                val lat = (map["lat"] as? Number)?.toDouble()
                                val lng = (map["lng"] as? Number)?.toDouble()
                                val radius = (map["radiusM"] as? Number)?.toFloat()
                                    ?: (map["radius_m"] as? Number)?.toFloat()
                                if (id.isEmpty() || lat == null || lng == null || radius == null) {
                                    continue
                                }
                                add(
                                    ZoneGeofenceManager.ZoneSpec(
                                        id = id,
                                        lat = lat,
                                        lng = lng,
                                        radiusM = radius,
                                    ),
                                )
                            }
                        }
                        ZoneGeofenceManager.saveAndRegister(this, zones)
                        result.success(zones.size)
                    }
                    "clearZoneGeofences" -> {
                        ZoneGeofenceManager.clear(this)
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, remindersChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "syncReminders" -> {
                        val list = call.arguments as? List<*> ?: emptyList<Any>()
                        val json = JSONArray()
                        for (item in list) {
                            val map = item as? Map<*, *> ?: continue
                            val obj = JSONObject()
                            obj.put("id", map["id"]?.toString() ?: "")
                            obj.put("title", map["title"]?.toString() ?: "")
                            obj.put("body", map["body"]?.toString() ?: "")
                            obj.put("hour", (map["hour"] as? Number)?.toInt() ?: 0)
                            obj.put("minute", (map["minute"] as? Number)?.toInt() ?: 0)
                            obj.put("style", map["style"]?.toString() ?: "fullscreen")
                            obj.put("enabled", map["enabled"] != false)
                            val days = JSONArray()
                            val dayList = map["daysOfWeek"] as? List<*> ?: emptyList<Any>()
                            for (d in dayList) {
                                days.put((d as? Number)?.toInt() ?: continue)
                            }
                            if (days.length() == 0) {
                                for (d in 1..7) days.put(d)
                            }
                            obj.put("daysOfWeek", days)
                            json.put(obj)
                        }
                        ReminderScheduler.saveAndSchedule(this, json.toString())
                        result.success(true)
                    }
                    "canScheduleExactAlarms" -> result.success(canScheduleExactAlarms())
                    "openExactAlarmSettings" -> {
                        openExactAlarmSettings()
                        result.success(null)
                    }
                    "openFullScreenIntentSettings" -> {
                        openFullScreenIntentSettings()
                        result.success(null)
                    }
                    "setVisualRefresh" -> {
                        val enabled = call.argument<Boolean>("enabled") == true
                        VisualRefreshPrefs.setEnabled(this, enabled)
                        result.success(true)
                    }
                    "setAppLocale" -> {
                        val code = call.argument<String>("languageCode") ?: "id"
                        AppLocalePrefs.setLanguageCode(this, code)
                        result.success(true)
                    }
                    "previewNow" -> {
                        val title = call.argument<String>("title") ?: "Pengingat"
                        val body = call.argument<String>("body") ?: ""
                        val style = call.argument<String>("style") ?: "fullscreen"
                        val visualRefresh = call.argument<Boolean>("visualRefresh")
                            ?: VisualRefreshPrefs.isEnabled(this)
                        val mood = call.argument<String>("mood")
                        val accent = call.argument<String>("accent")
                        val pointsBadge = call.argument<String>("pointsBadge")
                        val primaryCta = call.argument<String>("primaryCta")
                        val secondaryCta = call.argument<String>("secondaryCta")
                        val intent = Intent(this, ReminderFullScreenActivity::class.java).apply {
                            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                            putExtra(ReminderReceiver.EXTRA_TITLE, title)
                            putExtra(ReminderReceiver.EXTRA_BODY, body)
                            putExtra(ReminderReceiver.EXTRA_STYLE, style)
                            putExtra(
                                ReminderFullScreenActivity.EXTRA_VISUAL_REFRESH,
                                visualRefresh,
                            )
                            if (mood != null) {
                                putExtra(ReminderFullScreenActivity.EXTRA_MOOD, mood)
                            }
                            if (accent != null) {
                                putExtra(ReminderFullScreenActivity.EXTRA_ACCENT, accent)
                            }
                            if (!pointsBadge.isNullOrBlank()) {
                                putExtra(
                                    ReminderFullScreenActivity.EXTRA_POINTS_BADGE,
                                    pointsBadge,
                                )
                            }
                            if (!primaryCta.isNullOrBlank()) {
                                putExtra(
                                    ReminderFullScreenActivity.EXTRA_PRIMARY_CTA,
                                    primaryCta,
                                )
                            }
                            if (!secondaryCta.isNullOrBlank()) {
                                putExtra(
                                    ReminderFullScreenActivity.EXTRA_SECONDARY_CTA,
                                    secondaryCta,
                                )
                            }
                        }
                        // Streak celebrations await CTA; bedtime/EMP previews return immediately.
                        val awaitAction =
                            !pointsBadge.isNullOrBlank() && !primaryCta.isNullOrBlank()
                        if (awaitAction) {
                            pendingPreviewResult?.success(
                                ReminderFullScreenActivity.ACTION_RESULT_DISMISS,
                            )
                            pendingPreviewResult = result
                            ReminderFullScreenActivity.onPreviewAction = { action ->
                                pendingPreviewResult?.success(action)
                                pendingPreviewResult = null
                                ReminderFullScreenActivity.onPreviewAction = null
                            }
                            startActivity(intent)
                        } else {
                            ReminderFullScreenActivity.onPreviewAction = null
                            startActivity(intent)
                            result.success(ReminderFullScreenActivity.ACTION_RESULT_DISMISS)
                        }
                    }
                    "dismissFullScreen" -> {
                        sendBroadcast(
                            Intent(ReminderFullScreenActivity.ACTION_DISMISS).setPackage(packageName),
                        )
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun openNoticeSettings() {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                .setData(Uri.parse("package:$packageName"))
        }
        startActivity(intent)
    }

    private fun canScheduleExactAlarms(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val alarmManager = getSystemService(ALARM_SERVICE) as AlarmManager
        return alarmManager.canScheduleExactAlarms()
    }

    private fun openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                startActivity(
                    Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                        data = Uri.parse("package:$packageName")
                    },
                )
            } catch (_: Exception) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:$packageName")
                })
            }
        }
    }

    private fun openFullScreenIntentSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                startActivity(
                    Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                        data = Uri.parse("package:$packageName")
                    },
                )
                return
            } catch (_: Exception) {
            }
        }
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:$packageName")
        })
    }

    private fun isServiceRunning(serviceClass: Class<*>): Boolean {
        val manager = getSystemService(ACTIVITY_SERVICE) as android.app.ActivityManager
        @Suppress("DEPRECATION")
        for (service in manager.getRunningServices(Int.MAX_VALUE)) {
            if (serviceClass.name == service.service.className) {
                return true
            }
        }
        return false
    }

    private fun hasUsageAccess(): Boolean {
        val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS,
            Process.myUid(),
            packageName,
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }

    private fun getUsageStats(period: String): List<Map<String, Any>> {
        if (!hasUsageAccess()) return emptyList()
        val now = System.currentTimeMillis()
        val calendar = java.util.Calendar.getInstance()
        when (period.lowercase()) {
            "week" -> {
                calendar.set(java.util.Calendar.DAY_OF_WEEK, calendar.firstDayOfWeek)
            }
            "month" -> {
                calendar.set(java.util.Calendar.DAY_OF_MONTH, 1)
            }
            else -> {
                calendar.set(java.util.Calendar.HOUR_OF_DAY, 0)
            }
        }
        calendar.set(java.util.Calendar.MINUTE, 0)
        calendar.set(java.util.Calendar.SECOND, 0)
        calendar.set(java.util.Calendar.MILLISECOND, 0)
        if (period.lowercase() == "today") {
            calendar.set(java.util.Calendar.HOUR_OF_DAY, 0)
        }

        val manager = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val stats = manager.queryUsageStats(
            UsageStatsManager.INTERVAL_DAILY,
            calendar.timeInMillis,
            now,
        )

        val launcherPackages = launcherPackageNames()
        val totals = linkedMapOf<String, Long>()
        for (entry in stats) {
            if (entry.totalTimeInForeground <= 0) continue
            if (!isUserFacingApp(entry.packageName, launcherPackages)) continue
            totals[entry.packageName] =
                (totals[entry.packageName] ?: 0L) + entry.totalTimeInForeground
        }

        return totals.entries
            .sortedByDescending { it.value }
            .map { (pkg, millis) ->
                mapOf(
                    "packageName" to pkg,
                    "appLabel" to appLabel(pkg),
                    "durationSeconds" to millis / 1000,
                )
            }
    }

    /**
     * Hour-bucketed foreground time from UsageEvents (last [days] local days).
     * Needed for peak-hour insights — daily UsageStats alone is not enough.
     */
    private fun getHourlyUsage(days: Int): List<Map<String, Any>> {
        if (!hasUsageAccess()) return emptyList()
        val now = System.currentTimeMillis()
        val calendar = java.util.Calendar.getInstance()
        calendar.set(java.util.Calendar.HOUR_OF_DAY, 0)
        calendar.set(java.util.Calendar.MINUTE, 0)
        calendar.set(java.util.Calendar.SECOND, 0)
        calendar.set(java.util.Calendar.MILLISECOND, 0)
        calendar.add(java.util.Calendar.DAY_OF_YEAR, -(days - 1))
        val startMs = calendar.timeInMillis

        val manager = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val events = manager.queryEvents(startMs, now)
        val launchers = launcherPackageNames()
        val foregroundSince = HashMap<String, Long>()
        // key: "$day|$hour|$package" -> millis
        val buckets = HashMap<String, Long>()
        val event = UsageEvents.Event()

        fun flush(pkg: String, endMs: Long) {
            val start = foregroundSince.remove(pkg) ?: return
            if (endMs <= start) return
            if (!isUserFacingApp(pkg, launchers)) return
            var cursor = start
            val sliceCal = java.util.Calendar.getInstance()
            while (cursor < endMs) {
                sliceCal.timeInMillis = cursor
                val hour = sliceCal.get(java.util.Calendar.HOUR_OF_DAY)
                val dayKey = String.format(
                    "%04d-%02d-%02d",
                    sliceCal.get(java.util.Calendar.YEAR),
                    sliceCal.get(java.util.Calendar.MONTH) + 1,
                    sliceCal.get(java.util.Calendar.DAY_OF_MONTH),
                )
                sliceCal.set(java.util.Calendar.MINUTE, 0)
                sliceCal.set(java.util.Calendar.SECOND, 0)
                sliceCal.set(java.util.Calendar.MILLISECOND, 0)
                sliceCal.add(java.util.Calendar.HOUR_OF_DAY, 1)
                val hourEnd = minOf(sliceCal.timeInMillis, endMs)
                val key = "$dayKey|$hour|$pkg"
                buckets[key] = (buckets[key] ?: 0L) + (hourEnd - cursor)
                cursor = hourEnd
            }
        }

        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            val pkg = event.packageName ?: continue
            when (event.eventType) {
                UsageEvents.Event.MOVE_TO_FOREGROUND,
                UsageEvents.Event.ACTIVITY_RESUMED,
                -> {
                    foregroundSince[pkg] = event.timeStamp
                }
                UsageEvents.Event.MOVE_TO_BACKGROUND,
                UsageEvents.Event.ACTIVITY_PAUSED,
                -> {
                    flush(pkg, event.timeStamp)
                }
            }
        }
        for (pkg in foregroundSince.keys.toList()) {
            flush(pkg, now)
        }

        val minBucketMs = TimeUnit.SECONDS.toMillis(30)
        return buckets.entries
            .asSequence()
            .filter { it.value >= minBucketMs }
            .map { (key, millis) ->
                val parts = key.split('|')
                val day = parts.getOrElse(0) { "" }
                val hour = parts.getOrElse(1) { "0" }.toIntOrNull() ?: 0
                val pkg = parts.getOrElse(2) { "" }
                mapOf(
                    "day" to day,
                    "hour" to hour,
                    "packageName" to pkg,
                    "appLabel" to appLabel(pkg),
                    "durationSeconds" to (millis / 1000).toInt(),
                )
            }
            .sortedWith(
                compareByDescending<Map<String, Any>> { it["durationSeconds"] as Int }
                    .thenBy { it["day"] as String }
                    .thenBy { it["hour"] as Int },
            )
            .take(500)
            .toList()
    }

    private fun launcherPackageNames(): Set<String> {
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        return packageManager.queryIntentActivities(home, 0)
            .mapNotNull { it.activityInfo?.packageName }
            .toSet()
    }

    private fun isUserFacingApp(packageName: String, launchers: Set<String>): Boolean {
        if (packageName in systemPackageDenylist) return false
        if (packageName in launchers) return false
        if (packageName == this.packageName) return true
        // Only apps the user can open from the app drawer.
        if (packageManager.getLaunchIntentForPackage(packageName) == null) return false
        return try {
            val info = packageManager.getApplicationInfo(packageName, 0)
            val isSystem = (info.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            val isUpdatedSystem =
                (info.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0
            // Keep user-installed apps and common preinstalled consumer apps.
            !isSystem || isUpdatedSystem || isKnownConsumerApp(packageName)
        } catch (_: Exception) {
            false
        }
    }

    private fun isKnownConsumerApp(packageName: String): Boolean {
        return packageName.startsWith("com.android.chrome") ||
            packageName.startsWith("com.google.android.gm") ||
            packageName.startsWith("com.google.android.youtube") ||
            packageName.startsWith("com.google.android.apps.maps") ||
            packageName.startsWith("com.google.android.apps.photos") ||
            packageName.startsWith("com.google.android.apps.messaging") ||
            packageName.startsWith("com.google.android.dialer") ||
            packageName.startsWith("com.google.android.contacts") ||
            packageName.startsWith("com.android.vending") ||
            packageName.startsWith("com.spotify.") ||
            packageName.startsWith("com.instagram.") ||
            packageName.startsWith("com.whatsapp") ||
            packageName.startsWith("com.zhiliaoapp.musically") ||
            packageName.startsWith("com.ss.android.ugc.trill")
    }

    private fun appLabel(packageName: String): String {
        return try {
            val info = packageManager.getApplicationInfo(packageName, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: Exception) {
            packageName.substringAfterLast('.')
        }
    }

    companion object {
        private val systemPackageDenylist = setOf(
            "com.android.systemui",
            "com.android.settings",
            "com.android.phone",
            "com.android.server.telecom",
            "com.android.providers.downloads",
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.google.android.permissioncontroller",
            "com.google.android.gms",
            "com.google.android.gsf",
            "com.google.android.inputmethod.latin",
            "com.android.inputmethod.latin",
            "com.android.launcher",
            "com.android.launcher3",
            "com.google.android.apps.nexuslauncher",
            "com.google.android.apps.wallpaper",
            "android",
        )
    }

    private fun savePolicy(policy: Map<*, *>) {
        val preferences = getSharedPreferences("screen_time_policy", Context.MODE_PRIVATE)
        val blocked = policy["blocked_packages"] as? List<*> ?: emptyList<Any>()
        val allowlist = policy["emergency_allowlist"] as? List<*> ?: emptyList<Any>()
        preferences.edit()
            .putBoolean("enabled", policy["enabled"] == true)
            .putInt("dailyLimitMinutes", (policy["daily_limit_minutes"] as? Number)?.toInt() ?: 120)
            .putString("blockedPackages", JSONArray(blocked).toString())
            .putString("emergencyAllowlist", JSONArray(allowlist).toString())
            .apply()
    }
}

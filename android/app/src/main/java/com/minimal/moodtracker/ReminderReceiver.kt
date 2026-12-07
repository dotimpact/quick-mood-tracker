package com.minimal.moodtracker

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import java.util.Calendar

/**
 * Handles native Android scheduled reminder alarms and system notifications.
 * Supports both weekly adaptive schedules (with post-entry cooldown skip) and legacy daily CSV slots.
 */
class ReminderReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        when (action) {
            ACTION_TRIGGER_REMINDER -> {
                val slotKind = intent.getStringExtra(EXTRA_SLOT_KIND) ?: "interval"
                val scheduledTriggerAt = intent.getLongExtra(EXTRA_TRIGGER_AT, 0L)
                if (!shouldSkipDueToRecentLog(context)) {
                    showNotification(context, isTest = false, slotKind = slotKind)
                }
                // Schedule next occurrence at least 61 seconds after this trigger to prevent duplicate firing
                val now = System.currentTimeMillis()
                val nextSearchFrom = maxOf(now, scheduledTriggerAt) + 61_000L
                scheduleAllReminders(context, searchFromMillis = nextSearchFrom)
                PhotoMoodWidgetProvider.updateAllWidgets(context)
            }
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            ACTION_EXACT_ALARM_PERMISSION_CHANGED -> {
                scheduleAllReminders(context)
                RoutineReminders.schedule(context)
                PhotoMoodWidgetProvider.updateAllWidgets(context)
            }
        }
    }

    companion object {
        const val ACTION_TRIGGER_REMINDER = "com.minimal.moodtracker.ACTION_TRIGGER_REMINDER"
        private const val ACTION_EXACT_ALARM_PERMISSION_CHANGED =
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED"
        private const val EXTRA_SLOT_TIME = "com.minimal.moodtracker.EXTRA_SLOT_TIME"
        private const val EXTRA_SLOT_KIND = "com.minimal.moodtracker.EXTRA_SLOT_KIND"
        private const val EXTRA_SLOT_LABEL = "com.minimal.moodtracker.EXTRA_SLOT_LABEL"
        private const val EXTRA_TRIGGER_AT = "com.minimal.moodtracker.EXTRA_TRIGGER_AT"

        private const val PREFS_NAME = "CapacitorStorage"
        private const val KEY_NOTIFICATIONS_ENABLED = "notifications_enabled"
        private const val KEY_NOTIFICATION_TIMES_CSV = "notification_times_csv"
        private const val KEY_NOTIFICATION_WEEKLY_JSON = "notification_weekly_json"
        private const val KEY_NOTIFICATION_COOLDOWN_MINUTES = "notification_cooldown_minutes"
        private const val KEY_SCHEDULED_CODES = "notification_scheduled_codes"
        private const val KEY_LAST_LOG_TIMESTAMP = "widget_last_timestamp"

        const val CHANNEL_ID = "mood_reminders_channel"
        private const val CHANNEL_NAME = "Mood リマインダー"
        private const val CHANNEL_DESC = "毎日の気分・体感記録のリマインダー通知"

        private const val NOTIFICATION_ID_REMINDER = 4001
        private const val NOTIFICATION_ID_TEST = 4002
        private const val BASE_ALARM_REQUEST_CODE = 5000
        private const val NEXT_WEEKLY_ALARM_REQUEST_CODE = 4999

        private data class WeeklyAlarmCandidate(
            val triggerAtMillis: Long,
            val time: String,
            val kind: String,
            val label: String
        )

        fun createNotificationChannel(context: Context) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val existing = manager.getNotificationChannel(CHANNEL_ID)
            if (existing != null) return

            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = CHANNEL_DESC
                enableLights(true)
                lightColor = Color.parseColor("#68B088")
                enableVibration(true)
            }
            manager.createNotificationChannel(channel)
        }

        fun hasNotificationPermission(context: Context): Boolean {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return false
            if (!manager.areNotificationsEnabled()) {
                return false
            }
            if (Build.VERSION.SDK_INT >= 33) {
                val granted = context.checkSelfPermission("android.permission.POST_NOTIFICATIONS") ==
                    PackageManager.PERMISSION_GRANTED
                if (!granted) return false
            }
            return true
        }

        private fun shouldSkipDueToRecentLog(context: Context): Boolean {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val cooldownMinutes = prefs.getInt(KEY_NOTIFICATION_COOLDOWN_MINUTES, 0)
            if (cooldownMinutes <= 0) return false
            val lastTs = prefs.getString(KEY_LAST_LOG_TIMESTAMP, null)?.trim()?.toLongOrNull() ?: return false
            if (lastTs <= 0L) return false
            val elapsedMs = System.currentTimeMillis() - lastTs
            return elapsedMs in 0L until (cooldownMinutes * 60_000L)
        }

        private fun bodyForKind(kind: String): String {
            return when (kind) {
                "breakfast" -> "朝食後の気分・体感をワンタップで記録"
                "lunch" -> "昼食後の気分・体感をワンタップで記録"
                "dinner" -> "夕食後の気分・体感をワンタップで記録"
                "night" -> "今日の気分・体感を軽くふりかえり"
                "wake" -> "朝の気分・体感をワンタップで記録"
                else -> "今の気分・体感をワンタップで記録"
            }
        }

        fun showNotification(
            context: Context,
            isTest: Boolean,
            slotKind: String = "interval"
        ): Boolean {
            createNotificationChannel(context)
            if (!hasNotificationPermission(context)) {
                return false
            }

            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return false

            val openIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("moodtracker://quick-entry?openSheet=1"),
                context,
                MainActivity::class.java
            ).apply {
                putExtra(PhotoMoodWidgetProvider.EXTRA_OPEN_SHEET, true)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
            }

            val pendingIntent = PendingIntent.getActivity(
                context,
                if (isTest) NOTIFICATION_ID_TEST else NOTIFICATION_ID_REMINDER,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val title = "Mood"
            val body = if (isTest) {
                "テスト通知：タップして今の気分・体感を記録"
            } else {
                bodyForKind(slotKind)
            }

            val notification = Notification.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_mood)
                .setContentTitle(title)
                .setContentText(body)
                .setColor(Color.parseColor("#68B088"))
                .setContentIntent(pendingIntent)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .build()

            manager.notify(
                if (isTest) NOTIFICATION_ID_TEST else NOTIFICATION_ID_REMINDER,
                notification
            )
            return true
        }

        fun saveAndSchedule(context: Context, enabled: Boolean, timesCsv: String) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putBoolean(KEY_NOTIFICATIONS_ENABLED, enabled)
                .putString(KEY_NOTIFICATION_TIMES_CSV, timesCsv)
                .remove(KEY_NOTIFICATION_WEEKLY_JSON)
                .putInt(KEY_NOTIFICATION_COOLDOWN_MINUTES, 0)
                .apply()
            scheduleAllReminders(context)
        }

        fun saveAndScheduleWeekly(
            context: Context,
            enabled: Boolean,
            weeklyScheduleJson: String,
            cooldownMinutes: Int
        ) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putBoolean(KEY_NOTIFICATIONS_ENABLED, enabled)
                .putString(KEY_NOTIFICATION_WEEKLY_JSON, weeklyScheduleJson)
                .putInt(KEY_NOTIFICATION_COOLDOWN_MINUTES, cooldownMinutes.coerceAtLeast(0))
                .apply()
            scheduleAllReminders(context)
        }

        fun isRemindersEnabledInPrefs(context: Context): Boolean {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getBoolean(KEY_NOTIFICATIONS_ENABLED, true)
        }

        private fun cancelAlarmCode(context: Context, alarmManager: AlarmManager, code: Int) {
            val cancelIntent = Intent(context, ReminderReceiver::class.java).apply {
                action = ACTION_TRIGGER_REMINDER
            }
            val pi = PendingIntent.getBroadcast(
                context,
                code,
                cancelIntent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            )
            if (pi != null) {
                alarmManager.cancel(pi)
                pi.cancel()
            }
        }

        fun setExactOrFallbackAlarm(
            alarmManager: AlarmManager,
            triggerAtMillis: Long,
            pendingIntent: PendingIntent
        ) {
            try {
                val canExact = if (Build.VERSION.SDK_INT >= 31) {
                    alarmManager.canScheduleExactAlarms()
                } else {
                    true
                }
                if (canExact) {
                    alarmManager.setExactAndAllowWhileIdle(
                        AlarmManager.RTC_WAKEUP,
                        triggerAtMillis,
                        pendingIntent
                    )
                } else {
                    alarmManager.setAndAllowWhileIdle(
                        AlarmManager.RTC_WAKEUP,
                        triggerAtMillis,
                        pendingIntent
                    )
                }
            } catch (_: SecurityException) {
                alarmManager.setAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    triggerAtMillis,
                    pendingIntent
                )
            }
        }

        private fun findNextWeeklyCandidate(
            weeklyJson: String,
            searchFromMillis: Long
        ): WeeklyAlarmCandidate? {
            val root = try {
                JSONObject(weeklyJson)
            } catch (_: Exception) {
                return null
            }

            var best: WeeklyAlarmCandidate? = null

            for (dayOffset in 0..7) {
                val baseCal = Calendar.getInstance().apply {
                    timeInMillis = searchFromMillis
                    add(Calendar.DAY_OF_YEAR, dayOffset)
                }
                // JS Date.getDay(): 0=Sun..6=Sat; Calendar.DAY_OF_WEEK: 1=Sun..7=Sat
                val jsWeekday = baseCal.get(Calendar.DAY_OF_WEEK) - 1
                val dayArray = root.optJSONArray(jsWeekday.toString()) ?: continue

                for (i in 0 until dayArray.length()) {
                    val item = dayArray.optJSONObject(i) ?: continue
                    val timeStr = item.optString("t", "").trim()
                    if (!timeStr.matches(Regex("^\\d{2}:\\d{2}$"))) continue
                    val parts = timeStr.split(":")
                    val hour = parts[0].toIntOrNull() ?: continue
                    val minute = parts[1].toIntOrNull() ?: continue
                    if (hour !in 0..23 || minute !in 0..59) continue

                    val cal = (baseCal.clone() as Calendar).apply {
                        set(Calendar.HOUR_OF_DAY, hour)
                        set(Calendar.MINUTE, minute)
                        set(Calendar.SECOND, 0)
                        set(Calendar.MILLISECOND, 0)
                    }
                    val triggerAt = cal.timeInMillis
                    if (triggerAt < searchFromMillis) continue

                    if (best == null || triggerAt < best.triggerAtMillis) {
                        best = WeeklyAlarmCandidate(
                            triggerAtMillis = triggerAt,
                            time = timeStr,
                            kind = item.optString("k", "interval"),
                            label = item.optString("l", "")
                        )
                    }
                }
                // Since days are scanned chronologically, stop once we found a match on an earlier day
                if (best != null) break
            }

            return best
        }

        fun scheduleAllReminders(
            context: Context,
            searchFromMillis: Long = System.currentTimeMillis() + 5_000L
        ) {
            createNotificationChannel(context)
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

            // Cancel previously scheduled alarms (both legacy and weekly chain alarm)
            val oldCodesCsv = prefs.getString(KEY_SCHEDULED_CODES, "") ?: ""
            if (oldCodesCsv.isNotBlank()) {
                oldCodesCsv.split(",")
                    .mapNotNull { it.trim().toIntOrNull() }
                    .forEach { code -> cancelAlarmCode(context, alarmManager, code) }
            }
            cancelAlarmCode(context, alarmManager, NEXT_WEEKLY_ALARM_REQUEST_CODE)

            val enabled = prefs.getBoolean(KEY_NOTIFICATIONS_ENABLED, false)
            if (!enabled) {
                prefs.edit().putString(KEY_SCHEDULED_CODES, "").apply()
                return
            }

            val weeklyJson = prefs.getString(KEY_NOTIFICATION_WEEKLY_JSON, null)
            if (!weeklyJson.isNullOrBlank()) {
                val next = findNextWeeklyCandidate(weeklyJson, searchFromMillis)
                if (next == null) {
                    prefs.edit().putString(KEY_SCHEDULED_CODES, "").apply()
                    return
                }
                val triggerIntent = Intent(context, ReminderReceiver::class.java).apply {
                    action = ACTION_TRIGGER_REMINDER
                    putExtra(EXTRA_SLOT_TIME, next.time)
                    putExtra(EXTRA_SLOT_KIND, next.kind)
                    putExtra(EXTRA_SLOT_LABEL, next.label)
                    putExtra(EXTRA_TRIGGER_AT, next.triggerAtMillis)
                }
                val pendingIntent = PendingIntent.getBroadcast(
                    context,
                    NEXT_WEEKLY_ALARM_REQUEST_CODE,
                    triggerIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                setExactOrFallbackAlarm(alarmManager, next.triggerAtMillis, pendingIntent)
                prefs.edit()
                    .putString(KEY_SCHEDULED_CODES, NEXT_WEEKLY_ALARM_REQUEST_CODE.toString())
                    .apply()
                return
            }

            // Legacy daily CSV fallback
            val timesCsv = prefs.getString(KEY_NOTIFICATION_TIMES_CSV, "") ?: ""
            if (timesCsv.isBlank()) {
                prefs.edit().putString(KEY_SCHEDULED_CODES, "").apply()
                return
            }

            val now = System.currentTimeMillis()
            val scheduledCodes = mutableListOf<Int>()

            val slots = timesCsv.split(",")
                .map { it.trim() }
                .filter { it.matches(Regex("^\\d{2}:\\d{2}$")) }
                .distinct()

            for (slotTime in slots) {
                val parts = slotTime.split(":")
                val hour = parts[0].toIntOrNull() ?: continue
                val minute = parts[1].toIntOrNull() ?: continue
                if (hour !in 0..23 || minute !in 0..59) continue

                val requestCode = BASE_ALARM_REQUEST_CODE + hour * 60 + minute
                val calendar = Calendar.getInstance().apply {
                    timeInMillis = now
                    set(Calendar.HOUR_OF_DAY, hour)
                    set(Calendar.MINUTE, minute)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                    if (timeInMillis <= now) {
                        add(Calendar.DAY_OF_YEAR, 1)
                    }
                }

                val triggerIntent = Intent(context, ReminderReceiver::class.java).apply {
                    action = ACTION_TRIGGER_REMINDER
                    putExtra(EXTRA_SLOT_TIME, slotTime)
                    putExtra(EXTRA_SLOT_KIND, "custom")
                    putExtra(EXTRA_TRIGGER_AT, calendar.timeInMillis)
                }

                val pendingIntent = PendingIntent.getBroadcast(
                    context,
                    requestCode,
                    triggerIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                setExactOrFallbackAlarm(alarmManager, calendar.timeInMillis, pendingIntent)
                scheduledCodes.add(requestCode)
            }

            prefs.edit()
                .putString(KEY_SCHEDULED_CODES, scheduledCodes.joinToString(","))
                .apply()
        }
    }
}

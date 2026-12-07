package com.minimal.moodtracker

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import org.json.JSONObject

/**
 * Fires routine reminders: one notification per routine at its usual time, and an evening
 * digest of routines still open today. The web app pushes today's routines and completions
 * into SharedPreferences (see syncRoutineReminders); a single chained exact alarm walks
 * through the configured times and is rebuilt on boot, time changes and app updates.
 */
class RoutineReminderReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION_TRIGGER) return
        val minutes = intent.getIntExtra(EXTRA_MINUTES, -1)
        val triggerAt = intent.getLongExtra(EXTRA_TRIGGER_AT, System.currentTimeMillis())
        if (minutes >= 0) {
            RoutineReminders.notifyDue(
                context,
                RoutineReminderPlan.dateKeyAt(triggerAt),
                RoutineReminderPlan.weekdayAt(triggerAt),
                minutes
            )
        }
        RoutineReminders.schedule(context, maxOf(System.currentTimeMillis(), triggerAt) + 61_000L)
    }

    companion object {
        const val ACTION_TRIGGER = "com.minimal.moodtracker.ACTION_TRIGGER_ROUTINE_REMINDER"
        const val EXTRA_MINUTES = "com.minimal.moodtracker.EXTRA_ROUTINE_MINUTES"
        const val EXTRA_TRIGGER_AT = "com.minimal.moodtracker.EXTRA_ROUTINE_TRIGGER_AT"
    }
}

object RoutineReminders {
    private const val PREFS_NAME = "CapacitorStorage"
    private const val KEY_STATE_JSON = "routine_reminder_state_json"

    private const val CHANNEL_ID = "routine_reminders_channel"
    private const val CHANNEL_NAME = "ルーチン"
    private const val CHANNEL_DESC = "ルーチンのいつもの時刻と、夜の未完了まとめの通知"

    private const val ALARM_REQUEST_CODE = 7000
    private const val NOTIFICATION_ID_SUMMARY = 7000
    private const val NOTIFICATION_ID_ROUTINE_BASE = 7001
    private const val NOTIFICATION_ID_ROUTINE_RANGE = 999

    fun saveState(context: Context, stateJson: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_STATE_JSON, stateJson)
            .commit()
        schedule(context)
        refreshPostedNotifications(context)
    }

    fun isEnabledInPrefs(context: Context): Boolean {
        val state = loadState(context) ?: return false
        return state.enabled || state.summaryEnabled
    }

    fun loadState(context: Context): RoutineReminderState? {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_STATE_JSON, null)
        if (raw.isNullOrBlank()) return null
        return try {
            val root = JSONObject(raw)
            val completed = root.optJSONArray("completedIds")
            val routines = root.optJSONArray("routines")
            RoutineReminderState(
                enabled = root.optBoolean("enabled", false),
                summaryEnabled = root.optBoolean("summaryEnabled", false),
                summaryMinutes = RoutineReminderPlan.parseTime(root.optString("summaryTime", "")),
                dateKey = root.optString("dateKey", ""),
                completedIds = (0 until (completed?.length() ?: 0))
                    .mapNotNull { completed?.optString(it)?.takeIf { id -> id.isNotEmpty() } }
                    .toSet(),
                routines = (0 until (routines?.length() ?: 0)).mapNotNull { i ->
                    val item = routines?.optJSONObject(i) ?: return@mapNotNull null
                    val id = item.optString("id", "")
                    if (id.isEmpty()) return@mapNotNull null
                    val times = item.optJSONArray("times")
                    RoutineReminderEntry(
                        id = id,
                        title = item.optString("title", ""),
                        minutesByWeekday = (0 until 7).map { dow ->
                            if (times == null || times.isNull(dow)) null
                            else RoutineReminderPlan.parseTime(times.optString(dow))
                        }
                    )
                }
            )
        } catch (_: Exception) {
            null
        }
    }

    fun schedule(context: Context, fromMillis: Long = System.currentTimeMillis() + 5_000L) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val baseIntent = Intent(context, RoutineReminderReceiver::class.java).apply {
            action = RoutineReminderReceiver.ACTION_TRIGGER
        }
        PendingIntent.getBroadcast(
            context,
            ALARM_REQUEST_CODE,
            baseIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.let {
            alarmManager.cancel(it)
            it.cancel()
        }

        val state = loadState(context) ?: return
        val next = RoutineReminderPlan.nextTrigger(state, fromMillis) ?: return
        val triggerIntent = Intent(baseIntent).apply {
            putExtra(RoutineReminderReceiver.EXTRA_MINUTES, next.minutes)
            putExtra(RoutineReminderReceiver.EXTRA_TRIGGER_AT, next.triggerAtMillis)
        }
        val pendingIntent = PendingIntent.getBroadcast(
            context,
            ALARM_REQUEST_CODE,
            triggerIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        ReminderReceiver.setExactOrFallbackAlarm(alarmManager, next.triggerAtMillis, pendingIntent)
    }

    fun notifyDue(context: Context, dateKey: String, weekday: Int, minutes: Int) {
        val state = loadState(context) ?: return
        if (!ReminderReceiver.hasNotificationPermission(context)) return
        createNotificationChannel(context)
        for (routine in RoutineReminderPlan.dueRoutines(state, dateKey, weekday, minutes)) {
            showRoutineNotification(context, routine, minutes)
        }
        val pending = RoutineReminderPlan.summaryRoutines(state, dateKey, minutes)
        if (pending.isNotEmpty()) {
            showSummaryNotification(context, pending, alertAgain = true)
        }
    }

    /** Clears reminders for routines that were just checked off and keeps a posted digest current. */
    private fun refreshPostedNotifications(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val state = loadState(context) ?: return
        val today = RoutineReminderPlan.dateKeyAt(System.currentTimeMillis())
        val pending = RoutineReminderPlan.pendingRoutines(state, today)
        val pendingIds = pending.map { it.id }.toSet()
        for (routine in state.routines) {
            if (routine.id !in pendingIds) manager.cancel(notificationIdFor(routine.id))
        }
        val summaryPosted = manager.activeNotifications.any { it.id == NOTIFICATION_ID_SUMMARY }
        if (!summaryPosted) return
        if (pending.isEmpty() || !state.summaryEnabled) {
            manager.cancel(NOTIFICATION_ID_SUMMARY)
        } else if (ReminderReceiver.hasNotificationPermission(context)) {
            showSummaryNotification(context, pending, alertAgain = false)
        }
    }

    private fun createNotificationChannel(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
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

    private fun notificationIdFor(routineId: String): Int =
        NOTIFICATION_ID_ROUTINE_BASE + (routineId.hashCode() and 0x7fffffff) % NOTIFICATION_ID_ROUTINE_RANGE

    private fun openRoutinesIntent(context: Context, requestCode: Int, routineId: String?): PendingIntent {
        val uri = Uri.parse("moodtracker://quick-entry").buildUpon()
            .appendQueryParameter("tab", "routines")
            .apply { if (routineId != null) appendQueryParameter("routine", routineId) }
            .build()
        val intent = Intent(Intent.ACTION_VIEW, uri, context, MainActivity::class.java).apply {
            putExtra(PhotoMoodWidgetProvider.EXTRA_OPEN_TAB, "routines")
            if (routineId != null) putExtra(MainActivity.EXTRA_ROUTINE_ID, routineId)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun showRoutineNotification(context: Context, routine: RoutineReminderEntry, minutes: Int) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val id = notificationIdFor(routine.id)
        val notification = Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mood)
            .setContentTitle(routine.title.ifBlank { "ルーチン" })
            .setContentText("いつもの時間です（${RoutineReminderPlan.formatTime(minutes)}）")
            .setColor(Color.parseColor("#68B088"))
            .setContentIntent(openRoutinesIntent(context, id, routine.id))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .build()
        manager.notify(id, notification)
    }

    private fun showSummaryNotification(
        context: Context,
        pending: List<RoutineReminderEntry>,
        alertAgain: Boolean
    ) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val titles = pending.map { it.title.ifBlank { "ルーチン" } }
        val title = "未完了のルーチン ${pending.size}件"
        val style = Notification.InboxStyle().setBigContentTitle(title)
        titles.forEach { style.addLine(it) }
        val notification = Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mood)
            .setContentTitle(title)
            .setContentText(titles.joinToString("、"))
            .setStyle(style)
            .setNumber(pending.size)
            .setColor(Color.parseColor("#68B088"))
            .setContentIntent(openRoutinesIntent(context, NOTIFICATION_ID_SUMMARY, null))
            .setAutoCancel(true)
            .setOnlyAlertOnce(!alertAgain)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .build()
        if (alertAgain) manager.cancel(NOTIFICATION_ID_SUMMARY)
        manager.notify(NOTIFICATION_ID_SUMMARY, notification)
    }
}

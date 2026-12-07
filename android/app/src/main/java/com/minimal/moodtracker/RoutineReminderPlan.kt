package com.minimal.moodtracker

import java.util.Calendar
import java.util.Locale

/**
 * Pure scheduling rules for routine reminders, kept free of Android APIs so they can be
 * unit-tested on a plain JVM (see android/test/run-native-tests.sh).
 */
data class RoutineReminderEntry(
    val id: String,
    val title: String,
    /** Learned reminder minute-of-day per weekday, index 0 = Sunday; null = no reminder that day. */
    val minutesByWeekday: List<Int?>
) {
    fun minutesOn(weekday: Int): Int? = minutesByWeekday.getOrNull(weekday)
}

data class RoutineReminderState(
    val enabled: Boolean,
    val summaryEnabled: Boolean,
    val summaryMinutes: Int?,
    val dateKey: String,
    val completedIds: Set<String>,
    val routines: List<RoutineReminderEntry>
)

data class RoutineReminderTrigger(
    val triggerAtMillis: Long,
    val minutes: Int
)

object RoutineReminderPlan {

    fun parseTime(value: String?): Int? {
        val match = Regex("^(\\d{2}):(\\d{2})$").find(value?.trim() ?: return null) ?: return null
        val hour = match.groupValues[1].toInt()
        val minute = match.groupValues[2].toInt()
        if (hour !in 0..23 || minute !in 0..59) return null
        return hour * 60 + minute
    }

    fun formatTime(minutes: Int): String =
        String.format(Locale.US, "%02d:%02d", minutes / 60, minutes % 60)

    fun dateKey(cal: Calendar): String = String.format(
        Locale.US,
        "%04d-%02d-%02d",
        cal.get(Calendar.YEAR),
        cal.get(Calendar.MONTH) + 1,
        cal.get(Calendar.DAY_OF_MONTH)
    )

    fun dateKeyAt(millis: Long): String =
        dateKey(Calendar.getInstance().apply { timeInMillis = millis })

    /** 0 = Sunday .. 6 = Saturday, matching JavaScript Date.getDay(). */
    fun weekdayAt(millis: Long): Int =
        Calendar.getInstance().apply { timeInMillis = millis }.get(Calendar.DAY_OF_WEEK) - 1

    /** Completions only count for the day they were synced; a new day starts with nothing done. */
    fun pendingRoutines(state: RoutineReminderState, dateKey: String): List<RoutineReminderEntry> {
        val done = if (state.dateKey == dateKey) state.completedIds else emptySet()
        return state.routines.filter { it.id !in done }
    }

    private fun reminderMinutes(state: RoutineReminderState, weekday: Int): Set<Int> {
        val result = sortedSetOf<Int>()
        if (state.enabled) {
            state.routines.mapNotNullTo(result) { it.minutesOn(weekday) }
        }
        if (state.summaryEnabled) {
            state.summaryMinutes?.let { result.add(it) }
        }
        return result
    }

    /** Earliest wall-clock time at or after [fromMillis] where some reminder is configured. */
    fun nextTrigger(state: RoutineReminderState, fromMillis: Long): RoutineReminderTrigger? {
        for (dayOffset in 0..7) {
            val day = Calendar.getInstance().apply {
                timeInMillis = fromMillis
                add(Calendar.DAY_OF_YEAR, dayOffset)
            }
            val weekday = day.get(Calendar.DAY_OF_WEEK) - 1
            for (minutes in reminderMinutes(state, weekday)) {
                val cal = (day.clone() as Calendar).apply {
                    set(Calendar.HOUR_OF_DAY, minutes / 60)
                    set(Calendar.MINUTE, minutes % 60)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                if (cal.timeInMillis >= fromMillis) {
                    return RoutineReminderTrigger(cal.timeInMillis, minutes)
                }
            }
        }
        return null
    }

    /** Routines to remind individually at [minutes] on [dateKey]: learned for that weekday and time, and not done. */
    fun dueRoutines(
        state: RoutineReminderState,
        dateKey: String,
        weekday: Int,
        minutes: Int
    ): List<RoutineReminderEntry> {
        if (!state.enabled) return emptyList()
        return pendingRoutines(state, dateKey).filter { it.minutesOn(weekday) == minutes }
    }

    /** Routines for the evening digest at [minutes], or empty when the digest should not be shown. */
    fun summaryRoutines(state: RoutineReminderState, dateKey: String, minutes: Int): List<RoutineReminderEntry> {
        if (!state.summaryEnabled || state.summaryMinutes != minutes) return emptyList()
        return pendingRoutines(state, dateKey)
    }
}

package com.minimal.moodtracker

import java.util.Calendar
import java.util.TimeZone
import kotlin.system.exitProcess

private var failures = 0
private var passed = 0

private fun check(name: String, condition: Boolean, detail: () -> String = { "" }) {
    if (condition) {
        passed++
    } else {
        failures++
        println("FAIL: $name ${detail()}")
    }
}

private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Long =
    Calendar.getInstance().apply {
        clear()
        set(year, month - 1, day, hour, minute, 0)
    }.timeInMillis

private fun daily(time: String?): List<Int?> = List(7) { RoutineReminderPlan.parseTime(time) }

private fun state(
    enabled: Boolean = true,
    summaryEnabled: Boolean = true,
    summary: String? = "21:00",
    dateKey: String = "2026-12-08",
    completed: Set<String> = emptySet(),
    routines: List<RoutineReminderEntry> = listOf(
        RoutineReminderEntry("stretch", "ストレッチ", daily("07:30")),
        RoutineReminderEntry("read", "読書", daily("22:00")),
        RoutineReminderEntry("water", "水", daily(null)),
        RoutineReminderEntry("pill", "薬", daily("07:30"))
    )
) = RoutineReminderState(
    enabled = enabled,
    summaryEnabled = summaryEnabled,
    summaryMinutes = RoutineReminderPlan.parseTime(summary),
    dateKey = dateKey,
    completedIds = completed,
    routines = routines
)

fun main() {
    TimeZone.setDefault(TimeZone.getTimeZone("Asia/Tokyo"))
    val plan = RoutineReminderPlan

    check("parseTime valid", plan.parseTime("07:05") == 425)
    check("parseTime rejects 24:00", plan.parseTime("24:00") == null)
    check("parseTime rejects junk", plan.parseTime("7:5") == null && plan.parseTime(null) == null)
    check("formatTime", plan.formatTime(425) == "07:05")
    check("dateKeyAt", plan.dateKeyAt(at(2026, 1, 3, 23, 59)) == "2026-01-03")
    check("weekdayAt uses 0 = Sunday", plan.weekdayAt(at(2026, 12, 6, 12, 0)) == 0 && plan.weekdayAt(at(2026, 12, 8, 12, 0)) == 2)

    val morning = at(2026, 12, 8, 6, 0)
    plan.nextTrigger(state(), morning).let {
        check("next is first routine time today", it?.triggerAtMillis == at(2026, 12, 8, 7, 30) && it.minutes == 450) { "$it" }
    }
    plan.nextTrigger(state(), at(2026, 12, 8, 7, 30)).let {
        check("trigger time itself is inclusive", it?.triggerAtMillis == at(2026, 12, 8, 7, 30)) { "$it" }
    }
    plan.nextTrigger(state(), at(2026, 12, 8, 7, 31)).let {
        check("after routine -> summary", it?.triggerAtMillis == at(2026, 12, 8, 21, 0)) { "$it" }
    }
    plan.nextTrigger(state(), at(2026, 12, 8, 22, 1)).let {
        check("after last -> tomorrow first", it?.triggerAtMillis == at(2026, 12, 9, 7, 30)) { "$it" }
    }
    plan.nextTrigger(state(enabled = false), morning).let {
        check("individual off -> only summary", it?.triggerAtMillis == at(2026, 12, 8, 21, 0)) { "$it" }
    }
    plan.nextTrigger(state(summaryEnabled = false), at(2026, 12, 8, 7, 31)).let {
        check("summary off -> skip summary", it?.triggerAtMillis == at(2026, 12, 8, 22, 0)) { "$it" }
    }
    check("everything off -> no alarm", plan.nextTrigger(state(enabled = false, summaryEnabled = false), morning) == null)
    plan.nextTrigger(state(summary = "23:30"), at(2026, 12, 31, 23, 0)).let {
        check("crosses year end", it?.triggerAtMillis == at(2026, 12, 31, 23, 30)) { "$it" }
    }
    plan.nextTrigger(state(), at(2026, 12, 31, 23, 0)).let {
        check("rolls into next year", it?.triggerAtMillis == at(2027, 1, 1, 7, 30)) { "$it" }
    }

    // Weekday-specific times: Tue 07:00, Sat 09:30, muted/unlearned elsewhere
    val gym = RoutineReminderEntry("gym", "ジム", listOf(null, null, 420, null, null, null, 570))
    val weekly = state(summaryEnabled = false, routines = listOf(gym))
    plan.nextTrigger(weekly, at(2026, 12, 8, 6, 0)).let {
        check("weekday time today (Tue)", it?.triggerAtMillis == at(2026, 12, 8, 7, 0)) { "$it" }
    }
    plan.nextTrigger(weekly, at(2026, 12, 8, 7, 1)).let {
        check("skips days without a time until Sat", it?.triggerAtMillis == at(2026, 12, 12, 9, 30)) { "$it" }
    }
    plan.nextTrigger(weekly, at(2026, 12, 12, 9, 31)).let {
        check("wraps to next week's Tue", it?.triggerAtMillis == at(2026, 12, 15, 7, 0)) { "$it" }
    }
    check("no times and no summary -> no alarm", plan.nextTrigger(state(summaryEnabled = false, routines = listOf(RoutineReminderEntry("x", "x", daily(null)))), morning) == null)
    check("due only on its weekday", plan.dueRoutines(weekly, "2026-12-08", 2, 420).map { it.id } == listOf("gym"))
    check("not due on another weekday at same minute", plan.dueRoutines(weekly, "2026-12-09", 3, 420).isEmpty())

    val partlyDone = state(completed = setOf("stretch", "water"))
    check(
        "pending excludes today's completions",
        plan.pendingRoutines(partlyDone, "2026-12-08").map { it.id } == listOf("read", "pill")
    )
    check(
        "stale completions do not carry into a new day",
        plan.pendingRoutines(partlyDone, "2026-12-09").map { it.id } == listOf("stretch", "read", "water", "pill")
    )
    check(
        "due routines share the minute and skip done ones",
        plan.dueRoutines(partlyDone, "2026-12-08", 2, 450).map { it.id } == listOf("pill")
    )
    check("due routines empty when individual off", plan.dueRoutines(state(enabled = false), "2026-12-08", 2, 450).isEmpty())
    check(
        "summary lists all pending at summary time",
        plan.summaryRoutines(partlyDone, "2026-12-08", 21 * 60).map { it.id } == listOf("read", "pill")
    )
    check("summary only at summary time", plan.summaryRoutines(partlyDone, "2026-12-08", 450).isEmpty())
    check(
        "summary empty when all done",
        plan.summaryRoutines(state(completed = setOf("stretch", "read", "water", "pill")), "2026-12-08", 21 * 60).isEmpty()
    )
    check("summary empty when off", plan.summaryRoutines(state(summaryEnabled = false), "2026-12-08", 21 * 60).isEmpty())

    println("RoutineReminderPlanTest: $passed passed, $failures failed")
    if (failures > 0) exitProcess(1)
}

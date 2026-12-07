import {
  RoutineDayLog,
  RoutineItem,
  RoutineReminderPlan,
  RoutineReminderSettings,
  RoutineReminderSlot,
  WeekdayIndex,
} from '../types';
import {
  blendWeekdayEstimate,
  formatMinutesToClock,
  isWeekendDay,
  LOOKBACK_DAYS,
  recencyWeight,
  roundToFiveMinutes,
  WEEKDAY_ORDER,
  WeightedValue,
  weightedMedian,
} from './adaptiveNotification';
import { getCalendarDayKey, getRoutineEventTime, isRoutineActiveOnDate } from './storage';

/** Completions needed before a routine gets its own reminder; until then only the evening digest covers it. */
export const ROUTINE_MIN_COMPLETIONS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

interface CompletionPoint {
  minutes: number;
  weekday: WeekdayIndex;
  weight: number;
}

export function routineSlotKey(weekday: WeekdayIndex, routineId: string): string {
  return `${weekday}-${routineId}`;
}

function completionPoints(
  routineId: string,
  routineLogs: RoutineDayLog[],
  nowMs: number
): CompletionPoint[] {
  const cutoff = nowMs - LOOKBACK_DAYS * DAY_MS;
  const points: CompletionPoint[] = [];
  for (const log of routineLogs) {
    if (log.routineId !== routineId || !log.completed) continue;
    const eventTime = getRoutineEventTime(log);
    if (eventTime === null || eventTime < cutoff || eventTime > nowMs + DAY_MS) continue;
    const d = new Date(eventTime);
    points.push({
      minutes: d.getHours() * 60 + d.getMinutes(),
      weekday: d.getDay() as WeekdayIndex,
      weight: recencyWeight(eventTime, nowMs),
    });
  }
  return points;
}

/**
 * Same learning as the mood reminders' meal anchors: start from the routine's overall
 * weighted median completion time, pull it toward the weekday/weekend median and then the
 * same-weekday median (each trusted by n / (n + 3)), and round to 5 minutes.
 */
export function estimateRoutineMinutes(
  points: CompletionPoint[],
  weekday: WeekdayIndex
): number | null {
  if (points.length < ROUTINE_MIN_COMPLETIONS) return null;
  const toValue = (p: CompletionPoint): WeightedValue => ({ value: p.minutes, weight: p.weight });
  const overall = weightedMedian(points.map(toValue));
  if (overall === null) return null;
  const weekend = isWeekendDay(weekday);
  const groupVals = points.filter((p) => isWeekendDay(p.weekday) === weekend).map(toValue);
  const dowVals = points.filter((p) => p.weekday === weekday).map(toValue);
  return roundToFiveMinutes(blendWeekdayEstimate(overall, groupVals, dowVals));
}

export function buildRoutineReminderPlans(
  settings: RoutineReminderSettings,
  routines: RoutineItem[],
  routineLogs: RoutineDayLog[],
  now: Date
): RoutineReminderPlan[] {
  const nowMs = now.getTime();
  const todayKey = getCalendarDayKey(now);
  const disabled = new Set(settings.disabledSlotKeys);
  return routines
    .filter((r) => !r.archived && isRoutineActiveOnDate(r, todayKey))
    .sort((a, b) => a.order - b.order)
    .map((routine) => {
      const points = completionPoints(routine.id, routineLogs, nowMs);
      const days = {} as Record<WeekdayIndex, RoutineReminderSlot>;
      for (const weekday of WEEKDAY_ORDER) {
        const minutes = estimateRoutineMinutes(points, weekday);
        const key = routineSlotKey(weekday, routine.id);
        days[weekday] = {
          key,
          weekday,
          time: minutes === null ? null : formatMinutesToClock(minutes),
          enabled: !disabled.has(key),
        };
      }
      return {
        routineId: routine.id,
        title: routine.title,
        icon: routine.icon,
        samples: points.length,
        days,
      };
    });
}

export interface NativeRoutineReminderState {
  v: 2;
  enabled: boolean;
  summaryEnabled: boolean;
  summaryTime: string;
  dateKey: string;
  completedIds: string[];
  // times[weekday] with 0 = Sunday, null when not learned yet or muted
  routines: { id: string; title: string; times: (string | null)[] }[];
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Snapshot handed to the Android side: today's routines with their weekday reminder times and
 * which of them are already done. Native code treats a stale dateKey as "nothing done yet".
 */
export function buildNativeRoutineReminderState(
  settings: RoutineReminderSettings,
  plans: RoutineReminderPlan[],
  routineLogs: RoutineDayLog[],
  now: Date
): NativeRoutineReminderState {
  const dateKey = getCalendarDayKey(now);
  const ids = new Set(plans.map((p) => p.routineId));
  const completedIds = routineLogs
    .filter((l) => l.dateKey === dateKey && l.completed && ids.has(l.routineId))
    .map((l) => l.routineId);

  return {
    v: 2,
    enabled: settings.enabled,
    summaryEnabled: settings.summaryEnabled,
    summaryTime: TIME_PATTERN.test(settings.summaryTime) ? settings.summaryTime : '21:00',
    dateKey,
    completedIds: Array.from(new Set(completedIds)),
    routines: plans.map((p) => ({
      id: p.routineId,
      title: p.title,
      times: ([0, 1, 2, 3, 4, 5, 6] as WeekdayIndex[]).map((dow) =>
        p.days[dow].enabled ? p.days[dow].time : null
      ),
    })),
  };
}

interface RoutineReminderBridge {
  syncRoutineReminders?: (stateJson: string) => void;
}

let lastSyncedStateJson = '';

export function syncRoutineRemindersToNative(state: NativeRoutineReminderState): void {
  try {
    const bridge =
      typeof window === 'undefined'
        ? undefined
        : (window as unknown as { AndroidBridge?: RoutineReminderBridge }).AndroidBridge;
    if (!bridge || typeof bridge.syncRoutineReminders !== 'function') return;
    const json = JSON.stringify(state);
    if (json === lastSyncedStateJson) return;
    bridge.syncRoutineReminders(json);
    lastSyncedStateJson = json;
  } catch {
    // Ignore when not in Android WebView
  }
}

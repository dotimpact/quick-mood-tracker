import { describe, expect, it } from 'vitest';
import { AppSettings, MoodLog } from '../types';
import {
  buildWeeklyNotificationPlan,
  DEFAULT_HYBRID_NOTIFICATION,
  inferBaselineFromLogs,
} from './adaptiveNotification';

// Characterization tests: pin the mood reminder plan so shared helpers can be extracted safely.
const NOW = new Date(2026, 11, 8, 12, 0).getTime();

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function buildLogs(): MoodLog[] {
  const rand = seeded(42);
  const logs: MoodLog[] = [];
  for (let day = 1; day <= 75; day++) {
    const base = new Date(NOW);
    base.setDate(base.getDate() - day);
    const weekend = base.getDay() === 0 || base.getDay() === 6;
    const entries: Array<[number, string[]]> = [
      [(weekend ? 8 * 60 + 50 : 7 * 60 + 40) + Math.floor(rand() * 30), ['breakfast']],
      [12 * 60 + 20 + Math.floor(rand() * 40), rand() < 0.5 ? ['lunch'] : ['meal']],
      [15 * 60 + Math.floor(rand() * 90), ['work']],
      [19 * 60 + Math.floor(rand() * 45), ['dinner']],
      [(weekend ? 22 * 60 + 30 : 21 * 60 + 45) + Math.floor(rand() * 30), []],
    ];
    for (const [minutes, activities] of entries) {
      if (rand() < 0.15) continue;
      const d = new Date(base);
      d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
      logs.push({
        id: `log-${day}-${minutes}`,
        timestamp: d.getTime(),
        mood: 3,
        sensations: [],
        activities,
      });
    }
  }
  return logs;
}

function settingsWith(patch: Partial<AppSettings['hybridNotification']>): AppSettings {
  return {
    notificationsEnabled: true,
    notificationMode: 'hybrid',
    hybridNotification: { ...DEFAULT_HYBRID_NOTIFICATION, ...patch },
    slots: [],
    nudgeEnabled: true,
    nudgeIntervalMinutes: 60,
    dailySyncEnabled: false,
    routineReminders: { enabled: true, summaryEnabled: true, summaryTime: '21:00', disabledSlotKeys: [] },
  };
}

function compactPlan(settings: AppSettings, logs: MoodLog[]) {
  const plan = buildWeeklyNotificationPlan(settings, logs, NOW);
  return {
    cooldownMinutes: plan.cooldownMinutes,
    windows: plan.windows,
    days: Object.fromEntries(
      Object.entries(plan.days).map(([dow, slots]) => [
        dow,
        slots.map((s) => `${s.time} ${s.kind} ${s.adjusted ? 'adj' : '-'} ${s.unadjustedZone ? 'sparse' : '-'} ${s.deltaMinutes}`),
      ])
    ),
  };
}

describe('buildWeeklyNotificationPlan (mood reminders)', () => {
  const logs = buildLogs();

  it('keeps the default adaptive plan', () => {
    expect(compactPlan(settingsWith({}), logs)).toMatchSnapshot();
  });

  it('keeps the plan with adaptive meal anchors', () => {
    expect(compactPlan(settingsWith({ adaptiveMeals: true }), logs)).toMatchSnapshot();
  });

  it('keeps the plan without meal anchors', () => {
    expect(compactPlan(settingsWith({ includeMeals: false, intervalMinutes: 90 }), logs)).toMatchSnapshot();
  });

  it('keeps the plan with no history', () => {
    expect(compactPlan(settingsWith({ adaptiveMeals: true }), [])).toMatchSnapshot();
  });

  it('keeps the inferred baseline', () => {
    expect(inferBaselineFromLogs(logs, NOW)).toMatchSnapshot();
  });
});

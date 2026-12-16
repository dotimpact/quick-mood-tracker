import { describe, expect, it } from 'vitest';
import { RoutineDayLog, RoutineItem, RoutineReminderSettings } from '../types';
import {
  buildNativeRoutineReminderState,
  buildRoutineReminderPlans,
} from './routineReminders';

// 2026-12-08 is a Tuesday
const NOW = new Date(2026, 11, 8, 12, 0);
const SETTINGS: RoutineReminderSettings = {
  enabled: true,
  summaryEnabled: true,
  summaryTime: '21:00',
  disabledSlotKeys: [],
};

function keyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function completion(routineId: string, daysAgo: number, hh: number, mm: number): RoutineDayLog {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, hh, mm);
  const dateKey = keyOf(d);
  return {
    id: `${dateKey}_${routineId}`,
    dateKey,
    routineId,
    completed: true,
    completedAt: d.getTime(),
    updatedAt: d.getTime(),
  };
}

function routine(id: string, extra: Partial<RoutineItem> = {}): RoutineItem {
  return { id, title: id, icon: 'Sun', order: 0, ...extra };
}

function plan(logs: RoutineDayLog[], settings = SETTINGS) {
  return buildRoutineReminderPlans(settings, [routine('r')], logs, NOW)[0];
}

describe('buildRoutineReminderPlans', () => {
  it('has no reminder time until the routine has 3 timed completions', () => {
    const p = plan([completion('r', 1, 7, 0), completion('r', 2, 7, 0)]);
    expect(p.samples).toBe(2);
    expect(Object.values(p.days).every((s) => s.time === null)).toBe(true);
  });

  it('uses the overall median when every completion is at a similar time', () => {
    const p = plan([completion('r', 1, 7, 0), completion('r', 2, 7, 10), completion('r', 3, 7, 5)]);
    expect(p.days[2].time).toBe('07:05');
    expect(p.days[6].time).toBe('07:05');
  });

  it('learns separate weekday and weekend times', () => {
    const logs: RoutineDayLog[] = [];
    // 8 weeks: weekdays at 07:00, weekends at 09:30
    for (let day = 1; day <= 56; day++) {
      const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - day);
      const weekend = d.getDay() === 0 || d.getDay() === 6;
      logs.push(weekend ? completion('r', day, 9, 30) : completion('r', day, 7, 0));
    }
    const p = plan(logs);
    expect(p.days[1].time).toBe('07:00');
    expect(p.days[3].time).toBe('07:00');
    // Weekend times are still shrunk slightly toward the overall 07:00 median (n / (n + 3))
    expect(p.days[0].time).toBe('09:25');
    expect(p.days[6].time).toBe('09:25');
  });

  it('shifts a single weekday toward its own habit in proportion to its samples', () => {
    const logs: RoutineDayLog[] = [];
    for (let day = 1; day <= 28; day++) {
      const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - day);
      // Wednesdays at 08:00, other days at 07:00
      logs.push(d.getDay() === 3 ? completion('r', day, 8, 0) : completion('r', day, 7, 0));
    }
    const p = plan(logs);
    expect(p.days[2].time).toBe('07:00');
    // 4 Wednesdays: 4 / (4 + 3) of the way from 07:00 to 08:00 = 07:34 -> 07:35
    expect(p.days[3].time).toBe('07:35');
  });

  it('ignores unchecked days, other routines, back-filled checks and history older than 90 days', () => {
    const backfilled = completion('r', 3, 9, 0);
    backfilled.completedAt = new Date(2026, 11, 8, 11, 0).getTime();
    const p = plan([
      completion('r', 1, 6, 0),
      completion('r', 2, 6, 5),
      { ...completion('r', 4, 6, 10), completed: false },
      completion('r', 100, 6, 0),
      completion('other', 3, 6, 0),
      backfilled,
    ]);
    expect(p.samples).toBe(2);
    expect(p.days[2].time).toBeNull();
  });

  it('marks slots muted by the user as disabled', () => {
    const logs = [completion('r', 1, 7, 0), completion('r', 2, 7, 0), completion('r', 3, 7, 0)];
    const p = plan(logs, { ...SETTINGS, disabledSlotKeys: ['2-r'] });
    expect(p.days[2]).toMatchObject({ key: '2-r', time: '07:00', enabled: false });
    expect(p.days[3].enabled).toBe(true);
  });

  it('lists only routines that are active today, in order', () => {
    const plans = buildRoutineReminderPlans(
      SETTINGS,
      [
        routine('b', { order: 1 }),
        routine('a', { order: 0 }),
        routine('gone', { order: 2, archived: true, archivedAt: NOW.getTime() - 86_400_000 }),
      ],
      [],
      NOW
    );
    expect(plans.map((p) => p.routineId)).toEqual(['a', 'b']);
  });
});

describe('buildNativeRoutineReminderState', () => {
  it('serializes per-weekday times, nulling muted and unlearned slots, with today\'s completions', () => {
    const logs = [
      completion('a', 0, 7, 0),
      completion('a', 1, 7, 0),
      completion('a', 2, 7, 0),
      completion('b', 1, 20, 0),
    ];
    const settings = { ...SETTINGS, disabledSlotKeys: ['0-a'] };
    const plans = buildRoutineReminderPlans(
      settings,
      [routine('a', { order: 0 }), routine('b', { order: 1 })],
      logs,
      NOW
    );
    const state = buildNativeRoutineReminderState(settings, plans, logs, NOW);
    expect(state.dateKey).toBe('2026-12-08');
    expect(state.completedIds).toEqual(['a']);
    expect(state.routines).toEqual([
      { id: 'a', title: 'a', times: [null, '07:00', '07:00', '07:00', '07:00', '07:00', '07:00'] },
      { id: 'b', title: 'b', times: [null, null, null, null, null, null, null] },
    ]);
  });

  it('falls back to 21:00 for an invalid summary time', () => {
    const state = buildNativeRoutineReminderState({ ...SETTINGS, summaryTime: 'x' }, [], [], NOW);
    expect(state.summaryTime).toBe('21:00');
  });
});

import { describe, expect, it } from 'vitest';
import {
  createRoutineProgressIndex,
  getCalendarDayKey,
  getRoutineDayProgress,
} from './storage';
import type { RoutineDayLog, RoutineItem } from '../types';

function build365DayRoutineDataset() {
  const baseDate = new Date(2026, 5, 15, 12, 0, 0, 0);
  const dayMs = 86_400_000;

  const routines: RoutineItem[] = [
    // Always active routine (no createdAt)
    { id: 'r-always', title: 'Always', icon: 'Circle', order: 0 },
    // Created 100 days ago (future createdAt relative to older days)
    {
      id: 'r-recent',
      title: 'Recent',
      icon: 'Circle',
      order: 1,
      createdAt: baseDate.getTime() - 100 * dayMs,
    },
    // Archived with archivedAt 180 days ago
    {
      id: 'r-archived-at',
      title: 'ArchivedAt',
      icon: 'Circle',
      order: 2,
      createdAt: baseDate.getTime() - 400 * dayMs,
      archived: true,
      archivedAt: baseDate.getTime() - 180 * dayMs,
    },
    // Archived boolean without archivedAt
    {
      id: 'r-archived-flag',
      title: 'ArchivedFlag',
      icon: 'Circle',
      order: 3,
      createdAt: baseDate.getTime() - 400 * dayMs,
      archived: true,
    },
    // Additional active routines to reach 10 total
    ...Array.from({ length: 6 }, (_, idx) => ({
      id: `r-std-${idx}`,
      title: `Std ${idx}`,
      icon: 'Circle',
      order: idx + 4,
      createdAt: baseDate.getTime() - 400 * dayMs,
    })),
  ];

  const routineLogs: RoutineDayLog[] = [];
  const dateKeys: string[] = [];

  for (let d = 0; d < 365; d++) {
    const dayDate = new Date(baseDate.getTime() - d * dayMs);
    const dateKey = getCalendarDayKey(dayDate);
    dateKeys.push(dateKey);

    for (let r = 0; r < routines.length; r++) {
      const routine = routines[r];
      const completed = (d + r) % 3 === 0;
      const ts = dayDate.getTime();
      routineLogs.push({
        id: `${dateKey}_${routine.id}`,
        dateKey,
        routineId: routine.id,
        completed,
        count: completed ? 1 : 0,
        completedAt: completed ? ts : undefined,
        updatedAt: ts,
      });
    }

    // Add an orphaned routine log for a deleted routine every 10th day
    if (d % 10 === 0) {
      routineLogs.push({
        id: `${dateKey}_deleted-routine`,
        dateKey,
        routineId: 'deleted-routine',
        completed: true,
        count: 1,
        completedAt: dayDate.getTime(),
        updatedAt: dayDate.getTime(),
      });
    }
  }

  return { routines, routineLogs, dateKeys };
}

describe('createRoutineProgressIndex', () => {
  it('matches getRoutineDayProgress for every date across 365 days including archived and future-created routines', () => {
    const { routines, routineLogs, dateKeys } = build365DayRoutineDataset();
    const index = createRoutineProgressIndex(routines, routineLogs);

    for (const dateKey of dateKeys) {
      const expected = getRoutineDayProgress(dateKey, routines, routineLogs);
      const actual = index.getDayProgress(dateKey);
      expect(actual, `mismatch on ${dateKey}`).toEqual(expected);
    }

    // Also verify a date with no routine logs at all
    expect(index.getDayProgress('2020-01-01')).toEqual(
      getRoutineDayProgress('2020-01-01', routines, routineLogs)
    );
  });

  it('handles completed logs for archived routines and deduplicates repeated entries', () => {
    const dateKey = '2026-06-15';
    const routines: RoutineItem[] = [
      { id: 'r1', title: 'Active', icon: 'Circle', order: 0 },
      { id: 'r2', title: 'Archived', icon: 'Circle', order: 1, archived: true },
      {
        id: 'r3',
        title: 'Future',
        icon: 'Circle',
        order: 2,
        createdAt: new Date(2026, 6, 1).getTime(),
      },
    ];
    const routineLogs: RoutineDayLog[] = [
      { id: '1', dateKey, routineId: 'r2', completed: true, updatedAt: 1 },
      { id: '2', dateKey, routineId: 'r2', completed: true, updatedAt: 2 },
      { id: '3', dateKey, routineId: 'r3', completed: false, updatedAt: 3 },
      { id: '4', dateKey, routineId: 'unknown', completed: true, updatedAt: 4 },
    ];

    const index = createRoutineProgressIndex(routines, routineLogs);
    const expected = getRoutineDayProgress(dateKey, routines, routineLogs);
    expect(index.getDayProgress(dateKey)).toEqual(expected);
    expect(index.getDayProgress(dateKey)).toEqual({ completed: 1, total: 2 });
  });

  it('avoids quadratic scanning across 365 days', () => {
    const { routines, routineLogs, dateKeys } = build365DayRoutineDataset();

    const start = performance.now();
    const index = createRoutineProgressIndex(routines, routineLogs);
    let totalCompleted = 0;
    for (const dateKey of dateKeys) {
      totalCompleted += index.getDayProgress(dateKey).completed;
    }
    const elapsedMs = performance.now() - start;

    expect(totalCompleted).toBeGreaterThan(0);
    // Indexed pass is O(L_r + D * R) (~1-3ms); generous threshold catches O(D^2 * R) regressions
    expect(elapsedMs).toBeLessThan(25);
  });
});

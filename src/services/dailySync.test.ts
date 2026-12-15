import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVITY_PRESETS,
  MOOD_PRESETS,
  SENSATION_PRESETS,
  WEATHER_PRESETS,
} from '../constants/presets';
import { MoodLevel, MoodLog, RoutineDayLog, RoutineItem } from '../types';
import {
  buildDailyExportPayload,
  buildSafeImageFileName,
  buildSyncIndexPayload,
  collectActiveDateKeys,
  DailyDateStats,
  DailyExportImage,
  formatLocalIsoTimestamp,
  formatLocalTimeHHmm,
  getLocalTimeZone,
  parseImageDataUrlMeta,
  syncAllDays,
  syncSpecificDates,
} from './dailySync';
import {
  getCalendarDayKey,
  getRoutineDayProgress,
  getRoutineDayProgressFromDayLogs,
  isRoutineActiveOnDate,
} from './storage';

const WEATHER_LABEL_MAP = new Map(WEATHER_PRESETS.map((p) => [p.id, p.hint]));
const SENSATION_LABEL_MAP = new Map(SENSATION_PRESETS.map((p) => [p.id, p.hint]));
const ACTIVITY_LABEL_MAP = new Map(ACTIVITY_PRESETS.map((p) => [p.id, p.hint]));

const FIXED_NOW = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();

function stripUpdatedAt(json: string): string {
  return json.replace(/"updatedAt": "[^"]*"/g, '"updatedAt": "<normalized>"');
}

/**
 * Reference baseline implementation matching the original unoptimized logic
 * to verify byte-for-byte JSON equivalence (excluding `updatedAt`).
 */
function referenceBuildDailyExportSnapshot(
  dateKey: string,
  allLogs: MoodLog[],
  routines: RoutineItem[],
  routineLogs: RoutineDayLog[]
) {
  const dayLogs = allLogs
    .filter((log) => getCalendarDayKey(new Date(log.timestamp)) === dateKey)
    .sort((a, b) => a.timestamp - b.timestamp);

  const usedImageNames = new Set<string>();
  const images: DailyExportImage[] = [];
  const moodDistribution: Record<'1' | '2' | '3' | '4' | '5', number> = {
    '1': 0,
    '2': 0,
    '3': 0,
    '4': 0,
    '5': 0,
  };

  let moodSum = 0;
  let minMood: MoodLevel | null = null;
  let maxMood: MoodLevel | null = null;

  const serializedMoodLogs = dayLogs.map((log) => {
    const distKey = String(log.mood) as '1' | '2' | '3' | '4' | '5';
    if (distKey in moodDistribution) {
      moodDistribution[distKey] += 1;
    }
    moodSum += log.mood;
    minMood = minMood === null || log.mood < minMood ? log.mood : minMood;
    maxMood = maxMood === null || log.mood > maxMood ? log.mood : maxMood;

    const imageMeta = log.imageDataUrl ? parseImageDataUrlMeta(log.imageDataUrl) : null;
    let imageObj: {
      fileName: string;
      path: string;
      relativePath: string;
      mimeType: string;
    } | null = null;

    if (log.imageDataUrl && imageMeta) {
      const fileName = buildSafeImageFileName(dateKey, log.id, imageMeta.ext, usedImageNames);
      images.push({
        fileName,
        mimeType: imageMeta.mimeType,
        dataUrl: log.imageDataUrl,
      });
      imageObj = {
        fileName,
        path: `images/${fileName}`,
        relativePath: `../images/${fileName}`,
        mimeType: imageMeta.mimeType,
      };
    }

    const trimmedNote = log.note?.trim() || null;

    return {
      id: log.id,
      timestamp: log.timestamp,
      recordedAt: formatLocalIsoTimestamp(log.timestamp),
      time: formatLocalTimeHHmm(log.timestamp),
      mood: log.mood,
      moodLabel: MOOD_PRESETS[log.mood]?.hint ?? String(log.mood),
      weather: log.weather
        ? {
            id: log.weather,
            label: WEATHER_LABEL_MAP.get(log.weather) ?? log.weather,
          }
        : null,
      sensations: (log.sensations ?? []).map((id) => ({
        id,
        label: SENSATION_LABEL_MAP.get(id) ?? id,
      })),
      activities: (log.activities ?? []).map((id) => ({
        id,
        label: ACTIVITY_LABEL_MAP.get(id) ?? id,
      })),
      note: trimmedNote,
      hasImage: imageObj !== null,
      image: imageObj,
    };
  });

  const dayRoutineLogMap = new Map<string, RoutineDayLog>();
  for (const entry of routineLogs) {
    if (entry.dateKey === dateKey) {
      dayRoutineLogMap.set(entry.routineId, entry);
    }
  }

  const exportedRoutines = [...routines]
    .filter((r) => isRoutineActiveOnDate(r, dateKey) || dayRoutineLogMap.has(r.id))
    .sort((a, b) => a.order - b.order)
    .map((r) => {
      const dayLog = dayRoutineLogMap.get(r.id);
      const completed = Boolean(dayLog?.completed);
      const count = typeof dayLog?.count === 'number' ? dayLog.count : completed ? 1 : 0;
      const comment = dayLog?.comment?.trim() || null;
      return {
        routineId: r.id,
        title: r.title,
        archived: Boolean(r.archived),
        completed,
        count,
        comment,
        completedAt:
          typeof dayLog?.completedAt === 'number'
            ? formatLocalIsoTimestamp(dayLog.completedAt)
            : null,
        updatedAt:
          typeof dayLog?.updatedAt === 'number'
            ? formatLocalIsoTimestamp(dayLog.updatedAt)
            : null,
      };
    });

  const entryCount = dayLogs.length;
  const avgMood = entryCount > 0 ? Math.round((moodSum / entryCount) * 100) / 100 : null;
  const { completed: routinesCompleted, total: routinesTotal } = getRoutineDayProgress(
    dateKey,
    routines,
    routineLogs
  );

  const summary = {
    entryCount,
    avgMood,
    minMood,
    maxMood,
    moodDistribution,
    imageCount: images.length,
    routinesCompleted,
    routinesTotal,
  };

  const stats: DailyDateStats = {
    date: dateKey,
    file: `daily/${dateKey}.json`,
    entryCount,
    avgMood,
    minMood,
    maxMood,
    imageCount: images.length,
    routinesCompleted,
    routinesTotal,
  };

  const payload = {
    schemaVersion: 1,
    date: dateKey,
    timezone: getLocalTimeZone(),
    updatedAt: formatLocalIsoTimestamp(Date.now()),
    summary,
    moodLogs: serializedMoodLogs,
    routines: exportedRoutines,
  };

  return { payload, images, stats };
}

function referenceBuildDailyExportPayload(
  dateKey: string,
  allLogs: MoodLog[],
  routines: RoutineItem[],
  routineLogs: RoutineDayLog[]
) {
  const { payload, images, stats } = referenceBuildDailyExportSnapshot(
    dateKey,
    allLogs,
    routines,
    routineLogs
  );
  return {
    dailyJson: JSON.stringify(payload, null, 2),
    images,
    stats,
  };
}

function referenceBuildSyncIndexPayload(
  allLogs: MoodLog[],
  routines: RoutineItem[],
  routineLogs: RoutineDayLog[]
): string {
  const activeDates = collectActiveDateKeys(allLogs, routineLogs);
  const dates: DailyDateStats[] = activeDates.map(
    (dateKey) => referenceBuildDailyExportSnapshot(dateKey, allLogs, routines, routineLogs).stats
  );

  const indexPayload = {
    schemaVersion: 1,
    app: 'quick-mood-tracker',
    timezone: getLocalTimeZone(),
    updatedAt: formatLocalIsoTimestamp(Date.now()),
    latestDate: dates.length > 0 ? dates[0].date : null,
    totalMoodLogs: allLogs.length,
    totalDays: dates.length,
    dates,
    routines: [...routines]
      .sort((a, b) => a.order - b.order)
      .map((r) => ({
        id: r.id,
        title: r.title,
        archived: Boolean(r.archived),
      })),
  };

  return JSON.stringify(indexPayload, null, 2);
}

function generateScalingDataset(days: number) {
  const baseDate = new Date(2025, 0, 1, 9, 0, 0, 0);
  const routines: RoutineItem[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `r-${idx + 1}`,
    title: `Routine ${idx + 1}`,
    icon: 'Sun',
    order: idx,
    createdAt: baseDate.getTime() - 86_400_000 * 30,
    archived: idx === 9,
    archivedAt: idx === 9 ? baseDate.getTime() + 86_400_000 * Math.floor(days / 2) : undefined,
  }));

  const logs: MoodLog[] = [];
  const routineLogs: RoutineDayLog[] = [];

  for (let d = 0; d < days; d++) {
    const dayStart = new Date(baseDate.getTime() + d * 86_400_000);
    const dateKey = getCalendarDayKey(dayStart);

    for (let m = 0; m < 5; m++) {
      logs.push({
        id: `log-${d}-${m}`,
        timestamp: dayStart.getTime() + m * 2 * 3_600_000,
        mood: (((d + m) % 5) + 1) as MoodLevel,
        weather: m % 2 === 0 ? 'sunny' : 'cloudy',
        sensations: ['calm'],
        activities: ['work'],
        note: m === 0 ? `Day ${d}` : undefined,
        imageDataUrl: m === 4 ? 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' : undefined,
      });
    }

    for (let r = 0; r < 10; r++) {
      const completed = (d + r) % 2 === 0;
      const updatedAt = dayStart.getTime() + (r + 1) * 600_000;
      routineLogs.push({
        id: `${dateKey}_r-${r + 1}`,
        dateKey,
        routineId: `r-${r + 1}`,
        completed,
        count: completed ? 1 : 0,
        comment: r === 0 ? `Note ${d}` : undefined,
        completedAt: completed ? updatedAt : undefined,
        updatedAt,
      });
    }
  }

  return { logs, routines, routineLogs };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe('dailySync equivalence against baseline', () => {
  it('matches baseline byte-for-byte for empty history', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const logs: MoodLog[] = [];
    const routines: RoutineItem[] = [];
    const routineLogs: RoutineDayLog[] = [];

    expect(buildSyncIndexPayload(logs, routines, routineLogs)).toBe(
      referenceBuildSyncIndexPayload(logs, routines, routineLogs)
    );

    const actualDay = buildDailyExportPayload('2026-06-15', logs, routines, routineLogs);
    const expectedDay = referenceBuildDailyExportPayload('2026-06-15', logs, routines, routineLogs);
    expect(actualDay.dailyJson).toBe(expectedDay.dailyJson);
    expect(actualDay.images).toEqual(expectedDay.images);
    expect(actualDay.stats).toEqual(expectedDay.stats);
  });

  it('matches baseline for days with only routine comments and ignores whitespace-only comments', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const routines: RoutineItem[] = [
      { id: 'r1', title: 'Walk', icon: 'Sun', order: 1, createdAt: new Date(2026, 0, 1).getTime() },
      { id: 'r2', title: 'Read', icon: 'Book', order: 0, createdAt: new Date(2026, 0, 1).getTime() },
    ];
    const routineLogs: RoutineDayLog[] = [
      {
        id: '2026-06-10_r1',
        dateKey: '2026-06-10',
        routineId: 'r1',
        completed: false,
        comment: '  Rest day, stretched instead  ',
        updatedAt: new Date(2026, 5, 10, 20, 0).getTime(),
      },
      {
        id: '2026-06-11_r1',
        dateKey: '2026-06-11',
        routineId: 'r1',
        completed: false,
        comment: '   ',
        updatedAt: new Date(2026, 5, 11, 20, 0).getTime(),
      },
    ];

    expect(collectActiveDateKeys([], routineLogs)).toEqual(['2026-06-10']);
    expect(buildSyncIndexPayload([], routines, routineLogs)).toBe(
      referenceBuildSyncIndexPayload([], routines, routineLogs)
    );

    for (const dateKey of ['2026-06-10', '2026-06-11']) {
      const actual = buildDailyExportPayload(dateKey, [], routines, routineLogs);
      const expected = referenceBuildDailyExportPayload(dateKey, [], routines, routineLogs);
      expect(actual.dailyJson).toBe(expected.dailyJson);
      expect(actual.stats).toEqual(expected.stats);
    }
  });

  it('matches baseline for archived routines with historical completions and duplicate routine logs', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const routines: RoutineItem[] = [
      {
        id: 'active',
        title: 'Active',
        icon: 'Sun',
        order: 2,
        createdAt: new Date(2026, 0, 1).getTime(),
      },
      {
        id: 'archived-with-ts',
        title: 'Archived With Timestamp',
        icon: 'Moon',
        order: 0,
        archived: true,
        createdAt: new Date(2026, 0, 1).getTime(),
        archivedAt: new Date(2026, 5, 10, 12, 0).getTime(),
      },
      {
        id: 'archived-flag-only',
        title: 'Archived Flag Only',
        icon: 'Star',
        order: 1,
        archived: true,
        createdAt: new Date(2026, 0, 1).getTime(),
      },
    ];

    const routineLogs: RoutineDayLog[] = [
      // Completed before archivedAt
      {
        id: '2026-06-05_archived-with-ts',
        dateKey: '2026-06-05',
        routineId: 'archived-with-ts',
        completed: true,
        completedAt: new Date(2026, 5, 5, 8, 0).getTime(),
        updatedAt: new Date(2026, 5, 5, 8, 0).getTime(),
      },
      // Archived flag-only routine completed historically
      {
        id: '2026-06-12_archived-flag-only',
        dateKey: '2026-06-12',
        routineId: 'archived-flag-only',
        completed: true,
        completedAt: new Date(2026, 5, 12, 9, 0).getTime(),
        updatedAt: new Date(2026, 5, 12, 9, 0).getTime(),
      },
      // Duplicate records for same (dateKey, routineId): completed=true followed by completed=false
      {
        id: '2026-06-12_active_1',
        dateKey: '2026-06-12',
        routineId: 'active',
        completed: true,
        completedAt: new Date(2026, 5, 12, 10, 0).getTime(),
        updatedAt: new Date(2026, 5, 12, 10, 0).getTime(),
      },
      {
        id: '2026-06-12_active_2',
        dateKey: '2026-06-12',
        routineId: 'active',
        completed: false,
        comment: 'unchecked later',
        updatedAt: new Date(2026, 5, 12, 11, 0).getTime(),
      },
    ];

    // Verify getRoutineDayProgress & getRoutineDayProgressFromDayLogs preserve duplicate record semantics
    const day12Logs = routineLogs.filter((r) => r.dateKey === '2026-06-12');
    expect(getRoutineDayProgress('2026-06-12', routines, routineLogs)).toEqual({
      completed: 2,
      total: 2,
    });
    expect(getRoutineDayProgressFromDayLogs('2026-06-12', routines, day12Logs)).toEqual({
      completed: 2,
      total: 2,
    });

    expect(buildSyncIndexPayload([], routines, routineLogs)).toBe(
      referenceBuildSyncIndexPayload([], routines, routineLogs)
    );

    for (const dateKey of ['2026-06-05', '2026-06-12']) {
      const actual = buildDailyExportPayload(dateKey, [], routines, routineLogs);
      const expected = referenceBuildDailyExportPayload(dateKey, [], routines, routineLogs);
      expect(actual.dailyJson).toBe(expected.dailyJson);
      expect(actual.stats).toEqual(expected.stats);
    }
  });

  it('matches baseline for valid/invalid image data URLs and unsorted multi-day mood logs', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const routines: RoutineItem[] = [
      { id: 'r1', title: 'Stretch', icon: 'Sun', order: 0 },
    ];
    const logs: MoodLog[] = [
      // Unsorted timestamps on 2026-06-14
      {
        id: 'log/dup!',
        timestamp: new Date(2026, 5, 14, 18, 30).getTime(),
        mood: 4,
        weather: 'sunny',
        sensations: ['calm'],
        activities: ['work'],
        note: '  Evening  ',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
      {
        id: 'log dup?',
        timestamp: new Date(2026, 5, 14, 8, 15).getTime(),
        mood: 2,
        sensations: [],
        activities: [],
        imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      },
      {
        id: 'log-invalid-mime',
        timestamp: new Date(2026, 5, 14, 12, 0).getTime(),
        mood: 5,
        sensations: [],
        activities: [],
        imageDataUrl: 'data:image/bmp;base64,Qk0=',
      },
      {
        id: 'log-invalid-url',
        timestamp: new Date(2026, 5, 14, 14, 0).getTime(),
        mood: 3,
        sensations: [],
        activities: [],
        imageDataUrl: 'https://example.com/photo.jpg',
      },
      // Another day for avgMood rounding: (1 + 2 + 5) / 3 = 2.6666... -> 2.67
      {
        id: 'd1-a',
        timestamp: new Date(2026, 5, 12, 9, 0).getTime(),
        mood: 1,
        sensations: [],
        activities: [],
        imageDataUrl: 'data:image/webp;base64,UklGRg==',
      },
      {
        id: 'd1-b',
        timestamp: new Date(2026, 5, 12, 13, 0).getTime(),
        mood: 2,
        sensations: [],
        activities: [],
        imageDataUrl: 'data:text/plain;base64,SGVsbG8=',
      },
      {
        id: 'd1-c',
        timestamp: new Date(2026, 5, 12, 21, 0).getTime(),
        mood: 5,
        sensations: [],
        activities: [],
        imageDataUrl: '  data:image/svg+xml;utf8,<svg/>  ',
      },
    ];

    expect(buildSyncIndexPayload(logs, routines, [])).toBe(
      referenceBuildSyncIndexPayload(logs, routines, [])
    );

    const parsedIndex = JSON.parse(buildSyncIndexPayload(logs, routines, []));
    expect(parsedIndex.dates.map((d: DailyDateStats) => d.date)).toEqual([
      '2026-06-14',
      '2026-06-12',
    ]);
    expect(parsedIndex.dates[0].imageCount).toBe(2);
    expect(parsedIndex.dates[1].imageCount).toBe(2);
    expect(parsedIndex.dates[1].avgMood).toBe(2.67);

    for (const dateKey of ['2026-06-14', '2026-06-12']) {
      const actual = buildDailyExportPayload(dateKey, logs, routines, []);
      const expected = referenceBuildDailyExportPayload(dateKey, logs, routines, []);
      expect(actual.dailyJson).toBe(expected.dailyJson);
      expect(actual.images).toEqual(expected.images);
      expect(actual.stats).toEqual(expected.stats);
    }
  });

  it('produces identical daily and index JSON through syncAllDays and syncSpecificDates batch paths', async () => {
    const { logs, routines, routineLogs } = generateScalingDataset(7);
    const writtenDays = new Map<string, string>();
    let writtenIndex = '';

    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const mockWindow = {
      addEventListener(type: string, fn: (event: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      setTimeout,
      clearTimeout,
      AndroidBridge: {
        getDailySyncStatus: () =>
          JSON.stringify({
            supported: true,
            configured: true,
            hasPermission: true,
            label: 'TestSync',
            lastSyncedAt: 0,
            lastError: null,
          }),
        syncDayToFolder: (requestId: string, dateKey: string, dailyJson: string) => {
          writtenDays.set(dateKey, dailyJson);
          const event = { detail: { requestId, kind: 'day', ok: true, dateKey } };
          for (const fn of Array.from(listeners.get('moodtracker:sync-result') ?? [])) {
            fn(event);
          }
          return true;
        },
        writeSyncIndexToFolder: (requestId: string, indexJson: string) => {
          writtenIndex = indexJson;
          const event = { detail: { requestId, kind: 'index', ok: true } };
          for (const fn of Array.from(listeners.get('moodtracker:sync-result') ?? [])) {
            fn(event);
          }
          return true;
        },
      },
    };
    (globalThis as unknown as { window: unknown }).window = mockWindow;

    const allResult = await syncAllDays(logs, routines, routineLogs);
    expect(allResult.ok).toBe(true);
    expect(allResult.syncedDates).toHaveLength(7);

    const expectedIndex = referenceBuildSyncIndexPayload(logs, routines, routineLogs);
    expect(stripUpdatedAt(writtenIndex)).toBe(stripUpdatedAt(expectedIndex));

    for (const [dateKey, dailyJson] of writtenDays.entries()) {
      const expectedDay = referenceBuildDailyExportPayload(dateKey, logs, routines, routineLogs);
      expect(stripUpdatedAt(dailyJson)).toBe(stripUpdatedAt(expectedDay.dailyJson));
    }

    // Also test syncSpecificDates with an inactive date key (no logs) + an active date key
    writtenDays.clear();
    writtenIndex = '';
    const targetDates = [allResult.syncedDates[0], '2024-01-01'];
    const specificResult = await syncSpecificDates(targetDates, logs, routines, routineLogs);
    expect(specificResult.ok).toBe(true);
    expect(specificResult.syncedDates).toEqual(targetDates);
    expect(stripUpdatedAt(writtenIndex)).toBe(stripUpdatedAt(expectedIndex));
    for (const dateKey of targetDates) {
      const expectedDay = referenceBuildDailyExportPayload(dateKey, logs, routines, routineLogs);
      expect(stripUpdatedAt(writtenDays.get(dateKey) ?? '')).toBe(
        stripUpdatedAt(expectedDay.dailyJson)
      );
    }
  });
});

describe('dailySync scaling regression', () => {
  it('scales linearly rather than quadratically between 90 days and 365 days', () => {
    const dataset90 = generateScalingDataset(90);
    const dataset365 = generateScalingDataset(365);

    // Warmup JIT
    buildSyncIndexPayload(dataset90.logs, dataset90.routines, dataset90.routineLogs);
    buildSyncIndexPayload(dataset365.logs, dataset365.routines, dataset365.routineLogs);

    const runs90 = 15;
    const t0 = performance.now();
    for (let i = 0; i < runs90; i++) {
      buildSyncIndexPayload(dataset90.logs, dataset90.routines, dataset90.routineLogs);
    }
    const avg90Ms = (performance.now() - t0) / runs90;

    const runs365 = 5;
    const t1 = performance.now();
    for (let i = 0; i < runs365; i++) {
      buildSyncIndexPayload(dataset365.logs, dataset365.routines, dataset365.routineLogs);
    }
    const avg365Ms = (performance.now() - t1) / runs365;

    // Input ratio is 365/90 = 4.06x.
    // Linear growth yields ~3x-5x; quadratic growth yields ~16x (or >9x).
    const ratio = avg365Ms / Math.max(avg90Ms, 0.1);
    expect(avg365Ms).toBeLessThan(100);
    expect(ratio).toBeLessThan(8);
  });
});

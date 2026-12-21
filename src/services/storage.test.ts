import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRoutineProgressIndex,
  getAllLogs,
  getAllRoutineLogs,
  getAllRoutines,
  getCalendarDayKey,
  getRoutineDayProgress,
  importMoodistoryCsvOrJson,
  saveLog,
} from './storage';
import { MoodLog, RoutineDayLog, RoutineItem } from '../types';

interface MockDbInstance {
  objectStoreNames: { contains: (name: string) => boolean };
  createObjectStore: (name: string) => { createIndex: () => void };
  close: ReturnType<typeof vi.fn>;
  onclose: (() => void) | null;
  onversionchange: (() => void) | null;
  transaction: (storeName: string, mode?: IDBTransactionMode) => MockTransaction;
}

interface MockTransaction {
  oncomplete: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  error: Error | null;
  objectStore: (name: string) => {
    put: (item: { id: string }) => Record<string, never>;
    delete: (id: string) => Record<string, never>;
    clear: () => Record<string, never>;
    getAll: () => {
      result: unknown[];
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
    };
  };
}

interface MockEnvironment {
  stores: Record<string, Map<string, unknown>>;
  localStorageMap: Map<string, string>;
  setItemSpy: ReturnType<typeof vi.fn>;
  syncWidgetStateSpy: ReturnType<typeof vi.fn>;
  syncRoutineWidgetSpy: ReturnType<typeof vi.fn>;
  openCalls: number;
  readwriteTxByStore: Record<string, number>;
  readwriteTxTotal: number;
  readonlyTxTotal: number;
  putCalls: number;
  getAllCalls: number;
  getAllScannedRecords: number;
  openShouldFail: boolean;
  openDatabases: MockDbInstance[];
  closeAllConnections: () => void;
}

function createMockEnvironment(): MockEnvironment {
  const stores: Record<string, Map<string, unknown>> = {
    logs: new Map(),
    routines: new Map(),
    routine_logs: new Map(),
  };

  const localStorageMap = new Map<string, string>();
  const setItemSpy = vi.fn((key: string, value: string) => {
    localStorageMap.set(key, String(value));
  });

  const mockLocalStorage = {
    getItem: vi.fn((key: string) => (localStorageMap.has(key) ? localStorageMap.get(key)! : null)),
    setItem: setItemSpy,
    removeItem: vi.fn((key: string) => {
      localStorageMap.delete(key);
    }),
    clear: vi.fn(() => {
      localStorageMap.clear();
    }),
  };

  const syncWidgetStateSpy = vi.fn();
  const syncRoutineWidgetSpy = vi.fn();

  const env: MockEnvironment = {
    stores,
    localStorageMap,
    setItemSpy,
    syncWidgetStateSpy,
    syncRoutineWidgetSpy,
    openCalls: 0,
    readwriteTxByStore: {},
    readwriteTxTotal: 0,
    readonlyTxTotal: 0,
    putCalls: 0,
    getAllCalls: 0,
    getAllScannedRecords: 0,
    openShouldFail: false,
    openDatabases: [],
    closeAllConnections() {
      for (const db of env.openDatabases) {
        if (typeof db.onclose === 'function') {
          db.onclose();
        }
      }
      env.openDatabases = [];
    },
  };

  const mockIndexedDB = {
    open: vi.fn(() => {
      env.openCalls++;
      const req: {
        result: MockDbInstance | null;
        error: Error | null;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };

      if (env.openShouldFail) {
        req.error = new Error('IndexedDB unavailable');
        queueMicrotask(() => {
          if (typeof req.onerror === 'function') req.onerror();
        });
        return req;
      }

      const db: MockDbInstance = {
        objectStoreNames: {
          contains: (name: string) => Object.prototype.hasOwnProperty.call(stores, name),
        },
        createObjectStore(name: string) {
          if (!stores[name]) stores[name] = new Map();
          return { createIndex: () => {} };
        },
        close: vi.fn(),
        onclose: null,
        onversionchange: null,
        transaction(storeName: string, mode: IDBTransactionMode = 'readonly') {
          if (mode === 'readwrite') {
            env.readwriteTxTotal++;
            env.readwriteTxByStore[storeName] = (env.readwriteTxByStore[storeName] || 0) + 1;
          } else {
            env.readonlyTxTotal++;
          }

          let completeScheduled = false;
          const scheduleComplete = (tx: MockTransaction) => {
            if (!completeScheduled) {
              completeScheduled = true;
              queueMicrotask(() => {
                if (typeof tx.oncomplete === 'function') tx.oncomplete();
              });
            }
          };

          const tx: MockTransaction = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore(name: string) {
              const map = stores[name] || (stores[name] = new Map());
              return {
                put(item: { id: string }) {
                  env.putCalls++;
                  map.set(item.id, item);
                  scheduleComplete(tx);
                  return {};
                },
                delete(id: string) {
                  map.delete(id);
                  scheduleComplete(tx);
                  return {};
                },
                clear() {
                  map.clear();
                  scheduleComplete(tx);
                  return {};
                },
                getAll() {
                  env.getAllCalls++;
                  const values = Array.from(map.values());
                  env.getAllScannedRecords += values.length;
                  const getReq = {
                    result: values,
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                  };
                  queueMicrotask(() => {
                    if (typeof getReq.onsuccess === 'function') getReq.onsuccess();
                  });
                  return getReq;
                },
              };
            },
          };
          return tx;
        },
      };

      req.result = db;
      env.openDatabases.push(db);
      queueMicrotask(() => {
        if (typeof req.onsuccess === 'function') req.onsuccess();
      });
      return req;
    }),
  };

  vi.stubGlobal('indexedDB', mockIndexedDB);
  vi.stubGlobal('localStorage', mockLocalStorage);
  vi.stubGlobal('window', {
    AndroidBridge: {
      syncWidgetState: syncWidgetStateSpy,
      syncRoutineWidget: syncRoutineWidgetSpy,
      syncWidgetNudge: vi.fn(),
    },
  });

  return env;
}

describe('storage openDB caching and batch import', () => {
  let env: MockEnvironment;

  beforeEach(() => {
    env = createMockEnvironment();
  });

  afterEach(() => {
    env.closeAllConnections();
    vi.unstubAllGlobals();
  });

  describe('openDB caching and invalidation', () => {
    it('reuses one IndexedDB connection across concurrent and sequential calls', async () => {
      await Promise.all([getAllLogs(), getAllRoutines(), getAllRoutineLogs()]);
      await saveLog({
        id: 'log-1',
        timestamp: 1_700_000_000_000,
        mood: 4,
        sensations: [],
        activities: [],
      });
      await getAllLogs();

      expect(env.openCalls).toBe(1);
    });

    it('invalidates cached connection on db.onclose', async () => {
      await getAllLogs();
      expect(env.openCalls).toBe(1);

      const firstDb = env.openDatabases[0];
      expect(typeof firstDb.onclose).toBe('function');
      firstDb.onclose?.();

      await getAllLogs();
      expect(env.openCalls).toBe(2);
    });

    it('closes db and invalidates cached connection on db.onversionchange', async () => {
      await getAllLogs();
      expect(env.openCalls).toBe(1);

      const firstDb = env.openDatabases[0];
      expect(typeof firstDb.onversionchange).toBe('function');
      firstDb.onversionchange?.();

      expect(firstDb.close).toHaveBeenCalledTimes(1);

      await getAllLogs();
      expect(env.openCalls).toBe(2);
    });

    it('clears cached promise on indexedDB.open error so subsequent calls retry', async () => {
      env.openShouldFail = true;
      const fallbackLogs = await getAllLogs();
      expect(fallbackLogs).toEqual([]);
      expect(env.openCalls).toBe(1);

      env.openShouldFail = false;
      await saveLog({
        id: 'recovered-1',
        timestamp: 1_700_000_001_000,
        mood: 5,
        sensations: [],
        activities: [],
      });
      expect(env.openCalls).toBe(2);
      expect(env.stores.logs.has('recovered-1')).toBe(true);
    });
  });

  describe('importMoodistoryCsvOrJson formats', () => {
    it('imports native backup JSON with routines, routineLogs, and logs without clearing existing records', async () => {
      env.stores.logs.set('existing-log', {
        id: 'existing-log',
        timestamp: 1_700_000_000_000,
        mood: 3,
        sensations: [],
        activities: [],
      });
      env.stores.routines.set('existing-routine', {
        id: 'existing-routine',
        title: 'Existing',
        icon: 'Sun',
        order: 0,
      });

      const backup = {
        routines: [
          { id: 'r-1', title: 'Stretch', order: 1 },
          { id: 'existing-routine', title: 'Updated Existing', icon: 'Moon', order: 0 },
          { id: 123, title: 'Invalid' },
        ],
        routineLogs: [
          { dateKey: '2026-12-14', routineId: 'r-1', completed: true, updatedAt: 1_700_000_005_000 },
        ],
        logs: [
          { id: 'l-1', timestamp: 1_700_000_010_000, mood: 7, note: 'clamped high' },
          { timestamp: 1_700_000_020_000, mood: 0, sensations: ['tired'], activities: ['work'] },
        ],
      };

      const count = await importMoodistoryCsvOrJson(JSON.stringify(backup));
      expect(count).toBe(2);

      const logs = await getAllLogs();
      expect(logs).toHaveLength(3);
      expect(logs.find((l) => l.id === 'existing-log')).toBeDefined();
      expect(logs.find((l) => l.id === 'l-1')?.mood).toBe(5);
      expect(logs.find((l) => l.id === 'import-1700000020000-1')?.mood).toBe(1);

      const routines = await getAllRoutines();
      expect(routines).toHaveLength(2);
      expect(routines.find((r) => r.id === 'existing-routine')?.title).toBe('Updated Existing');
      expect(routines.find((r) => r.id === 'r-1')).toMatchObject({
        icon: 'Circle',
        targetCount: 1,
        archived: false,
      });

      const routineLogs = await getAllRoutineLogs();
      expect(routineLogs).toHaveLength(1);
      expect(routineLogs[0]).toMatchObject({
        id: '2026-12-14_r-1',
        completed: true,
        count: 1,
      });
    });

    it('imports native log array format and overwrites duplicate IDs in place', async () => {
      env.stores.logs.set('dup-1', {
        id: 'dup-1',
        timestamp: 1_700_000_000_000,
        mood: 2,
        sensations: [],
        activities: [],
        note: 'old',
      });
      env.stores.logs.set('keep-1', {
        id: 'keep-1',
        timestamp: 1_700_000_000_500,
        mood: 4,
        sensations: [],
        activities: [],
      });

      const payload = [
        { id: 'dup-1', timestamp: 1_700_000_000_000, mood: 4.6, note: 'new' },
        { timestamp: 1_700_000_002_000, mood: 3, weather: 'sunny' },
      ];

      const count = await importMoodistoryCsvOrJson(JSON.stringify(payload));
      expect(count).toBe(2);

      const logs = await getAllLogs();
      expect(logs).toHaveLength(3);
      expect(logs.find((l) => l.id === 'dup-1')).toMatchObject({ mood: 5, note: 'new' });
      expect(logs.find((l) => l.id === 'keep-1')).toBeDefined();
      expect(logs.find((l) => l.id === 'import-1700000002000-1')?.weather).toBe('sunny');
    });

    it('imports Moodistory JSON export with UTC-to-JST offset and event/note mapping', async () => {
      const rawDate = Date.UTC(2026, 5, 10, 18, 0, 0);
      const expectedTs = rawDate - 9 * 60 * 60 * 1000;
      const payload = [
        {
          date: rawDate,
          mood: 4,
          events: [{ name: 'コーヒー' }, { name: '運動' }],
          notes: '晴れて気持ちいい お腹すいた',
        },
      ];

      const count = await importMoodistoryCsvOrJson(JSON.stringify(payload));
      expect(count).toBe(1);

      const logs = await getAllLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        id: `moodistory-v2-${expectedTs}-0`,
        timestamp: expectedTs,
        mood: 4,
        weather: 'sunny',
        note: '晴れて気持ちいい お腹すいた',
      });
      expect(logs[0].sensations).toEqual(expect.arrayContaining(['relaxed', 'hungry']));
      expect(logs[0].activities).toEqual(expect.arrayContaining(['exercise']));
    });

    it('imports Moodistory CSV format with header skipping, quoted fields, and trailing # stripping', async () => {
      const csv = [
        'date,mood,events,notesAndThoughts,locationName,locationLatitude,locationLongitude,hasImage',
        '2026-06-10 09:30:00,5,"朝食,コーヒー","雨で眠い#",,,,false',
        'invalid-date,3,運動,skip me',
        '2026-06-10 12:00:00,1,お風呂,疲れた',
      ].join('\n');

      const count = await importMoodistoryCsvOrJson(csv);
      expect(count).toBe(2);

      const logs = await getAllLogs();
      expect(logs).toHaveLength(2);

      const ts1 = new Date('2026-06-10T09:30:00').getTime();
      const log1 = logs.find((l) => l.id === `moodistory-${ts1}-1`);
      expect(log1).toBeDefined();
      expect(log1).toMatchObject({
        timestamp: ts1,
        mood: 5,
        weather: 'rainy',
        note: '雨で眠い',
      });
      expect(log1?.sensations).toEqual(expect.arrayContaining(['relaxed', 'sleepy']));
      expect(log1?.activities).toEqual(expect.arrayContaining(['meal']));

      const ts2 = new Date('2026-06-10T12:00:00').getTime();
      const log2 = logs.find((l) => l.id === `moodistory-${ts2}-3`);
      expect(log2).toBeDefined();
      expect(log2).toMatchObject({
        timestamp: ts2,
        mood: 1,
        note: '疲れた',
      });
      expect(log2?.sensations).toEqual(expect.arrayContaining(['tired']));
      expect(log2?.activities).toEqual(expect.arrayContaining(['bath']));
    });

    it('maps 雪 in Moodistory notes to snowy, over 雨 and くもり but under 晴', async () => {
      const csv = [
        'date,mood,events,notesAndThoughts',
        '2026-12-20 09:00:00,3,,雪が降ってきた',
        '2026-12-20 12:00:00,3,,雨から雪に変わった',
        '2026-12-20 15:00:00,3,,どんより天気で雪',
        '2026-12-20 18:00:00,3,,雪が止んで晴れた',
      ].join('\n');

      const count = await importMoodistoryCsvOrJson(csv);
      expect(count).toBe(4);

      const logs = await getAllLogs();
      const weatherAt = (time: string) =>
        logs.find((l) => l.timestamp === new Date(`2026-12-20T${time}`).getTime())?.weather;
      expect(weatherAt('09:00:00')).toBe('snowy');
      expect(weatherAt('12:00:00')).toBe('snowy');
      expect(weatherAt('15:00:00')).toBe('snowy');
      expect(weatherAt('18:00:00')).toBe('sunny');
    });
  });

  describe('localStorage fallback batching', () => {
    it('merges into fallback_mood_logs, fallback_routines, and fallback_routine_logs in one setItem per store', async () => {
      env.openShouldFail = true;

      const existingLogs: MoodLog[] = [
        {
          id: 'old-log',
          timestamp: 1_700_000_000_000,
          mood: 3,
          sensations: [],
          activities: [],
        },
        {
          id: 'override-log',
          timestamp: 1_700_000_001_000,
          mood: 2,
          sensations: [],
          activities: [],
          note: 'before',
        },
      ];
      const existingRoutines: RoutineItem[] = [
        { id: 'r-existing', title: 'Existing', icon: 'Sun', order: 0 },
      ];
      const existingRoutineLogs: RoutineDayLog[] = [
        {
          id: '2026-12-13_r-existing',
          dateKey: '2026-12-13',
          routineId: 'r-existing',
          completed: true,
          updatedAt: 1_700_000_000_000,
        },
      ];

      env.localStorageMap.set('fallback_mood_logs', JSON.stringify(existingLogs));
      env.localStorageMap.set('fallback_routines', JSON.stringify(existingRoutines));
      env.localStorageMap.set('fallback_routine_logs', JSON.stringify(existingRoutineLogs));
      env.setItemSpy.mockClear();

      const backup = {
        routines: [
          { id: 'r-new-1', title: 'Walk', order: 1 },
          { id: 'r-new-2', title: 'Read', order: 2 },
        ],
        routineLogs: [
          { dateKey: '2026-12-14', routineId: 'r-new-1', completed: true, updatedAt: 1_700_000_010_000 },
          { dateKey: '2026-12-14', routineId: 'r-new-2', completed: false, updatedAt: 1_700_000_010_000 },
        ],
        logs: [
          { id: 'override-log', timestamp: 1_700_000_001_000, mood: 5, note: 'after' },
          { id: 'new-log-1', timestamp: 1_700_000_020_000, mood: 4 },
          { id: 'new-log-2', timestamp: 1_700_000_030_000, mood: 5 },
        ],
      };

      const count = await importMoodistoryCsvOrJson(JSON.stringify(backup));
      expect(count).toBe(3);

      const fallbackWrites = (key: string) =>
        env.setItemSpy.mock.calls.filter(([k]) => k === key).length;
      expect(fallbackWrites('fallback_mood_logs')).toBe(1);
      expect(fallbackWrites('fallback_routines')).toBe(1);
      expect(fallbackWrites('fallback_routine_logs')).toBe(1);

      const savedLogs: MoodLog[] = JSON.parse(env.localStorageMap.get('fallback_mood_logs')!);
      expect(savedLogs).toHaveLength(4);
      expect(savedLogs[0].id).toBe('new-log-2');
      expect(savedLogs.find((l) => l.id === 'override-log')).toMatchObject({
        mood: 5,
        note: 'after',
      });
      expect(savedLogs.find((l) => l.id === 'old-log')).toBeDefined();

      const savedRoutines: RoutineItem[] = JSON.parse(env.localStorageMap.get('fallback_routines')!);
      expect(savedRoutines).toHaveLength(3);

      const savedRoutineLogs: RoutineDayLog[] = JSON.parse(
        env.localStorageMap.get('fallback_routine_logs')!
      );
      expect(savedRoutineLogs).toHaveLength(3);

      expect(env.syncWidgetStateSpy).toHaveBeenCalledTimes(1);
      expect(env.syncRoutineWidgetSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('bulk import performance regression tests', () => {
    it('imports 500 Moodistory JSON entries with <=1 open, 1 readwrite tx, <=1 getAll scan, and 1 widget sync', async () => {
      const baseTs = Date.UTC(2026, 0, 1, 9, 0, 0);
      const fixture = Array.from({ length: 500 }, (_, i) => ({
        date: baseTs + i * 3600 * 1000,
        mood: (i % 5) + 1,
        events: [{ name: i % 2 === 0 ? 'コーヒー' : '運動' }],
        notes: i % 3 === 0 ? '晴れ' : '',
      }));

      const count = await importMoodistoryCsvOrJson(JSON.stringify(fixture));

      expect(count).toBe(500);
      expect(env.stores.logs.size).toBe(500);
      expect(env.openCalls).toBeLessThanOrEqual(1);
      expect(env.readwriteTxTotal).toBe(1);
      expect(env.getAllCalls).toBeLessThanOrEqual(1);
      expect(env.syncWidgetStateSpy).toHaveBeenCalledTimes(1);
    });

    it('imports a native backup with routines, routineLogs, and logs using at most 1 readwrite tx per store and 1 bridge call per widget', async () => {
      const backup = {
        routines: Array.from({ length: 10 }, (_, i) => ({
          id: `r-${i}`,
          title: `Routine ${i}`,
          order: i,
        })),
        routineLogs: Array.from({ length: 20 }, (_, i) => ({
          dateKey: '2026-12-14',
          routineId: `r-${i % 10}`,
          completed: true,
          updatedAt: 1_700_000_000_000 + i * 1000,
        })),
        logs: Array.from({ length: 50 }, (_, i) => ({
          id: `log-${i}`,
          timestamp: 1_700_000_000_000 + i * 60_000,
          mood: (i % 5) + 1,
        })),
      };

      const count = await importMoodistoryCsvOrJson(JSON.stringify(backup));

      expect(count).toBe(50);
      expect(env.openCalls).toBeLessThanOrEqual(1);
      expect(env.readwriteTxByStore.routines).toBe(1);
      expect(env.readwriteTxByStore.routine_logs).toBe(1);
      expect(env.readwriteTxByStore.logs).toBe(1);
      expect(env.readwriteTxTotal).toBe(3);
      expect(env.syncWidgetStateSpy).toHaveBeenCalledTimes(1);
      expect(env.syncRoutineWidgetSpy).toHaveBeenCalledTimes(1);
    });
  });
});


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

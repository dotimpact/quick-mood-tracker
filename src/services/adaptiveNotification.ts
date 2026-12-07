import {
  AppSettings,
  HybridNotificationConfig,
  MealAnchorTimes,
  MoodLog,
  NotificationAnchorKind,
  ScheduledNotificationSlot,
  TimeWindow,
  WeekdayIndex,
  WeeklyNotificationPlan,
} from '../types';

export const WEEKDAY_ORDER: WeekdayIndex[] = [1, 2, 3, 4, 5, 6, 0];

export const WEEKDAY_LABELS: Record<WeekdayIndex, string> = {
  0: '日',
  1: '月',
  2: '火',
  3: '水',
  4: '木',
  5: '金',
  6: '土',
};

export const DEFAULT_HYBRID_NOTIFICATION: HybridNotificationConfig = {
  intervalMinutes: 120,
  adaptiveEnabled: true,
  adaptiveMeals: false,
  includeMeals: true,
  weekdayMeals: {
    breakfast: '08:15',
    lunch: '13:00',
    dinner: '18:45',
  },
  weekendMeals: {
    breakfast: '08:45',
    lunch: '13:00',
    dinner: '18:15',
  },
  weekdayWindow: {
    start: '06:30',
    end: '22:00',
  },
  weekendWindow: {
    start: '08:30',
    end: '21:30',
  },
  quietHours: {
    enabled: true,
    start: '23:00',
    end: '05:30',
  },
  cooldownEnabled: true,
  cooldownMinutes: 0, // Auto: 40% of intervalMinutes clamped to 20..45
  disabledSlotKeys: [],
};

const DAY_MS = 24 * 60 * 60 * 1000;
export const LOOKBACK_DAYS = 90;
const HALF_LIFE_DAYS = 28;
const SPARSE_EVIDENCE_THRESHOLD = 1.2;

interface ParsedLogPoint {
  timestamp: number;
  dateKey: string;
  weekday: WeekdayIndex;
  isWeekend: boolean;
  minutes: number;
  weight: number;
  activities: string[];
}

export interface WeightedValue {
  value: number;
  weight: number;
}

/** Recency weight shared by mood and routine learning: halves every HALF_LIFE_DAYS. */
export function recencyWeight(timestamp: number, nowMs: number): number {
  const ageDays = Math.max(0, (nowMs - timestamp) / DAY_MS);
  return Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

export function isWeekendDay(weekday: WeekdayIndex): boolean {
  return weekday === 0 || weekday === 6;
}

export function parseClockToMinutes(clock: string, fallbackMinutes: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(clock.trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}

export function formatMinutesToClock(rawMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(rawMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function roundToFiveMinutes(minutes: number): number {
  return Math.max(0, Math.min(23 * 60 + 55, Math.round(minutes / 5) * 5));
}

export function resolveCooldownMinutes(config: HybridNotificationConfig): number {
  if (!config.cooldownEnabled) return 0;
  if (config.cooldownMinutes > 0) {
    return Math.max(5, Math.min(180, Math.round(config.cooldownMinutes)));
  }
  const interval = Math.max(30, config.intervalMinutes || 120);
  return Math.min(45, Math.max(20, Math.round(interval * 0.4)));
}

export function isInQuietHours(
  minutes: number,
  quiet: HybridNotificationConfig['quietHours']
): boolean {
  if (!quiet.enabled) return false;
  const start = parseClockToMinutes(quiet.start, 23 * 60);
  const end = parseClockToMinutes(quiet.end, 5 * 60 + 30);
  if (start === end) return false;
  if (start < end) {
    return minutes >= start && minutes < end;
  }
  // Overnight quiet hours e.g. 23:00 .. 05:30
  return minutes >= start || minutes < end;
}

export function weightedMedian(items: WeightedValue[]): number | null {
  if (items.length === 0) return null;
  const sorted = [...items]
    .filter((i) => Number.isFinite(i.value) && i.weight > 0)
    .sort((a, b) => a.value - b.value);
  if (sorted.length === 0) return null;
  const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
  const half = totalWeight / 2;
  let acc = 0;
  for (const item of sorted) {
    acc += item.weight;
    if (acc >= half) return item.value;
  }
  return sorted[sorted.length - 1].value;
}

function getLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

function preprocessLogs(logs: MoodLog[], nowMs: number): {
  points: ParsedLogPoint[];
  fullDays: Map<string, ParsedLogPoint[]>;
} {
  const cutoff = nowMs - LOOKBACK_DAYS * DAY_MS;
  const points: ParsedLogPoint[] = [];

  for (const log of logs) {
    if (!log || typeof log.timestamp !== 'number' || !Number.isFinite(log.timestamp)) continue;
    if (log.timestamp < cutoff || log.timestamp > nowMs + DAY_MS) continue;
    const date = new Date(log.timestamp);
    const weekday = date.getDay() as WeekdayIndex;
    const weight = recencyWeight(log.timestamp, nowMs);
    points.push({
      timestamp: log.timestamp,
      dateKey: getLocalDateKey(date),
      weekday,
      isWeekend: isWeekendDay(weekday),
      minutes: date.getHours() * 60 + date.getMinutes(),
      weight,
      activities: Array.isArray(log.activities) ? log.activities : [],
    });
  }

  const byDay = new Map<string, ParsedLogPoint[]>();
  for (const pt of points) {
    const arr = byDay.get(pt.dateKey);
    if (arr) arr.push(pt);
    else byDay.set(pt.dateKey, [pt]);
  }

  // Only treat days with >= 2 logs as complete rhythm days for start/end window inference
  const fullDays = new Map<string, ParsedLogPoint[]>();
  for (const [dateKey, arr] of byDay.entries()) {
    if (arr.length >= 2) {
      arr.sort((a, b) => a.minutes - b.minutes);
      fullDays.set(dateKey, arr);
    }
  }

  return { points, fullDays };
}

function buildWeekdayDensitySamples(
  weekday: WeekdayIndex,
  fullDays: Map<string, ParsedLogPoint[]>
): {
  normalizedSamples: WeightedValue[];
  rawLocalPoints: ParsedLogPoint[];
  learnedDays: number;
} {
  const weekend = isWeekendDay(weekday);
  const dowPoints: ParsedLogPoint[] = [];
  const groupPoints: ParsedLogPoint[] = [];
  let learnedDays = 0;

  for (const dayLogs of fullDays.values()) {
    const first = dayLogs[0];
    if (!first) continue;
    if (first.weekday === weekday) {
      learnedDays += 1;
      dowPoints.push(...dayLogs);
    }
    if (first.isWeekend === weekend) {
      groupPoints.push(...dayLogs);
    }
  }

  // Hierarchical shrinkage: blend weekday-specific density with weekday/weekend group density
  const alpha = learnedDays / (learnedDays + 3);
  const normalizedSamples: WeightedValue[] = [];

  const dowWeightSum = dowPoints.reduce((s, p) => s + p.weight, 0);
  if (dowWeightSum > 0 && alpha > 0) {
    for (const p of dowPoints) {
      normalizedSamples.push({
        value: p.minutes,
        weight: (alpha * p.weight) / dowWeightSum,
      });
    }
  }

  const groupWeightSum = groupPoints.reduce((s, p) => s + p.weight, 0);
  if (groupWeightSum > 0 && 1 - alpha > 0) {
    for (const p of groupPoints) {
      normalizedSamples.push({
        value: p.minutes,
        weight: ((1 - alpha) * p.weight) / groupWeightSum,
      });
    }
  }

  return {
    normalizedSamples,
    rawLocalPoints: groupPoints,
    learnedDays,
  };
}

function kdeScore(minutes: number, samples: WeightedValue[], sigma = 25): number {
  if (samples.length === 0) return 0;
  let score = 0;
  for (const s of samples) {
    const diff = (minutes - s.value) / sigma;
    score += s.weight * Math.exp(-0.5 * diff * diff);
  }
  return score;
}

/**
 * Counts effective historical observations near a candidate time to distinguish
 * well-observed zones from sparse ("unadjusted") zones where we should keep base spacing.
 */
function localObservationEvidence(
  minutes: number,
  weekday: WeekdayIndex,
  groupPoints: ParsedLogPoint[]
): number {
  let evidence = 0;
  for (const p of groupPoints) {
    const dist = Math.abs(p.minutes - minutes);
    if (dist > 45) continue;
    const kernel = Math.exp(-0.5 * (dist / 25) * (dist / 25));
    const dowBoost = p.weekday === weekday ? 1.25 : 0.45;
    evidence += p.weight * kernel * dowBoost;
  }
  return evidence;
}

function estimateWeekdayWindow(
  weekday: WeekdayIndex,
  config: HybridNotificationConfig,
  fullDays: Map<string, ParsedLogPoint[]>
): { start: number; end: number; learnedDays: number } {
  const weekend = isWeekendDay(weekday);
  const baseWin = weekend ? config.weekendWindow : config.weekdayWindow;
  const fallbackStart = parseClockToMinutes(baseWin.start, weekend ? 8 * 60 + 30 : 6 * 60 + 30);
  const fallbackEnd = parseClockToMinutes(baseWin.end, weekend ? 21 * 60 + 30 : 22 * 60);

  const dowFirsts: WeightedValue[] = [];
  const dowLasts: WeightedValue[] = [];
  const groupFirsts: WeightedValue[] = [];
  const groupLasts: WeightedValue[] = [];
  let learnedDays = 0;

  for (const dayLogs of fullDays.values()) {
    const first = dayLogs[0];
    const last = dayLogs[dayLogs.length - 1];
    if (!first || !last) continue;
    if (first.isWeekend === weekend) {
      groupFirsts.push({ value: first.minutes, weight: first.weight });
      groupLasts.push({ value: last.minutes, weight: last.weight });
    }
    if (first.weekday === weekday) {
      learnedDays += 1;
      dowFirsts.push({ value: first.minutes, weight: first.weight });
      dowLasts.push({ value: last.minutes, weight: last.weight });
    }
  }

  if (!config.adaptiveEnabled || groupFirsts.length === 0) {
    return {
      start: roundToFiveMinutes(fallbackStart),
      end: roundToFiveMinutes(Math.max(fallbackStart + 180, fallbackEnd)),
      learnedDays,
    };
  }

  const groupStartMed = weightedMedian(groupFirsts);
  const groupEndMed = weightedMedian(groupLasts);
  const groupWeight = groupFirsts.length / (groupFirsts.length + 4);

  // Add +15m safety cushion after earliest wake log so reminders do not wake the user up
  let startEst =
    groupStartMed !== null
      ? groupWeight * (groupStartMed + 15) + (1 - groupWeight) * fallbackStart
      : fallbackStart;
  let endEst =
    groupEndMed !== null
      ? groupWeight * groupEndMed + (1 - groupWeight) * fallbackEnd
      : fallbackEnd;

  const dowStartMed = weightedMedian(dowFirsts);
  const dowEndMed = weightedMedian(dowLasts);
  if (dowStartMed !== null && dowEndMed !== null) {
    const dowWeight = dowFirsts.length / (dowFirsts.length + 3);
    startEst = dowWeight * (dowStartMed + 15) + (1 - dowWeight) * startEst;
    endEst = dowWeight * dowEndMed + (1 - dowWeight) * endEst;
  }

  let start = roundToFiveMinutes(Math.max(5 * 60, Math.min(12 * 60, startEst)));
  let end = roundToFiveMinutes(Math.max(start + 180, Math.min(23 * 60 + 30, endEst)));

  if (config.quietHours.enabled) {
    const qStart = parseClockToMinutes(config.quietHours.start, 23 * 60);
    const qEnd = parseClockToMinutes(config.quietHours.end, 5 * 60 + 30);
    if (qStart > qEnd) {
      // Overnight quiet hours
      start = Math.max(start, roundToFiveMinutes(qEnd));
      end = Math.min(end, roundToFiveMinutes(qStart - 5));
    }
  }

  return {
    start,
    end: Math.max(start + 120, end),
    learnedDays,
  };
}

/**
 * Pulls a baseline time toward observed times: first the weekday/weekend group median,
 * then the same-weekday median, each trusted by sample count n / (n + 3).
 * Shared by mood meal anchors and routine reminders.
 */
export function blendWeekdayEstimate(
  baseMinutes: number,
  groupVals: WeightedValue[],
  dowVals: WeightedValue[]
): number {
  let est = baseMinutes;
  const gMed = weightedMedian(groupVals);
  if (gMed !== null) {
    const wg = groupVals.length / (groupVals.length + 3);
    est = wg * gMed + (1 - wg) * est;
  }
  const dMed = weightedMedian(dowVals);
  if (dMed !== null) {
    const wd = dowVals.length / (dowVals.length + 3);
    est = wd * dMed + (1 - wd) * est;
  }
  return est;
}

function estimateMealAnchorMinutes(
  weekday: WeekdayIndex,
  mealKey: 'breakfast' | 'lunch' | 'dinner',
  baseMinutes: number,
  points: ParsedLogPoint[],
  adaptiveMeals: boolean
): { minutes: number; adjusted: boolean; deltaMinutes: number } {
  if (!adaptiveMeals || points.length === 0) {
    return { minutes: roundToFiveMinutes(baseMinutes), adjusted: false, deltaMinutes: 0 };
  }

  const mealBounds: Record<'breakfast' | 'lunch' | 'dinner', [number, number]> = {
    breakfast: [5 * 60 + 30, 10 * 60 + 30],
    lunch: [11 * 60, 14 * 60 + 30],
    dinner: [17 * 60, 21 * 60],
  };
  const [lo, hi] = mealBounds[mealKey];
  const weekend = isWeekendDay(weekday);

  const matchesMeal = (p: ParsedLogPoint) =>
    p.activities.includes(mealKey) ||
    (p.activities.includes('meal') && p.minutes >= lo && p.minutes <= hi);

  const groupVals: WeightedValue[] = [];
  const dowVals: WeightedValue[] = [];

  for (const p of points) {
    if (!matchesMeal(p)) continue;
    // Assume meal log is around mealtime; add +15m for post-meal prompt
    const postMeal = p.minutes + 15;
    if (p.isWeekend === weekend) {
      groupVals.push({ value: postMeal, weight: p.weight });
    }
    if (p.weekday === weekday) {
      dowVals.push({ value: postMeal, weight: p.weight });
    }
  }

  const est = blendWeekdayEstimate(baseMinutes, groupVals, dowVals);

  // Clamp meal drift to +-30 min around user's baseline
  const clamped = Math.max(baseMinutes - 30, Math.min(baseMinutes + 30, est));
  const rounded = roundToFiveMinutes(clamped);
  const delta = rounded - roundToFiveMinutes(baseMinutes);
  return {
    minutes: rounded,
    adjusted: Math.abs(delta) >= 5,
    deltaMinutes: delta,
  };
}

interface RawSlotCandidate {
  key: string;
  baseMinutes: number;
  minutes: number;
  kind: NotificationAnchorKind;
  label: string;
  fixed: boolean;
  adjusted: boolean;
  unadjustedZone: boolean;
  deltaMinutes: number;
}

function buildIntervalSegmentSlots(params: {
  weekday: WeekdayIndex;
  segmentId: string;
  startMinutes: number;
  endMinutes: number;
  includeStartEdge: boolean;
  includeEndEdge: boolean;
  intervalMinutes: number;
  adaptiveEnabled: boolean;
  samples: WeightedValue[];
  groupPoints: ParsedLogPoint[];
  minBound: number;
  maxBound: number;
}): RawSlotCandidate[] {
  const {
    weekday,
    segmentId,
    startMinutes,
    endMinutes,
    includeStartEdge,
    includeEndEdge,
    intervalMinutes,
    adaptiveEnabled,
    samples,
    groupPoints,
    minBound,
    maxBound,
  } = params;

  const span = endMinutes - startMinutes;
  if (span <= 0) return [];

  const minGap = Math.max(35, Math.round(intervalMinutes * 0.65));
  const basePositions: Array<{ min: number; kind: NotificationAnchorKind; label: string }> = [];

  if (includeStartEdge && includeEndEdge) {
    // Pure interval mode (no meal anchors)
    const count = Math.max(2, Math.round(span / intervalMinutes) + 1);
    const step = span / (count - 1);
    for (let i = 0; i < count; i++) {
      const m = roundToFiveMinutes(startMinutes + step * i);
      const isFirst = i === 0;
      const isLast = i === count - 1;
      basePositions.push({
        min: m,
        kind: isFirst ? 'wake' : isLast ? 'night' : 'interval',
        label: isFirst ? '朝' : isLast ? '夜' : '定期',
      });
    }
  } else if (includeStartEdge && !includeEndEdge) {
    // Window start .. Breakfast anchor
    if (span >= intervalMinutes * 0.85) {
      const steps = Math.max(1, Math.round(span / intervalMinutes));
      const step = span / steps;
      for (let i = 0; i < steps; i++) {
        const m = roundToFiveMinutes(startMinutes + step * i);
        if (endMinutes - m < minGap) continue;
        basePositions.push({
          min: m,
          kind: i === 0 ? 'wake' : 'interval',
          label: i === 0 ? '朝' : '定期',
        });
      }
    }
  } else if (!includeStartEdge && includeEndEdge) {
    // Dinner anchor .. Window end
    if (span >= intervalMinutes * 0.85) {
      const steps = Math.max(1, Math.round(span / intervalMinutes));
      const step = span / steps;
      for (let i = 1; i <= steps; i++) {
        const m = roundToFiveMinutes(startMinutes + step * i);
        if (m - startMinutes < minGap) continue;
        const isLast = i === steps;
        basePositions.push({
          min: m,
          kind: isLast ? 'night' : 'interval',
          label: isLast ? '夜' : '定期',
        });
      }
    }
  } else {
    // Between two meal anchors: fill gaps whenever span >= 1.35 * interval
    if (span >= intervalMinutes * 1.35) {
      const steps = Math.max(2, Math.round(span / intervalMinutes));
      const step = span / steps;
      for (let i = 1; i < steps; i++) {
        const m = roundToFiveMinutes(startMinutes + step * i);
        if (m - startMinutes < minGap || endMinutes - m < minGap) continue;
        basePositions.push({
          min: m,
          kind: 'interval',
          label: '定期',
        });
      }
    }
  }

  if (basePositions.length === 0) return [];

  const deltaMax = Math.min(25, Math.round(intervalMinutes * 0.25));
  const minNeighborGap = Math.max(35, Math.round(intervalMinutes * 0.72));
  const maxNeighborGap = Math.round(intervalMinutes * 1.3);

  const results: RawSlotCandidate[] = [];

  for (let i = 0; i < basePositions.length; i++) {
    const bp = basePositions[i];
    const key = `${weekday}-${segmentId}-${i}`;

    if (!adaptiveEnabled || samples.length === 0) {
      results.push({
        key,
        baseMinutes: bp.min,
        minutes: bp.min,
        kind: bp.kind,
        label: bp.label,
        fixed: false,
        adjusted: false,
        unadjustedZone: true,
        deltaMinutes: 0,
      });
      continue;
    }

    const evidence = localObservationEvidence(bp.min, weekday, groupPoints);
    if (evidence < SPARSE_EVIDENCE_THRESHOLD) {
      // Sparse ("unadjusted") zone: keep regular interval timing to catch forgotten logs
      results.push({
        key,
        baseMinutes: bp.min,
        minutes: bp.min,
        kind: bp.kind,
        label: bp.label,
        fixed: false,
        adjusted: false,
        unadjustedZone: true,
        deltaMinutes: 0,
      });
      continue;
    }

    let lo = Math.max(minBound, bp.min - deltaMax);
    let hi = Math.min(maxBound, bp.min + deltaMax);

    if (!includeStartEdge) {
      lo = Math.max(lo, startMinutes + minGap);
    }
    if (!includeEndEdge) {
      hi = Math.min(hi, endMinutes - minGap);
    }
    if (i > 0) {
      const prev = results[i - 1].minutes;
      lo = Math.max(lo, prev + minNeighborGap);
      hi = Math.min(hi, prev + maxNeighborGap);
    }
    if (i + 1 < basePositions.length) {
      hi = Math.min(hi, basePositions[i + 1].min - minGap);
    }

    lo = roundToFiveMinutes(lo);
    hi = roundToFiveMinutes(hi);

    let bestMin = bp.min;
    if (lo <= hi) {
      let bestScore = -Infinity;
      for (let cand = lo; cand <= hi; cand += 5) {
        // Gentle quadratic regularization keeps low-contrast areas near base grid
        const reg = -0.000018 * (cand - bp.min) * (cand - bp.min);
        const sc = kdeScore(cand, samples, 25) + reg;
        if (sc > bestScore) {
          bestScore = sc;
          bestMin = cand;
        }
      }
    }

    bestMin = roundToFiveMinutes(bestMin);
    const delta = bestMin - bp.min;
    results.push({
      key,
      baseMinutes: bp.min,
      minutes: bestMin,
      kind: bp.kind,
      label: bp.label,
      fixed: false,
      adjusted: Math.abs(delta) >= 5,
      unadjustedZone: false,
      deltaMinutes: delta,
    });
  }

  return results;
}

export function buildWeeklyNotificationPlan(
  settings: AppSettings,
  logs: MoodLog[],
  nowMs: number = Date.now()
): WeeklyNotificationPlan {
  const mode = settings.notificationMode || 'hybrid';
  const days: Record<WeekdayIndex, ScheduledNotificationSlot[]> = {
    0: [],
    1: [],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
  };
  const windows: Record<WeekdayIndex, { start: string; end: string; learnedDays: number }> = {
    0: { start: '08:30', end: '21:30', learnedDays: 0 },
    1: { start: '06:30', end: '22:00', learnedDays: 0 },
    2: { start: '06:30', end: '22:00', learnedDays: 0 },
    3: { start: '06:30', end: '22:00', learnedDays: 0 },
    4: { start: '06:30', end: '22:00', learnedDays: 0 },
    5: { start: '06:30', end: '22:00', learnedDays: 0 },
    6: { start: '08:30', end: '21:30', learnedDays: 0 },
  };

  if (mode === 'slots') {
    const validSlots = settings.slots
      .filter((s) => s.enabled && /^\d{2}:\d{2}$/.test(s.time))
      .map((s) => ({
        id: s.id,
        time: s.time,
        minutes: parseClockToMinutes(s.time, 0),
      }))
      .sort((a, b) => a.minutes - b.minutes);

    for (const weekday of WEEKDAY_ORDER) {
      days[weekday] = validSlots.map((slot) => ({
        key: `${weekday}-slot-${slot.id}`,
        weekday,
        time: slot.time,
        minutes: slot.minutes,
        kind: 'custom',
        label: '固定',
        adjusted: false,
        unadjustedZone: false,
        deltaMinutes: 0,
        enabled: true,
      }));
      if (validSlots.length > 0) {
        windows[weekday] = {
          start: validSlots[0].time,
          end: validSlots[validSlots.length - 1].time,
          learnedDays: 0,
        };
      }
    }

    return {
      mode: 'slots',
      generatedAt: nowMs,
      cooldownMinutes: 0,
      days,
      windows,
    };
  }

  const config: HybridNotificationConfig = {
    ...DEFAULT_HYBRID_NOTIFICATION,
    ...settings.hybridNotification,
  };
  const intervalMinutes = Math.max(45, Math.min(360, Math.round(config.intervalMinutes || 120)));
  const disabledSet = new Set(config.disabledSlotKeys || []);
  const { points, fullDays } = preprocessLogs(logs, nowMs);

  for (const weekday of WEEKDAY_ORDER) {
    const weekend = isWeekendDay(weekday);
    const win = estimateWeekdayWindow(weekday, config, fullDays);
    windows[weekday] = {
      start: formatMinutesToClock(win.start),
      end: formatMinutesToClock(win.end),
      learnedDays: win.learnedDays,
    };

    const { normalizedSamples, rawLocalPoints } = buildWeekdayDensitySamples(weekday, fullDays);

    const candidates: RawSlotCandidate[] = [];

    if (config.includeMeals) {
      const mealBase = weekend ? config.weekendMeals : config.weekdayMeals;
      const bBase = parseClockToMinutes(mealBase.breakfast, weekend ? 8 * 60 + 45 : 8 * 60 + 15);
      const lBase = parseClockToMinutes(mealBase.lunch, 13 * 60);
      const dBase = parseClockToMinutes(mealBase.dinner, weekend ? 18 * 60 + 15 : 18 * 60 + 45);

      const bEst = estimateMealAnchorMinutes(
        weekday,
        'breakfast',
        bBase,
        points,
        config.adaptiveEnabled && config.adaptiveMeals
      );
      const lEst = estimateMealAnchorMinutes(
        weekday,
        'lunch',
        lBase,
        points,
        config.adaptiveEnabled && config.adaptiveMeals
      );
      const dEst = estimateMealAnchorMinutes(
        weekday,
        'dinner',
        dBase,
        points,
        config.adaptiveEnabled && config.adaptiveMeals
      );

      const mealAnchors: RawSlotCandidate[] = [
        {
          key: `${weekday}-breakfast`,
          baseMinutes: bBase,
          minutes: bEst.minutes,
          kind: 'breakfast',
          label: '朝食後',
          fixed: true,
          adjusted: bEst.adjusted,
          unadjustedZone: false,
          deltaMinutes: bEst.deltaMinutes,
        },
        {
          key: `${weekday}-lunch`,
          baseMinutes: lBase,
          minutes: lEst.minutes,
          kind: 'lunch',
          label: '昼食後',
          fixed: true,
          adjusted: lEst.adjusted,
          unadjustedZone: false,
          deltaMinutes: lEst.deltaMinutes,
        },
        {
          key: `${weekday}-dinner`,
          baseMinutes: dBase,
          minutes: dEst.minutes,
          kind: 'dinner',
          label: '夕食後',
          fixed: true,
          adjusted: dEst.adjusted,
          unadjustedZone: false,
          deltaMinutes: dEst.deltaMinutes,
        },
      ];
      mealAnchors.sort((a, b) => a.minutes - b.minutes);

      const minBound = Math.min(win.start, mealAnchors[0].minutes);
      const maxBound = Math.max(win.end, mealAnchors[mealAnchors.length - 1].minutes);

      // Before breakfast
      if (win.start < mealAnchors[0].minutes) {
        candidates.push(
          ...buildIntervalSegmentSlots({
            weekday,
            segmentId: 'seg-pre',
            startMinutes: win.start,
            endMinutes: mealAnchors[0].minutes,
            includeStartEdge: true,
            includeEndEdge: false,
            intervalMinutes,
            adaptiveEnabled: config.adaptiveEnabled,
            samples: normalizedSamples,
            groupPoints: rawLocalPoints,
            minBound,
            maxBound,
          })
        );
      }

      // Anchors and gaps between them
      for (let i = 0; i < mealAnchors.length; i++) {
        candidates.push(mealAnchors[i]);
        if (i + 1 < mealAnchors.length) {
          candidates.push(
            ...buildIntervalSegmentSlots({
              weekday,
              segmentId: `seg-mid-${i}`,
              startMinutes: mealAnchors[i].minutes,
              endMinutes: mealAnchors[i + 1].minutes,
              includeStartEdge: false,
              includeEndEdge: false,
              intervalMinutes,
              adaptiveEnabled: config.adaptiveEnabled,
              samples: normalizedSamples,
              groupPoints: rawLocalPoints,
              minBound,
              maxBound,
            })
          );
        }
      }

      // After dinner
      const lastAnchor = mealAnchors[mealAnchors.length - 1];
      if (win.end > lastAnchor.minutes) {
        candidates.push(
          ...buildIntervalSegmentSlots({
            weekday,
            segmentId: 'seg-post',
            startMinutes: lastAnchor.minutes,
            endMinutes: win.end,
            includeStartEdge: false,
            includeEndEdge: true,
            intervalMinutes,
            adaptiveEnabled: config.adaptiveEnabled,
            samples: normalizedSamples,
            groupPoints: rawLocalPoints,
            minBound,
            maxBound,
          })
        );
      }
    } else {
      // Pure adaptive interval within the weekday window
      candidates.push(
        ...buildIntervalSegmentSlots({
          weekday,
          segmentId: 'seg-all',
          startMinutes: win.start,
          endMinutes: win.end,
          includeStartEdge: true,
          includeEndEdge: true,
          intervalMinutes,
          adaptiveEnabled: config.adaptiveEnabled,
          samples: normalizedSamples,
          groupPoints: rawLocalPoints,
          minBound: win.start,
          maxBound: win.end,
        })
      );
    }

    // Filter quiet hours, sort, and deduplicate exact collisions
    candidates.sort((a, b) => a.minutes - b.minutes);
    const deduped: ScheduledNotificationSlot[] = [];
    for (const c of candidates) {
      if (isInQuietHours(c.minutes, config.quietHours)) continue;
      if (deduped.length > 0 && Math.abs(deduped[deduped.length - 1].minutes - c.minutes) < 15) {
        // Keep meal anchor over interval slot if they collide
        if (c.fixed && !deduped[deduped.length - 1].key.includes('breakfast') && !deduped[deduped.length - 1].key.includes('lunch') && !deduped[deduped.length - 1].key.includes('dinner')) {
          deduped.pop();
        } else {
          continue;
        }
      }
      deduped.push({
        key: c.key,
        weekday,
        time: formatMinutesToClock(c.minutes),
        minutes: c.minutes,
        kind: c.kind,
        label: c.label,
        adjusted: c.adjusted,
        unadjustedZone: c.unadjustedZone,
        deltaMinutes: c.deltaMinutes,
        enabled: !disabledSet.has(c.key),
      });
    }

    days[weekday] = deduped;
  }

  return {
    mode: 'hybrid',
    generatedAt: nowMs,
    cooldownMinutes: resolveCooldownMinutes(config),
    days,
    windows,
  };
}

/**
 * Infers recommended weekday/weekend meal times and active windows from past logs.
 * Used for one-tap "記録から推定" in Settings.
 */
export function inferBaselineFromLogs(
  logs: MoodLog[],
  nowMs: number = Date.now()
): {
  weekdayMeals: MealAnchorTimes;
  weekendMeals: MealAnchorTimes;
  weekdayWindow: TimeWindow;
  weekendWindow: TimeWindow;
  sampleDays: number;
} {
  const { points, fullDays } = preprocessLogs(logs, nowMs);

  const inferMeals = (weekend: boolean, fallback: MealAnchorTimes): MealAnchorTimes => {
    const pick = (
      tag: 'breakfast' | 'lunch' | 'dinner',
      lo: number,
      hi: number,
      fb: string
    ): string => {
      const vals: WeightedValue[] = [];
      for (const p of points) {
        if (p.isWeekend !== weekend) continue;
        const matched =
          p.activities.includes(tag) ||
          (p.activities.includes('meal') && p.minutes >= lo && p.minutes <= hi);
        if (matched) {
          vals.push({ value: p.minutes + 15, weight: p.weight });
        }
      }
      const med = weightedMedian(vals);
      if (med === null) return fb;
      return formatMinutesToClock(roundToFiveMinutes(med));
    };

    return {
      breakfast: pick('breakfast', 5 * 60 + 30, 10 * 60 + 30, fallback.breakfast),
      lunch: pick('lunch', 11 * 60, 14 * 60 + 30, fallback.lunch),
      dinner: pick('dinner', 17 * 60, 21 * 60, fallback.dinner),
    };
  };

  const inferWindow = (weekend: boolean, fallback: TimeWindow): TimeWindow => {
    const firsts: WeightedValue[] = [];
    const lasts: WeightedValue[] = [];
    for (const dayLogs of fullDays.values()) {
      const first = dayLogs[0];
      const last = dayLogs[dayLogs.length - 1];
      if (!first || !last || first.isWeekend !== weekend) continue;
      firsts.push({ value: first.minutes + 15, weight: first.weight });
      lasts.push({ value: last.minutes, weight: last.weight });
    }
    const sMed = weightedMedian(firsts);
    const eMed = weightedMedian(lasts);
    return {
      start: sMed !== null ? formatMinutesToClock(roundToFiveMinutes(sMed)) : fallback.start,
      end: eMed !== null ? formatMinutesToClock(roundToFiveMinutes(eMed)) : fallback.end,
    };
  };

  return {
    weekdayMeals: inferMeals(false, DEFAULT_HYBRID_NOTIFICATION.weekdayMeals),
    weekendMeals: inferMeals(true, DEFAULT_HYBRID_NOTIFICATION.weekendMeals),
    weekdayWindow: inferWindow(false, DEFAULT_HYBRID_NOTIFICATION.weekdayWindow),
    weekendWindow: inferWindow(true, DEFAULT_HYBRID_NOTIFICATION.weekendWindow),
    sampleDays: fullDays.size,
  };
}

export function serializeWeeklyPlanForNative(plan: WeeklyNotificationPlan): string {
  const payload: Record<string, Array<{ t: string; k: string; l: string }>> = {};
  for (const weekday of WEEKDAY_ORDER) {
    payload[String(weekday)] = plan.days[weekday]
      .filter((s) => s.enabled)
      .map((s) => ({
        t: s.time,
        k: s.kind,
        l: s.label,
      }));
  }
  return JSON.stringify(payload);
}

export function getNotificationBodyForKind(kind: NotificationAnchorKind): string {
  switch (kind) {
    case 'breakfast':
      return '朝食後の気分・体感をワンタップで記録';
    case 'lunch':
      return '昼食後の気分・体感をワンタップで記録';
    case 'dinner':
      return '夕食後の気分・体感をワンタップで記録';
    case 'night':
      return '今日の気分・体感を軽くふりかえり';
    case 'wake':
      return '朝の気分・体感をワンタップで記録';
    default:
      return '今の気分・体感をワンタップで記録';
  }
}

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  LogTimeline,
  TIMELINE_DAY_BATCH_SIZE,
  getNextVisibleDayCount,
} from './LogTimeline';
import { getCalendarDayKey, getRoutineDayProgress } from '../services/storage';
import type { MoodLevel, MoodLog, RoutineDayLog, RoutineItem } from '../types';

const noop = () => {};

function buildTimelineDataset(days: number) {
  const baseDate = new Date(2026, 5, 15, 12, 0, 0, 0);
  const dayMs = 86_400_000;

  const routines: RoutineItem[] = Array.from({ length: 10 }, (_, r) => ({
    id: `routine-${r}`,
    title: `Routine ${r + 1}`,
    icon: 'Circle',
    order: r,
    createdAt: baseDate.getTime() - (days + 10) * dayMs,
  }));

  const logs: MoodLog[] = [];
  const routineLogs: RoutineDayLog[] = [];
  const dateKeys: string[] = [];

  for (let d = 0; d < days; d++) {
    const dayDate = new Date(baseDate.getTime() - d * dayMs);
    const dateKey = getCalendarDayKey(dayDate);
    dateKeys.push(dateKey);

    for (let m = 0; m < 5; m++) {
      const ts = new Date(
        dayDate.getFullYear(),
        dayDate.getMonth(),
        dayDate.getDate(),
        8 + m * 3,
        0,
        0,
        0
      ).getTime();
      logs.push({
        id: `log-${d}-${m}`,
        timestamp: ts,
        mood: (((d + m) % 5) + 1) as MoodLevel,
        weather: 'sunny',
        sensations: ['relaxed'],
        activities: ['work'],
        note: m === 0 ? `DayMarker-${dateKey}` : undefined,
        imageDataUrl:
          d === 0 && m === 0
            ? 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>'
            : undefined,
      });
    }

    for (let r = 0; r < 10; r++) {
      const completed = (d + r) % 2 === 0;
      const ts = new Date(
        dayDate.getFullYear(),
        dayDate.getMonth(),
        dayDate.getDate(),
        7 + r,
        0,
        0,
        0
      ).getTime();
      routineLogs.push({
        id: `${dateKey}_routine-${r}`,
        dateKey,
        routineId: `routine-${r}`,
        completed,
        count: completed ? 1 : 0,
        completedAt: completed ? ts : undefined,
        updatedAt: ts,
      });
    }
  }

  return { logs, routines, routineLogs, dateKeys };
}

describe('LogTimeline windowing and rendering', () => {
  it('bounds initial rendered sections to 30 days on a 365-day dataset and renders load-more button', () => {
    const { logs, routines, routineLogs, dateKeys } = buildTimelineDataset(365);

    const html = renderToStaticMarkup(
      React.createElement(LogTimeline, {
        logs,
        selectedMoodFilter: null,
        onSelectMoodFilter: noop,
        onEditLog: noop,
        onDeleteLog: noop,
        routines,
        routineLogs,
      })
    );

    const sectionCount = (html.match(/<section\b/g) || []).length;
    expect(sectionCount).toBe(TIMELINE_DAY_BATCH_SIZE);

    // Most recent 30 days are rendered in descending chronological order
    const firstIndex = html.indexOf(`DayMarker-${dateKeys[0]}`);
    const lastVisibleIndex = html.indexOf(`DayMarker-${dateKeys[TIMELINE_DAY_BATCH_SIZE - 1]}`);
    expect(firstIndex).toBeGreaterThan(-1);
    expect(lastVisibleIndex).toBeGreaterThan(firstIndex);

    // Day 31 is not rendered initially
    expect(html).not.toContain(`DayMarker-${dateKeys[TIMELINE_DAY_BATCH_SIZE]}`);

    // Load-more sentinel and manual fallback button are present with remaining count
    expect(html).toContain('data-testid="timeline-load-more-sentinel"');
    expect(html).toContain('残り335日');

    // Routine progress ring ARIA label matches getRoutineDayProgress for the first day
    const expectedProgress = getRoutineDayProgress(dateKeys[0], routines, routineLogs);
    expect(html).toContain(
      `aria-label="ルーチン ${expectedProgress.completed}/${expectedProgress.total} 完了"`
    );
  });

  it('adds loading="lazy" and decoding="async" to thumbnail images without changing dimensions', () => {
    const { logs, routines, routineLogs } = buildTimelineDataset(5);

    const html = renderToStaticMarkup(
      React.createElement(LogTimeline, {
        logs,
        selectedMoodFilter: null,
        onSelectMoodFilter: noop,
        onEditLog: noop,
        onDeleteLog: noop,
        routines,
        routineLogs,
      })
    );

    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain('h-28 w-auto rounded-xl object-cover');
    expect(html).toContain('aria-label="Expand image"');
    // <= 30 days should not render the load-more sentinel
    expect(html).not.toContain('data-testid="timeline-load-more-sentinel"');
  });

  it('expands visible window automatically when highlightedLogId is outside the initial 30 days', () => {
    const { logs, routines, routineLogs, dateKeys } = buildTimelineDataset(60);
    const targetDayIndex = 44; // 45th day (0-indexed)

    const html = renderToStaticMarkup(
      React.createElement(LogTimeline, {
        logs,
        selectedMoodFilter: null,
        onSelectMoodFilter: noop,
        onEditLog: noop,
        onDeleteLog: noop,
        routines,
        routineLogs,
        highlightedLogId: `log-${targetDayIndex}-0`,
      })
    );

    const sectionCount = (html.match(/<section\b/g) || []).length;
    expect(sectionCount).toBe(targetDayIndex + 1);
    expect(html).toContain(`DayMarker-${dateKeys[targetDayIndex]}`);
    expect(html).toContain('saved-glow');
  });

  it('advances progressive loading batches cleanly in order up to total days', () => {
    const totalDays = 75;
    let visible = TIMELINE_DAY_BATCH_SIZE;
    const batches: number[] = [visible];

    while (visible < totalDays) {
      visible = getNextVisibleDayCount(visible, totalDays);
      batches.push(visible);
    }

    expect(batches).toEqual([30, 60, 75]);
    // Calling again after reaching total stays clamped
    expect(getNextVisibleDayCount(visible, totalDays)).toBe(75);
  });

  it('renders empty state cleanly when there are no logs', () => {
    const html = renderToStaticMarkup(
      React.createElement(LogTimeline, {
        logs: [],
        selectedMoodFilter: null,
        onSelectMoodFilter: noop,
        onEditLog: noop,
        onDeleteLog: noop,
        routines: [],
        routineLogs: [],
      })
    );

    expect((html.match(/<section\b/g) || []).length).toBe(0);
    expect(html).not.toContain('data-testid="timeline-load-more-sentinel"');
  });
});

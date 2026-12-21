import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QuickEntrySheet } from '../components/QuickEntrySheet';
import { MOOD_PRESETS } from '../constants/presets';
import type { MoodLevel, MoodLog } from '../types';
import {
  DEFAULT_QUICK_ENTRY_MOOD,
  getAddButtonMood,
  resolveOpenSheetMood,
  resolveSheetMood,
} from './quickEntryMood';

const noop = () => {};

function log(mood: MoodLevel, timestamp = 1_700_000_000_000): MoodLog {
  return { id: `log-${mood}-${timestamp}`, timestamp, mood, sensations: [], activities: [] };
}

function selectedMood(props: { initialMood?: MoodLevel; editingLog?: MoodLog | null }): MoodLevel {
  const html = renderToStaticMarkup(
    <QuickEntrySheet
      isOpen
      initialMood={props.initialMood}
      editingLog={props.editingLog ?? null}
      logs={[]}
      onClose={noop}
      onSave={noop}
    />
  );
  const selected = ([1, 2, 3, 4, 5] as MoodLevel[]).filter((level) => {
    const hint = MOOD_PRESETS[level].hint;
    return new RegExp(`aria-label="${hint}"[^>]*aria-pressed="true"`).test(html);
  });
  expect(selected).toHaveLength(1);
  return selected[0];
}

describe('quick entry initial mood', () => {
  it('uses 3 (neutral) as the default', () => {
    expect(DEFAULT_QUICK_ENTRY_MOOD).toBe(3);
  });

  it('+ button without any log starts from 3', () => {
    const mood = getAddButtonMood([]);
    expect(mood).toBe(3);
    expect(selectedMood({ initialMood: mood })).toBe(3);
  });

  it('+ button starts from the latest log mood', () => {
    const mood = getAddButtonMood([log(5, 2_000), log(2, 1_000)]);
    expect(mood).toBe(5);
    expect(selectedMood({ initialMood: mood })).toBe(5);
  });

  it('openSheet without a mood starts from 3', () => {
    expect(resolveOpenSheetMood(undefined)).toBe(3);
    expect(resolveOpenSheetMood(null)).toBe(3);
    expect(resolveOpenSheetMood(0)).toBe(3);
    expect(resolveOpenSheetMood(NaN)).toBe(3);
    expect(selectedMood({})).toBe(3);
  });

  it('openSheet with a valid mood keeps it', () => {
    expect(resolveOpenSheetMood(4)).toBe(4);
    expect(resolveOpenSheetMood(1)).toBe(1);
  });

  it('editing starts from the edited log mood', () => {
    expect(resolveSheetMood(log(2), 5)).toBe(2);
    expect(selectedMood({ editingLog: log(2), initialMood: 5 })).toBe(2);
    expect(selectedMood({ editingLog: log(5) })).toBe(5);
  });
});

import type { MoodLevel, MoodLog } from '../types';

export const DEFAULT_QUICK_ENTRY_MOOD: MoodLevel = 3;

export function isMoodLevel(value: unknown): value is MoodLevel {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
}

export function resolveOpenSheetMood(mood?: number | null): MoodLevel {
  return isMoodLevel(mood) ? mood : DEFAULT_QUICK_ENTRY_MOOD;
}

export function getAddButtonMood(logs: readonly MoodLog[]): MoodLevel {
  return resolveOpenSheetMood(logs[0]?.mood);
}

export function resolveSheetMood(
  editingLog: Pick<MoodLog, 'mood'> | null | undefined,
  initialMood?: MoodLevel
): MoodLevel {
  return editingLog ? editingLog.mood : initialMood ?? DEFAULT_QUICK_ENTRY_MOOD;
}

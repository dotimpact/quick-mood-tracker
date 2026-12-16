import React, { useEffect, useState } from 'react';
import {
  AppSettings,
  HybridNotificationConfig,
  MoodLog,
  NotificationMode,
  NotificationSlot,
  RoutineReminderPlan,
  WeekdayIndex,
  WeeklyNotificationPlan,
} from '../types';
import {
  requestNotificationPermission,
  sendTestNotification,
} from '../services/notification';
import {
  DEFAULT_HYBRID_NOTIFICATION,
  inferBaselineFromLogs,
  resolveCooldownMinutes,
  WEEKDAY_LABELS,
  WEEKDAY_ORDER,
} from '../services/adaptiveNotification';
import { NativeSyncStatus } from '../services/dailySync';
import { ROUTINE_MIN_COMPLETIONS } from '../services/routineReminders';
import { MinimalIcon } from './MinimalIcon';

declare const __BUILD_VERSION__: string;

export interface SettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  logs: MoodLog[];
  weeklyPlan: WeeklyNotificationPlan;
  routineReminderPlans: RoutineReminderPlan[];
  onUpdateSettings: (next: AppSettings) => void;
  onClose: () => void;
  onExportJson: () => void;
  onImportFile?: (file: File) => Promise<number>;
  syncStatus: NativeSyncStatus;
  isSyncingAll: boolean;
  syncProgressText: string | null;
  onPickSyncFolder: () => void;
  onClearSyncFolder: () => void;
  onSyncAllDays: () => void;
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  ariaLabel,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={onChange}
    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-600 ${
      checked
        ? 'border-emerald-500/50 bg-emerald-500/80'
        : 'border-zinc-700 bg-zinc-800'
    }`}
  >
    <span
      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-150 ${
        checked ? 'translate-x-6' : 'translate-x-1'
      }`}
    />
  </button>
);

const INTERVAL_PRESETS = [
  { minutes: 60, label: '1時間' },
  { minutes: 90, label: '1.5時間' },
  { minutes: 120, label: '2時間' },
  { minutes: 180, label: '3時間' },
];

const NUDGE_PRESETS = [
  { minutes: 30, label: '30分' },
  { minutes: 60, label: '1時間' },
  { minutes: 120, label: '2時間' },
  { minutes: 180, label: '3時間' },
  { minutes: 360, label: '6時間' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  settings,
  logs,
  weeklyPlan,
  routineReminderPlans,
  onUpdateSettings,
  onClose,
  onExportJson,
  onImportFile,
  syncStatus,
  isSyncingAll,
  syncProgressText,
  onPickSyncFolder,
  onClearSyncFolder,
  onSyncAllDays,
}) => {
  const [testFeedback, setTestFeedback] = useState<'idle' | 'sent' | 'denied'>('idle');
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [inferFeedback, setInferFeedback] = useState<string | null>(null);
  const [selectedWeekday, setSelectedWeekday] = useState<WeekdayIndex>(
    () => new Date().getDay() as WeekdayIndex
  );
  const [showAdvancedWindow, setShowAdvancedWindow] = useState<boolean>(false);
  const [routineWeekday, setRoutineWeekday] = useState<WeekdayIndex>(
    () => new Date().getDay() as WeekdayIndex
  );

  useEffect(() => {
    if (!isOpen) {
      setTestFeedback('idle');
      setInferFeedback(null);
    } else {
      setSelectedWeekday(new Date().getDay() as WeekdayIndex);
      setRoutineWeekday(new Date().getDay() as WeekdayIndex);
    }
  }, [isOpen]);

  useEffect(() => {
    if (testFeedback === 'idle') return;
    const timer = window.setTimeout(() => setTestFeedback('idle'), 2200);
    return () => window.clearTimeout(timer);
  }, [testFeedback]);

  useEffect(() => {
    if (!inferFeedback) return;
    const timer = window.setTimeout(() => setInferFeedback(null), 2600);
    return () => window.clearTimeout(timer);
  }, [inferFeedback]);

  if (!isOpen) {
    return null;
  }

  const notificationMode: NotificationMode = settings.notificationMode || 'hybrid';
  const hybrid: HybridNotificationConfig = {
    ...DEFAULT_HYBRID_NOTIFICATION,
    ...settings.hybridNotification,
  };
  const effectiveCooldown = resolveCooldownMinutes(hybrid);
  const todayWeekday = new Date().getDay() as WeekdayIndex;

  const updateHybrid = (
    patch: Partial<HybridNotificationConfig>,
    ensureEnabled: boolean = false
  ) => {
    if (ensureEnabled) {
      void requestNotificationPermission();
    }
    onUpdateSettings({
      ...settings,
      notificationsEnabled: ensureEnabled ? true : settings.notificationsEnabled,
      hybridNotification: {
        ...hybrid,
        ...patch,
      },
    });
  };

  const handleToggleNotifications = async () => {
    const nextEnabled = !settings.notificationsEnabled;
    if (nextEnabled) {
      await requestNotificationPermission();
    }
    onUpdateSettings({
      ...settings,
      notificationsEnabled: nextEnabled,
    });
  };

  const handleSelectMode = (mode: NotificationMode) => {
    void requestNotificationPermission();
    onUpdateSettings({
      ...settings,
      notificationMode: mode,
    });
  };

  const handleMealTimeChange = (
    group: 'weekdayMeals' | 'weekendMeals',
    meal: 'breakfast' | 'lunch' | 'dinner',
    value: string
  ) => {
    if (!value) return;
    updateHybrid({
      [group]: {
        ...hybrid[group],
        [meal]: value,
      },
    });
  };

  const handleInferFromLogs = () => {
    const inferred = inferBaselineFromLogs(logs);
    updateHybrid({
      weekdayMeals: inferred.weekdayMeals,
      weekendMeals: inferred.weekendMeals,
      weekdayWindow: inferred.weekdayWindow,
      weekendWindow: inferred.weekendWindow,
    });
    setInferFeedback(
      inferred.sampleDays > 0
        ? `${inferred.sampleDays}日分の記録から反映`
        : '記録が少ないため標準値を適用'
    );
  };

  const handleToggleScheduledSlot = (slotKey: string) => {
    const exists = hybrid.disabledSlotKeys.includes(slotKey);
    const nextDisabled = exists
      ? hybrid.disabledSlotKeys.filter((k) => k !== slotKey)
      : [...hybrid.disabledSlotKeys, slotKey];
    updateHybrid({ disabledSlotKeys: nextDisabled });
  };

  const handleToggleSlot = (id: string) => {
    let turnedOn = false;
    const nextSlots = settings.slots.map((slot) => {
      if (slot.id === id) {
        turnedOn = !slot.enabled;
        return { ...slot, enabled: !slot.enabled };
      }
      return slot;
    });
    if (turnedOn) {
      void requestNotificationPermission();
    }
    onUpdateSettings({
      ...settings,
      notificationsEnabled: turnedOn ? true : settings.notificationsEnabled,
      slots: nextSlots,
    });
  };

  const handleChangeSlotTime = (id: string, time: string) => {
    if (!time) return;
    void requestNotificationPermission();
    const nextSlots = settings.slots.map((slot) =>
      slot.id === id ? { ...slot, time, enabled: true } : slot
    );
    onUpdateSettings({
      ...settings,
      notificationsEnabled: true,
      slots: nextSlots,
    });
  };

  const handleDeleteSlot = (id: string) => {
    const nextSlots = settings.slots.filter((slot) => slot.id !== id);
    onUpdateSettings({ ...settings, slots: nextSlots });
  };

  const handleAddSlot = () => {
    void requestNotificationPermission();
    const newSlot: NotificationSlot = {
      id: `slot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: '12:00',
      enabled: true,
    };
    onUpdateSettings({
      ...settings,
      notificationsEnabled: true,
      slots: [...settings.slots, newSlot],
    });
  };

  const handleSendTest = async () => {
    const ok = await sendTestNotification();
    setTestFeedback(ok ? 'sent' : 'denied');
  };

  const nudgeEnabled = settings.nudgeEnabled !== false;
  const nudgeIntervalMinutes = settings.nudgeIntervalMinutes || 60;
  const dailySyncEnabled = settings.dailySyncEnabled !== false;
  const routineReminders = settings.routineReminders;
  const updateRoutineReminders = (patch: Partial<AppSettings['routineReminders']>) => {
    onUpdateSettings({
      ...settings,
      routineReminders: { ...routineReminders, ...patch },
    });
  };
  const handleToggleRoutineSlot = (slotKey: string) => {
    const muted = routineReminders.disabledSlotKeys;
    updateRoutineReminders({
      disabledSlotKeys: muted.includes(slotKey)
        ? muted.filter((k) => k !== slotKey)
        : [...muted, slotKey],
    });
  };
  const isSyncReady = syncStatus.supported && syncStatus.configured && syncStatus.hasPermission;

  const formatLastSynced = (timestampMs: number): string => {
    if (!timestampMs) return '';
    try {
      return new Date(timestampMs).toLocaleString('ja-JP', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  const handleToggleNudge = () => {
    onUpdateSettings({
      ...settings,
      nudgeEnabled: !nudgeEnabled,
    });
  };

  const handleSelectNudgeInterval = (minutes: number) => {
    const clamped = Math.min(720, Math.max(15, Math.round(minutes)));
    onUpdateSettings({
      ...settings,
      nudgeEnabled: true,
      nudgeIntervalMinutes: clamped,
    });
  };

  const formatIntervalLabel = (minutes: number): string => {
    if (minutes < 60) return `${minutes}分`;
    const hours = Math.floor(minutes / 60);
    const rem = minutes % 60;
    return rem === 0 ? `${hours}時間` : `${hours}時間${rem}分`;
  };

  const selectedDaySlots = weeklyPlan.days[selectedWeekday] || [];
  const selectedDayWindow = weeklyPlan.windows[selectedWeekday];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-t-3xl border border-zinc-800/90 bg-zinc-950 p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.75rem)] shadow-2xl sm:rounded-3xl sm:pb-5"
      >
        {/* Header */}
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-zinc-200">
            <MinimalIcon name="SlidersHorizontal" size={20} strokeWidth={1.85} />
            <span className="text-base font-medium tracking-wide">設定</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-400 transition-colors hover:text-zinc-100 active:scale-95"
          >
            <MinimalIcon name="X" size={20} strokeWidth={1.85} />
          </button>
        </div>

        <div className="space-y-4">
          {/* Master Reminder Toggle */}
          <div className="flex items-center justify-between rounded-2xl border border-zinc-900 bg-zinc-900/55 px-4 py-3.5 min-h-[54px]">
            <div className="flex items-center gap-3 text-zinc-200">
              <MinimalIcon
                name={settings.notificationsEnabled ? 'Bell' : 'BellOff'}
                size={20}
                strokeWidth={1.85}
                className={
                  settings.notificationsEnabled ? 'text-emerald-400' : 'text-zinc-500'
                }
              />
              <div>
                <div className="text-sm tracking-wide text-zinc-200">リマインダー</div>
                <div className="text-[11px] text-zinc-500">
                  {notificationMode === 'hybrid'
                    ? '毎食後・基本間隔・曜日別自動調整'
                    : '指定時刻に毎日通知'}
                </div>
              </div>
            </div>
            <ToggleSwitch
              checked={settings.notificationsEnabled}
              onChange={handleToggleNotifications}
              ariaLabel="Toggle reminders"
            />
          </div>

          {/* Notification Schedule Card */}
          <div className="rounded-2xl border border-zinc-900 bg-zinc-900/40 p-4 space-y-3.5">
            {/* 2-way Mode Switcher: Hybrid vs Fixed Slots */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-zinc-800/80 bg-zinc-950/80 p-1">
              <button
                type="button"
                onClick={() => handleSelectMode('hybrid')}
                aria-pressed={notificationMode === 'hybrid'}
                className={`min-h-[38px] rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  notificationMode === 'hybrid'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                <MinimalIcon name="Sparkles" size={14} strokeWidth={2} />
                <span>ハイブリッド</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectMode('slots')}
                aria-pressed={notificationMode === 'slots'}
                className={`min-h-[38px] rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  notificationMode === 'slots'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                <MinimalIcon name="Clock" size={14} strokeWidth={2} />
                <span>固定スロット</span>
              </button>
            </div>

            {notificationMode === 'hybrid' ? (
              <div className="space-y-3.5">
                {/* Base Interval */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-zinc-400">基本の間隔</span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      未調整区間もこの間隔で通知
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {INTERVAL_PRESETS.map((preset) => {
                      const isSelected = hybrid.intervalMinutes === preset.minutes;
                      return (
                        <button
                          key={preset.minutes}
                          type="button"
                          onClick={() =>
                            updateHybrid({ intervalMinutes: preset.minutes }, true)
                          }
                          aria-pressed={isSelected}
                          className={`min-h-[38px] rounded-xl border text-xs font-medium transition-colors active:scale-95 ${
                            isSelected
                              ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                              : 'border-zinc-800/80 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Weekday Adaptive Adjustment Toggle */}
                <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-200">
                      曜日ごとに自動調整
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      基本間隔を保ちつつ記録傾向へスナップ
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={hybrid.adaptiveEnabled}
                    onChange={() =>
                      updateHybrid({ adaptiveEnabled: !hybrid.adaptiveEnabled })
                    }
                    ariaLabel="Toggle weekday adaptive scheduling"
                  />
                </div>

                {/* Recent Log Cooldown Skip Toggle */}
                <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-200">
                      直前に記録済みならスキップ
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      {hybrid.cooldownEnabled
                        ? `直近${effectiveCooldown}分以内に記録があれば通知しない`
                        : '記録直後でも予定どおり通知'}
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={hybrid.cooldownEnabled}
                    onChange={() =>
                      updateHybrid({ cooldownEnabled: !hybrid.cooldownEnabled })
                    }
                    ariaLabel="Toggle skip notification after recent log"
                  />
                </div>

                {/* Meal Anchors Section */}
                <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <MinimalIcon
                        name="Utensils"
                        size={15}
                        strokeWidth={1.9}
                        className={hybrid.includeMeals ? 'text-[#E5A93C]' : 'text-zinc-500'}
                      />
                      <span className="text-xs font-medium text-zinc-200">
                        毎食後アンカー
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {hybrid.includeMeals && logs.length > 0 && (
                        <button
                          type="button"
                          onClick={handleInferFromLogs}
                          className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white active:scale-95"
                        >
                          記録から推定
                        </button>
                      )}
                      <ToggleSwitch
                        checked={hybrid.includeMeals}
                        onChange={() =>
                          updateHybrid({ includeMeals: !hybrid.includeMeals })
                        }
                        ariaLabel="Toggle meal anchors"
                      />
                    </div>
                  </div>

                  {inferFeedback && (
                    <div className="text-[11px] text-emerald-400">{inferFeedback}</div>
                  )}

                  {hybrid.includeMeals && (
                    <div className="space-y-2 pt-0.5">
                      {/* Weekday Meals */}
                      <div className="space-y-1">
                        <div className="text-[11px] text-zinc-500">平日（月〜金）</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              ['breakfast', '朝'],
                              ['lunch', '昼'],
                              ['dinner', '夕'],
                            ] as const
                          ).map(([mealKey, label]) => (
                            <label
                              key={`wd-${mealKey}`}
                              className="flex items-center justify-between rounded-lg border border-zinc-800/90 bg-zinc-900/70 px-2 py-1.5"
                            >
                              <span className="text-[11px] text-zinc-500">{label}</span>
                              <input
                                type="time"
                                value={hybrid.weekdayMeals[mealKey]}
                                onChange={(e) =>
                                  handleMealTimeChange('weekdayMeals', mealKey, e.target.value)
                                }
                                className="w-[62px] bg-transparent font-mono text-xs text-zinc-200 [color-scheme:dark] focus:outline-none text-right"
                              />
                            </label>
                          ))}
                        </div>
                      </div>

                      {/* Weekend Meals */}
                      <div className="space-y-1">
                        <div className="text-[11px] text-zinc-500">休日（土・日）</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              ['breakfast', '朝'],
                              ['lunch', '昼'],
                              ['dinner', '夕'],
                            ] as const
                          ).map(([mealKey, label]) => (
                            <label
                              key={`we-${mealKey}`}
                              className="flex items-center justify-between rounded-lg border border-zinc-800/90 bg-zinc-900/70 px-2 py-1.5"
                            >
                              <span className="text-[11px] text-zinc-500">{label}</span>
                              <input
                                type="time"
                                value={hybrid.weekendMeals[mealKey]}
                                onChange={(e) =>
                                  handleMealTimeChange('weekendMeals', mealKey, e.target.value)
                                }
                                className="w-[62px] bg-transparent font-mono text-xs text-zinc-200 [color-scheme:dark] focus:outline-none text-right"
                              />
                            </label>
                          ))}
                        </div>
                      </div>

                      {hybrid.adaptiveEnabled && (
                        <label className="flex items-center justify-between pt-1 cursor-pointer">
                          <span className="text-[11px] text-zinc-400">
                            食事時刻も記録から微調整する
                          </span>
                          <input
                            type="checkbox"
                            checked={hybrid.adaptiveMeals}
                            onChange={(e) =>
                              updateHybrid({ adaptiveMeals: e.target.checked })
                            }
                            className="h-4 w-4 accent-emerald-500 rounded"
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {/* Collapsible Quiet Hours & Base Active Window */}
                <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedWindow((v) => !v)}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs text-zinc-300 hover:text-white"
                  >
                    <div className="flex items-center gap-2">
                      <MinimalIcon name="Bed" size={15} strokeWidth={1.85} className="text-zinc-500" />
                      <span>
                        静穏時間{' '}
                        <span className="font-mono text-zinc-400">
                          {hybrid.quietHours.enabled
                            ? `${hybrid.quietHours.start}–${hybrid.quietHours.end}`
                            : 'OFF'}
                        </span>
                      </span>
                    </div>
                    <MinimalIcon
                      name={showAdvancedWindow ? 'ChevronUp' : 'ChevronDown'}
                      size={16}
                      strokeWidth={1.85}
                      className="text-zinc-500"
                    />
                  </button>

                  {showAdvancedWindow && (
                    <div className="border-t border-zinc-800/70 px-3.5 py-3 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-zinc-300">鳴らさない時間帯</span>
                        <ToggleSwitch
                          checked={hybrid.quietHours.enabled}
                          onChange={() =>
                            updateHybrid({
                              quietHours: {
                                ...hybrid.quietHours,
                                enabled: !hybrid.quietHours.enabled,
                              },
                            })
                          }
                          ariaLabel="Toggle quiet hours"
                        />
                      </div>

                      {hybrid.quietHours.enabled && (
                        <div className="flex items-center gap-2">
                          <input
                            type="time"
                            value={hybrid.quietHours.start}
                            onChange={(e) =>
                              e.target.value &&
                              updateHybrid({
                                quietHours: { ...hybrid.quietHours, start: e.target.value },
                              })
                            }
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-200 [color-scheme:dark]"
                          />
                          <span className="text-xs text-zinc-500">〜</span>
                          <input
                            type="time"
                            value={hybrid.quietHours.end}
                            onChange={(e) =>
                              e.target.value &&
                              updateHybrid({
                                quietHours: { ...hybrid.quietHours, end: e.target.value },
                              })
                            }
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-200 [color-scheme:dark]"
                          />
                        </div>
                      )}

                      <div className="space-y-1.5 pt-1 border-t border-zinc-800/60">
                        <div className="text-[11px] text-zinc-500">
                          基準の活動帯（記録が少ない時・自動調整OFF時に使用）
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-zinc-400 w-8">平日</span>
                          <input
                            type="time"
                            value={hybrid.weekdayWindow.start}
                            onChange={(e) =>
                              e.target.value &&
                              updateHybrid({
                                weekdayWindow: {
                                  ...hybrid.weekdayWindow,
                                  start: e.target.value,
                                },
                              })
                            }
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-200 [color-scheme:dark]"
                          />
                          <span className="text-zinc-500">〜</span>
                          <input
                            type="time"
                            value={hybrid.weekdayWindow.end}
                            onChange={(e) =>
                              e.target.value &&
                              updateHybrid({
                                weekdayWindow: {
                                  ...hybrid.weekdayWindow,
                                  end: e.target.value,
                                },
                              })
                            }
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-200 [color-scheme:dark]"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-zinc-400 w-8">休日</span>
                          <input
                            type="time"
                            value={hybrid.weekendWindow.start}
                            onChange={(e) =>
                              e.target.value &&
                              updateHybrid({
                                weekendWindow: {
                                  ...hybrid.weekendWindow,
                                  start: e.target.value,
                                },
                              })
                            }
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-200 [color-scheme:dark]"
                          />
                          <span className="text-zinc-500">〜</span>
                          <input
                            type="time"
                            value={hybrid.weekendWindow.end}
                            onChange={(e) =>
                              e.target.value &&
                              updateHybrid({
                                weekendWindow: {
                                  ...hybrid.weekendWindow,
                                  end: e.target.value,
                                },
                              })
                            }
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-200 [color-scheme:dark]"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Weekly Schedule Preview & Per-Slot Toggle */}
                <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <MinimalIcon
                        name="CalendarDays"
                        size={14}
                        strokeWidth={1.9}
                        className="text-zinc-400"
                      />
                      <span className="text-xs font-medium text-zinc-200">
                        曜日別スケジュール
                      </span>
                    </div>
                    {selectedDayWindow && (
                      <span className="font-mono text-[10px] text-zinc-500">
                        {selectedDayWindow.start}–{selectedDayWindow.end}
                        {hybrid.adaptiveEnabled && selectedDayWindow.learnedDays > 0
                          ? ` (${selectedDayWindow.learnedDays}日学習)`
                          : ''}
                      </span>
                    )}
                  </div>

                  {/* Weekday Selector */}
                  <div className="grid grid-cols-7 gap-1">
                    {WEEKDAY_ORDER.map((dow) => {
                      const active = selectedWeekday === dow;
                      const isToday = todayWeekday === dow;
                      const count = (weeklyPlan.days[dow] || []).filter((s) => s.enabled).length;
                      return (
                        <button
                          key={dow}
                          type="button"
                          onClick={() => setSelectedWeekday(dow)}
                          className={`relative flex flex-col items-center justify-center rounded-lg border py-1.5 transition-colors ${
                            active
                              ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                              : 'border-zinc-800/70 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <span className="text-[11px] font-medium">
                            {WEEKDAY_LABELS[dow]}
                          </span>
                          <span className="font-mono text-[9px] text-zinc-500">
                            {count}
                          </span>
                          {isToday && (
                            <span className="absolute top-1 right-1 h-1 w-1 rounded-full bg-emerald-400" />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Slots Chips for Selected Weekday */}
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {selectedDaySlots.map((slot) => {
                      const isMeal =
                        slot.kind === 'breakfast' ||
                        slot.kind === 'lunch' ||
                        slot.kind === 'dinner';
                      const shortTag = isMeal
                        ? slot.label.replace('食後', '')
                        : slot.kind === 'night'
                        ? '夜'
                        : slot.kind === 'wake'
                        ? '朝'
                        : slot.unadjustedZone
                        ? '未調整'
                        : slot.adjusted && slot.deltaMinutes !== 0
                        ? `${slot.deltaMinutes > 0 ? '+' : ''}${slot.deltaMinutes}m`
                        : '';

                      return (
                        <button
                          key={slot.key}
                          type="button"
                          onClick={() => handleToggleScheduledSlot(slot.key)}
                          title="タップでこの回の通知をON/OFF"
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 font-mono text-xs transition-all active:scale-95 ${
                            !slot.enabled
                              ? 'border border-zinc-800/60 bg-zinc-950/40 text-zinc-600 line-through'
                              : isMeal
                              ? 'border border-[#E5A93C]/45 bg-[#E5A93C]/12 text-[#E5A93C]'
                              : slot.unadjustedZone
                              ? 'border border-dashed border-zinc-700 bg-zinc-900/50 text-zinc-300'
                              : 'border border-emerald-500/40 bg-emerald-500/12 text-emerald-200'
                          }`}
                        >
                          <span>{slot.time}</span>
                          {shortTag && (
                            <span className="font-sans text-[10px] opacity-80">
                              {shortTag}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Compact Legend */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px] text-zinc-500">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#E5A93C]" />
                        食後
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        調整済
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-1.5 w-2.5 rounded-sm border border-dashed border-zinc-500" />
                        未調整(基本間隔)
                      </span>
                    </div>
                    <span>タップで個別ON/OFF</span>
                  </div>
                </div>
              </div>
            ) : (
              /* Legacy Fixed Notification Time Slots */
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs tracking-wider text-zinc-400">
                    NOTIFICATION SLOTS
                  </span>
                  <button
                    type="button"
                    onClick={handleAddSlot}
                    aria-label="Add reminder slot"
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white active:scale-95"
                  >
                    <MinimalIcon name="Plus" size={18} strokeWidth={2} />
                  </button>
                </div>

                {settings.slots.length > 0 && (
                  <div className="space-y-2.5">
                    {settings.slots.map((slot) => (
                      <div
                        key={slot.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3.5 py-2.5 min-h-[52px]"
                      >
                        <div className="flex items-center gap-3">
                          <MinimalIcon
                            name="Clock"
                            size={18}
                            strokeWidth={1.85}
                            className="text-zinc-500"
                          />
                          <input
                            type="time"
                            value={slot.time}
                            onChange={(e) => handleChangeSlotTime(slot.id, e.target.value)}
                            className="bg-transparent font-mono text-base text-zinc-200 [color-scheme:dark] focus:outline-none py-1"
                          />
                        </div>

                        <div className="flex items-center gap-2.5">
                          <ToggleSwitch
                            checked={slot.enabled}
                            onChange={() => handleToggleSlot(slot.id)}
                            ariaLabel={`Toggle slot ${slot.time}`}
                          />
                          <button
                            type="button"
                            onClick={() => handleDeleteSlot(slot.id)}
                            aria-label={`Delete slot ${slot.time}`}
                            className="flex h-10 w-10 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400 active:scale-95"
                          >
                            <MinimalIcon name="X" size={18} strokeWidth={1.85} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Test Notification Button */}
            <button
              type="button"
              onClick={handleSendTest}
              className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 py-2.5 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 active:scale-[0.99]"
            >
              <MinimalIcon
                name={testFeedback === 'sent' ? 'Check' : 'Bell'}
                size={18}
                strokeWidth={1.85}
                className={
                  testFeedback === 'sent'
                    ? 'text-emerald-400'
                    : testFeedback === 'denied'
                    ? 'text-rose-400'
                    : 'text-zinc-400'
                }
              />
              <span>
                {testFeedback === 'sent'
                  ? '送信しました'
                  : testFeedback === 'denied'
                  ? '通知が許可されていません'
                  : 'テスト通知を送信'}
              </span>
            </button>
          </div>

          {/* Routine Reminders (Android) */}
          <div className="rounded-2xl border border-zinc-900 bg-zinc-900/40 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <MinimalIcon
                  name={routineReminders.enabled ? 'Bell' : 'BellOff'}
                  size={18}
                  strokeWidth={1.85}
                  className={routineReminders.enabled ? 'text-[#68B088]' : 'text-zinc-500'}
                />
                <div className="min-w-0">
                  <div className="text-sm tracking-wide text-zinc-200">ルーチンの通知</div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    完了の記録から曜日ごとに自動調整
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={routineReminders.enabled}
                onChange={() => {
                  if (!routineReminders.enabled) void requestNotificationPermission();
                  updateRoutineReminders({ enabled: !routineReminders.enabled });
                }}
                ariaLabel="Toggle routine reminders"
              />
            </div>

            {routineReminders.enabled && routineReminderPlans.length > 0 && (
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3 space-y-2.5">
                <div className="grid grid-cols-7 gap-1">
                  {WEEKDAY_ORDER.map((dow) => {
                    const active = routineWeekday === dow;
                    const count = routineReminderPlans.filter(
                      (p) => p.days[dow].time && p.days[dow].enabled
                    ).length;
                    return (
                      <button
                        key={dow}
                        type="button"
                        onClick={() => setRoutineWeekday(dow)}
                        className={`relative flex flex-col items-center justify-center rounded-lg border py-1.5 transition-colors ${
                          active
                            ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                            : 'border-zinc-800/70 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <span className="text-[11px] font-medium">{WEEKDAY_LABELS[dow]}</span>
                        <span className="font-mono text-[9px] text-zinc-500">{count}</span>
                        {todayWeekday === dow && (
                          <span className="absolute top-1 right-1 h-1 w-1 rounded-full bg-emerald-400" />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-1.5">
                  {routineReminderPlans.map((plan) => {
                    const slot = plan.days[routineWeekday];
                    return (
                      <div key={plan.routineId} className="flex items-center gap-2 min-h-[30px]">
                        <MinimalIcon name={plan.icon} size={15} className="text-zinc-500 shrink-0" />
                        <span className="flex-1 min-w-0 truncate text-xs text-zinc-300">
                          {plan.title}
                        </span>
                        {slot.time ? (
                          <button
                            type="button"
                            onClick={() => handleToggleRoutineSlot(slot.key)}
                            title="タップでこの曜日の通知をON/OFF"
                            className={`rounded-lg px-2 py-1 font-mono text-xs transition-all active:scale-95 ${
                              slot.enabled
                                ? 'border border-emerald-500/40 bg-emerald-500/12 text-emerald-200'
                                : 'border border-zinc-800/60 bg-zinc-950/40 text-zinc-600 line-through'
                            }`}
                          >
                            {slot.time}
                          </button>
                        ) : (
                          <span className="rounded-lg border border-dashed border-zinc-700 px-2 py-1 text-[10px] text-zinc-500">
                            学習中 {Math.min(plan.samples, ROUTINE_MIN_COMPLETIONS)}/{ROUTINE_MIN_COMPLETIONS}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px] text-zinc-500">
                  <span>直近の完了時刻から学習（{ROUTINE_MIN_COMPLETIONS}回完了で開始）</span>
                  <span>タップで個別ON/OFF</span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-1 border-t border-zinc-800/60">
              <div className="min-w-0 pt-2">
                <div className="text-sm tracking-wide text-zinc-200">夜のまとめ通知</div>
                <div className="text-[11px] text-zinc-500 truncate">
                  未完了のルーチンをまとめて通知
                </div>
              </div>
              <ToggleSwitch
                checked={routineReminders.summaryEnabled}
                onChange={() => {
                  if (!routineReminders.summaryEnabled) void requestNotificationPermission();
                  updateRoutineReminders({ summaryEnabled: !routineReminders.summaryEnabled });
                }}
                ariaLabel="Toggle evening routine summary"
              />
            </div>

            {routineReminders.summaryEnabled && (
              <label className="flex items-center justify-between rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2">
                <span className="text-xs text-zinc-400">まとめ通知の時刻</span>
                <input
                  type="time"
                  value={routineReminders.summaryTime}
                  onChange={(e) => {
                    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value)) {
                      updateRoutineReminders({ summaryTime: e.target.value });
                    }
                  }}
                  className="w-[68px] bg-transparent font-mono text-xs text-[#68B088] [color-scheme:dark] focus:outline-none text-right"
                />
              </label>
            )}
          </div>

          {/* Post Interval Gentle Nudge (Widget & Add Button Color) */}
          <div className="rounded-2xl border border-zinc-900 bg-zinc-900/40 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <MinimalIcon
                  name="Clock"
                  size={18}
                  strokeWidth={1.85}
                  className={nudgeEnabled ? 'text-[#E5A93C]' : 'text-zinc-500'}
                />
                <div className="min-w-0">
                  <div className="text-sm tracking-wide text-zinc-200">
                    未投稿の気づきサイン
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    最後の投稿から一定時間経過で追加ボタンを色変化
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={nudgeEnabled}
                onChange={handleToggleNudge}
                ariaLabel="Toggle post elapsed nudge"
              />
            </div>

            {nudgeEnabled && (
              <div className="space-y-2.5 pt-0.5">
                <div className="grid grid-cols-5 gap-1.5">
                  {NUDGE_PRESETS.map((preset) => {
                    const isSelected = nudgeIntervalMinutes === preset.minutes;
                    return (
                      <button
                        key={preset.minutes}
                        type="button"
                        onClick={() => handleSelectNudgeInterval(preset.minutes)}
                        aria-pressed={isSelected}
                        className={`min-h-[38px] rounded-xl border text-xs font-medium transition-colors active:scale-95 ${
                          isSelected
                            ? 'border-[#E5A93C]/70 bg-[#E5A93C]/20 text-[#E5A93C]'
                            : 'border-zinc-800/80 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2">
                  <span className="text-xs text-zinc-400">経過時間</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={nudgeIntervalMinutes <= 15}
                      onClick={() => handleSelectNudgeInterval(nudgeIntervalMinutes - 15)}
                      aria-label="Decrease nudge interval"
                      className="h-7 w-7 rounded-lg border border-zinc-800 bg-zinc-900 text-xs font-mono text-zinc-300 hover:text-white disabled:opacity-30 active:scale-95"
                    >
                      -
                    </button>
                    <span className="min-w-[68px] text-center font-mono text-xs text-[#E5A93C]">
                      {formatIntervalLabel(nudgeIntervalMinutes)}
                    </span>
                    <button
                      type="button"
                      disabled={nudgeIntervalMinutes >= 720}
                      onClick={() => handleSelectNudgeInterval(nudgeIntervalMinutes + 15)}
                      aria-label="Increase nudge interval"
                      className="h-7 w-7 rounded-lg border border-zinc-800 bg-zinc-900 text-xs font-mono text-zinc-300 hover:text-white disabled:opacity-30 active:scale-95"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Daily Folder Sync (JSON + Images for Syncthing / FolderSync) */}
          <div className="rounded-2xl border border-zinc-900 bg-zinc-900/40 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <MinimalIcon
                  name={isSyncReady ? 'FolderOpen' : 'Folder'}
                  size={18}
                  strokeWidth={1.85}
                  className={isSyncReady && dailySyncEnabled ? 'text-emerald-400' : 'text-zinc-500'}
                />
                <div className="min-w-0">
                  <div className="text-sm tracking-wide text-zinc-200">
                    日次ファイル同期
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    daily/YYYY-MM-DD.json と images/ へ自動保存
                  </div>
                </div>
              </div>
              {syncStatus.supported && (
                <ToggleSwitch
                  checked={dailySyncEnabled}
                  onChange={() =>
                    onUpdateSettings({
                      ...settings,
                      dailySyncEnabled: !dailySyncEnabled,
                    })
                  }
                  ariaLabel="Toggle daily file sync"
                />
              )}
            </div>

            {syncStatus.supported ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] text-zinc-500">出力先フォルダ</div>
                    <div className="truncate font-mono text-xs text-zinc-200">
                      {syncStatus.configured
                        ? syncStatus.label || '選択済みフォルダ'
                        : '同期フォルダ未選択'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={onPickSyncFolder}
                      className="rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800 active:scale-95"
                    >
                      {syncStatus.configured ? '変更' : 'フォルダを選択'}
                    </button>
                    {syncStatus.configured && (
                      <button
                        type="button"
                        onClick={onClearSyncFolder}
                        aria-label="Clear sync folder"
                        className="rounded-xl border border-zinc-800/80 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-400 transition-colors hover:text-rose-400 active:scale-95"
                      >
                        解除
                      </button>
                    )}
                  </div>
                </div>

                {syncStatus.configured && !syncStatus.hasPermission && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                    フォルダへのアクセス権限が失われています。「変更」から再度フォルダを選択してください。
                  </div>
                )}

                {isSyncReady && (
                  <>
                    <button
                      type="button"
                      disabled={isSyncingAll}
                      onClick={onSyncAllDays}
                      className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 py-2 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50 active:scale-[0.99]"
                    >
                      <MinimalIcon
                        name="RefreshCw"
                        size={16}
                        strokeWidth={1.85}
                        className={isSyncingAll ? 'animate-spin text-emerald-400' : 'text-zinc-400'}
                      />
                      <span>{syncProgressText || '今すぐ全件同期'}</span>
                    </button>

                    {(syncStatus.lastSyncedAt > 0 || syncStatus.lastError) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                        {syncStatus.lastSyncedAt > 0 && (
                          <span className="text-zinc-500 font-mono">
                            最終同期: {formatLastSynced(syncStatus.lastSyncedAt)}
                          </span>
                        )}
                        {syncStatus.lastError && (
                          <span className="text-rose-400 truncate max-w-full">
                            {syncStatus.lastError}
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-zinc-800/70 bg-zinc-950/50 px-3 py-2 text-xs leading-relaxed text-zinc-500">
                Android アプリ版では、指定フォルダへ{' '}
                <span className="font-mono text-zinc-400">daily/YYYY-MM-DD.json</span> と{' '}
                <span className="font-mono text-zinc-400">images/</span> を自動保存し、Syncthing や FolderSync で同期できます。
              </div>
            )}
          </div>

          {/* Import & Export Buttons */}
          <div className="grid grid-cols-2 gap-3">
            {onImportFile && (
              <label className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-zinc-800/90 bg-zinc-900/75 py-3 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 active:scale-[0.99]">
                <MinimalIcon name="Upload" size={18} strokeWidth={1.85} />
                <span>{importStatus || 'CSV/JSON 読込'}</span>
                <input
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const count = await onImportFile(file);
                    setImportStatus(`${count}件を追加`);
                    setTimeout(() => setImportStatus(null), 2500);
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <button
              type="button"
              onClick={onExportJson}
              className={`flex min-h-[48px] items-center justify-center gap-2 rounded-2xl border border-zinc-800/90 bg-zinc-900/75 py-3 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 active:scale-[0.99] ${
                onImportFile ? '' : 'col-span-2'
              }`}
            >
              <MinimalIcon name="Download" size={18} strokeWidth={1.85} />
              <span>JSON 書き出し</span>
            </button>
          </div>

          <p className="text-center text-[11px] text-zinc-600">ビルド {__BUILD_VERSION__}</p>
        </div>
      </div>
    </div>
  );
};

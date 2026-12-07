export type MoodLevel = 1 | 2 | 3 | 4 | 5;

export interface MoodPreset {
  level: MoodLevel;
  icon: string;
  color: string;       // Primary hex color (e.g. '#F59E0B')
  bgSoft: string;      // Soft background rgba/hex
  borderColor: string; // Border hex/rgba
  glowShadow: string;  // Subtle box-shadow glow
  hint: string;        // Tooltip-only minimal hint (not displayed by default)
}

export interface IconPreset {
  id: string;
  icon: string;
  hint: string;        // Tooltip/aria-label only
  hidden?: boolean;    // Still resolvable for old logs, but not offered in the picker
}

export type PresetCategoryKey = 'sensations' | 'weather' | 'activities';

export interface PresetCategory {
  key: PresetCategoryKey;
  label: string;
  presets: IconPreset[];
  multiple: boolean;
}

export interface MoodLog {
  id: string;
  timestamp: number;   // Epoch ms
  mood: MoodLevel;
  weather?: string;    // Single weather preset id
  sensations: string[]; // Multiple sensation preset ids
  activities: string[]; // Multiple activity preset ids
  note?: string;       // Optional short free text
  imageDataUrl?: string; // Optional compressed image data URL
}

export interface NotificationSlot {
  id: string;
  time: string;        // "HH:mm" e.g. "09:00", "21:00"
  enabled: boolean;
}

export type NotificationMode = 'hybrid' | 'slots';

// JavaScript Date.getDay(): 0=Sun, 1=Mon, ..., 6=Sat
export type WeekdayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type NotificationAnchorKind =
  | 'wake'
  | 'breakfast'
  | 'lunch'
  | 'dinner'
  | 'night'
  | 'interval'
  | 'custom';

export interface MealAnchorTimes {
  breakfast: string; // "HH:mm"
  lunch: string;     // "HH:mm"
  dinner: string;    // "HH:mm"
}

export interface TimeWindow {
  start: string;     // "HH:mm"
  end: string;       // "HH:mm"
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;     // "HH:mm" e.g. "23:00"
  end: string;       // "HH:mm" e.g. "05:30"
}

export interface HybridNotificationConfig {
  intervalMinutes: number;       // 60 | 90 | 120 | 180
  adaptiveEnabled: boolean;      // Learn weekday windows & snap interval slots
  adaptiveMeals: boolean;        // Also drift meal anchors slightly from meal logs (default false)
  includeMeals: boolean;         // Anchor notifications around breakfast/lunch/dinner
  weekdayMeals: MealAnchorTimes; // Mon-Fri meal post times
  weekendMeals: MealAnchorTimes; // Sat-Sun meal post times
  weekdayWindow: TimeWindow;     // Mon-Fri fallback active window
  weekendWindow: TimeWindow;     // Sat-Sun fallback active window
  quietHours: QuietHoursConfig;  // Hard quiet-hours guard
  cooldownEnabled: boolean;      // Skip notification if logged recently
  cooldownMinutes: number;       // 0 = auto (40% of interval, clamped 20..45m)
  disabledSlotKeys: string[];    // Per-weekday slot keys muted by the user
}

export interface ScheduledNotificationSlot {
  key: string;                   // Stable key e.g. "1-breakfast" or "1-seg2-0"
  weekday: WeekdayIndex;
  time: string;                  // "HH:mm"
  minutes: number;               // 0..1439
  kind: NotificationAnchorKind;
  label: string;                 // Short Japanese label e.g. "朝食後", "定期"
  adjusted: boolean;             // Snapped using historical logs
  unadjustedZone: boolean;       // Sparse zone kept on base interval
  deltaMinutes: number;          // Shift from base position in minutes
  enabled: boolean;
}

export interface WeeklyNotificationPlan {
  mode: NotificationMode;
  generatedAt: number;
  cooldownMinutes: number;
  days: Record<WeekdayIndex, ScheduledNotificationSlot[]>;
  windows: Record<WeekdayIndex, { start: string; end: string; learnedDays: number }>;
}

export interface AppSettings {
  notificationsEnabled: boolean;
  notificationMode: NotificationMode;
  hybridNotification: HybridNotificationConfig;
  slots: NotificationSlot[];
  nudgeEnabled: boolean;
  nudgeIntervalMinutes: number; // Default 60 (1 hour)
  dailySyncEnabled: boolean;
  routineReminders: RoutineReminderSettings;
}

export interface RoutineReminderSettings {
  enabled: boolean;        // Per-routine reminders at each routine's usual time
  summaryEnabled: boolean; // Evening digest of routines still open today
  summaryTime: string;     // "HH:mm", default "21:00"
  disabledSlotKeys: string[]; // Per-weekday routine slots muted by the user, "<weekday>-<routineId>"
}

export interface RoutineReminderSlot {
  key: string;             // "<weekday>-<routineId>"
  weekday: WeekdayIndex;
  time: string | null;     // Learned "HH:mm", null while there is too little history
  enabled: boolean;
}

export interface RoutineReminderPlan {
  routineId: string;
  title: string;
  icon: string;
  samples: number;         // Completions with a time of day in the lookback window
  days: Record<WeekdayIndex, RoutineReminderSlot>;
}

export interface RoutineItem {
  id: string;
  title: string;
  icon: string;
  order: number;
  archived?: boolean;
  createdAt?: number;
  archivedAt?: number;
  targetCount?: number; // Reserved for multi-check routines (default 1)
}

export interface RoutineDayLog {
  id: string;           // `${dateKey}_${routineId}`
  dateKey: string;      // "YYYY-MM-DD"
  routineId: string;
  completed: boolean;
  count?: number;       // Reserved for multi-check routines (default completed ? 1 : 0)
  comment?: string;     // Per-completion daily note/comment
  completedAt?: number; // Epoch ms when transitioned false -> true
  updatedAt: number;
}

export type AppTab = 'timeline' | 'routines' | 'pixels';

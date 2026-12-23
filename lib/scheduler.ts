import browser from 'webextension-polyfill';
import { SCHEDULE_MODE_LABELS, normalizeSchedule } from './state';
import type { ScheduleMode, ScheduleSettings } from './types';

/**
 * Alarm scheduling for periodic Check Now runs.
 *
 * Scheduled runs are read-only scans. They never claim games.
 *  - startup  : no alarm; the background runs a check on runtime.onStartup.
 *  - hourly / every6h / every12h : repeating alarm (periodInMinutes).
 *  - daily    : one-shot alarm at the next local hour:minute, then every 24h.
 */

export const SCHEDULE_ALARM = 'claimcove:schedule';

export interface AlarmPlan {
  when?: number;
  periodInMinutes?: number;
}

export function parseIntervalMinutes(mode: ScheduleMode): number | null {
  switch (mode) {
    case 'hourly':
      return 60;
    case 'every6h':
      return 6 * 60;
    case 'every12h':
      return 12 * 60;
    default:
      return null;
  }
}

/** Next local date/time at hour:minute strictly after `from`. */
export function nextDailyRun(hour: number, minute: number, from: Date = new Date()): Date {
  const next = new Date(from.getTime());
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= from.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next;
}

/** Pure planning function: what alarm to create, or null for no alarm. */
export function buildAlarmPlan(schedule: ScheduleSettings, from: Date = new Date()): AlarmPlan | null {
  const normalized = normalizeSchedule(schedule);
  if (normalized.mode === 'startup') return null;
  const minutes = parseIntervalMinutes(normalized.mode);
  if (minutes !== null) return { periodInMinutes: minutes };
  const next = nextDailyRun(normalized.hour, normalized.minute, from);
  return { when: next.getTime(), periodInMinutes: 24 * 60 };
}

export function describeSchedule(schedule: ScheduleSettings): string {
  const normalized = normalizeSchedule(schedule);
  if (normalized.mode !== 'daily') return SCHEDULE_MODE_LABELS[normalized.mode];
  const hh = String(normalized.hour).padStart(2, '0');
  const mm = String(normalized.minute).padStart(2, '0');
  return `Daily at ${hh}:${mm}`;
}

interface AlarmsApi {
  create(name: string, info: AlarmPlan): Promise<void> | void;
  clear(name: string): Promise<boolean> | void;
}

function alarms(): AlarmsApi {
  return (browser as unknown as { alarms: AlarmsApi }).alarms;
}

/** Replaces the ClaimCove alarm with the one that matches `schedule`. */
export async function registerSchedule(schedule: ScheduleSettings): Promise<AlarmPlan | null> {
  await alarms().clear(SCHEDULE_ALARM);
  const plan = buildAlarmPlan(schedule);
  if (!plan) return null;
  await alarms().create(SCHEDULE_ALARM, plan);
  return plan;
}

export async function clearSchedule(): Promise<void> {
  await alarms().clear(SCHEDULE_ALARM);
}

export function isScheduleAlarm(name: string): boolean {
  return name === SCHEDULE_ALARM;
}

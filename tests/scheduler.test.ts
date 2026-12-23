import { beforeEach, describe, expect, it } from 'vitest';
import {
  SCHEDULE_ALARM,
  buildAlarmPlan,
  clearSchedule,
  describeSchedule,
  isScheduleAlarm,
  nextDailyRun,
  parseIntervalMinutes,
  registerSchedule,
} from '../lib/scheduler';
import { normalizeSchedule } from '../lib/state';
import { __alarms, __resetBrowserMock } from './mocks/browser';

describe('schedule parsing', () => {
  it('maps interval modes to minutes and other modes to null', () => {
    expect(parseIntervalMinutes('hourly')).toBe(60);
    expect(parseIntervalMinutes('every6h')).toBe(360);
    expect(parseIntervalMinutes('every12h')).toBe(720);
    expect(parseIntervalMinutes('daily')).toBeNull();
    expect(parseIntervalMinutes('startup')).toBeNull();
  });

  it('normalises invalid schedules', () => {
    expect(normalizeSchedule(null)).toEqual({ mode: 'startup', hour: 9, minute: 0 });
    expect(normalizeSchedule({ mode: 'daily', hour: 25, minute: 70 })).toEqual({ mode: 'daily', hour: 23, minute: 59 });
    expect(normalizeSchedule({ mode: 'nope', hour: 'x' }).mode).toBe('startup');
  });

  it('describes schedules for the options page', () => {
    expect(describeSchedule({ mode: 'startup', hour: 0, minute: 0 })).toBe('When the browser starts');
    expect(describeSchedule({ mode: 'hourly', hour: 0, minute: 0 })).toBe('Every 1 hour');
    expect(describeSchedule({ mode: 'daily', hour: 7, minute: 5 })).toBe('Daily at 07:05');
  });
});

describe('nextDailyRun', () => {
  it('returns today when the time is still ahead', () => {
    const from = new Date(2026, 5, 10, 8, 0, 0, 0);
    const next = nextDailyRun(9, 30, from);
    expect(next.getFullYear()).toBe(2026);
    expect(next.getMonth()).toBe(5);
    expect(next.getDate()).toBe(10);
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(30);
    expect(next.getSeconds()).toBe(0);
    expect(next.getMilliseconds()).toBe(0);
  });

  it('rolls over to tomorrow when the time has passed or equals now', () => {
    const from = new Date(2026, 5, 10, 10, 0, 0, 0);
    const passed = nextDailyRun(9, 30, from);
    expect(passed.getDate()).toBe(11);
    expect(passed.getHours()).toBe(9);
    const equal = nextDailyRun(10, 0, from);
    expect(equal.getDate()).toBe(11);
  });

  it('handles month and year rollover', () => {
    const from = new Date(2026, 11, 31, 23, 30, 0, 0);
    const next = nextDailyRun(0, 15, from);
    expect(next.getFullYear()).toBe(2027);
    expect(next.getMonth()).toBe(0);
    expect(next.getDate()).toBe(1);
    expect(next.getHours()).toBe(0);
    expect(next.getMinutes()).toBe(15);
  });
});

describe('buildAlarmPlan', () => {
  it('returns null for browser start', () => {
    expect(buildAlarmPlan({ mode: 'startup', hour: 9, minute: 0 })).toBeNull();
  });

  it('builds periodic alarms for interval modes', () => {
    expect(buildAlarmPlan({ mode: 'hourly', hour: 9, minute: 0 })).toEqual({ periodInMinutes: 60 });
    expect(buildAlarmPlan({ mode: 'every6h', hour: 9, minute: 0 })).toEqual({ periodInMinutes: 360 });
    expect(buildAlarmPlan({ mode: 'every12h', hour: 9, minute: 0 })).toEqual({ periodInMinutes: 720 });
  });

  it('builds a daily alarm at the next local run', () => {
    const from = new Date(2026, 5, 10, 8, 0, 0, 0);
    const plan = buildAlarmPlan({ mode: 'daily', hour: 9, minute: 30 }, from);
    const expected = new Date(2026, 5, 10, 9, 30, 0, 0).getTime();
    expect(plan).toEqual({ when: expected, periodInMinutes: 1440 });
  });
});

describe('registerSchedule', () => {
  beforeEach(() => {
    __resetBrowserMock();
  });

  it('creates the ClaimCove alarm for interval schedules', async () => {
    const plan = await registerSchedule({ mode: 'every6h', hour: 0, minute: 0 });
    expect(plan).toEqual({ periodInMinutes: 360 });
    expect(__alarms.get(SCHEDULE_ALARM)).toMatchObject({ name: SCHEDULE_ALARM, periodInMinutes: 360 });
    expect(isScheduleAlarm(SCHEDULE_ALARM)).toBe(true);
    expect(isScheduleAlarm('something-else')).toBe(false);
  });

  it('replaces an older alarm instead of stacking alarms', async () => {
    await registerSchedule({ mode: 'hourly', hour: 0, minute: 0 });
    await registerSchedule({ mode: 'every12h', hour: 0, minute: 0 });
    expect(__alarms.size).toBe(1);
    expect(__alarms.get(SCHEDULE_ALARM)?.periodInMinutes).toBe(720);
  });

  it('clears the alarm for browser-start mode', async () => {
    await registerSchedule({ mode: 'hourly', hour: 0, minute: 0 });
    const plan = await registerSchedule({ mode: 'startup', hour: 0, minute: 0 });
    expect(plan).toBeNull();
    expect(__alarms.size).toBe(0);
  });

  it('clearSchedule removes the alarm', async () => {
    await registerSchedule({ mode: 'daily', hour: 9, minute: 0 });
    await clearSchedule();
    expect(__alarms.has(SCHEDULE_ALARM)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  addDaysToDateString,
  dateToUtcNoonMs,
  diffCalendarDays,
  isValidDateString,
  normalizeToDateString,
  utcNoonMsToDate,
} from '../shared/dates';

describe('YYYY-MM-DD and UTC noon time-axis helpers', () => {
  it('converts YYYY-MM-DD to exact UTC noon epoch ms and round-trips losslessly', () => {
    const ms = dateToUtcNoonMs('2026-03-29'); // Europe/Warsaw DST spring-forward day
    expect(ms).toBe(Date.UTC(2026, 2, 29, 12, 0, 0, 0));
    expect(utcNoonMsToDate(ms)).toBe('2026-03-29');
  });

  it('spaces uneven snapshot dates proportionally without DST off-by-one drift', () => {
    const d1 = '2026-03-28';
    const d2 = '2026-03-30'; // crosses March 29 DST switch
    const d3 = '2026-04-07';

    expect(diffCalendarDays(d1, d2)).toBe(2);
    expect(diffCalendarDays(d2, d3)).toBe(8);
    expect((dateToUtcNoonMs(d3) - dateToUtcNoonMs(d2)) / (dateToUtcNoonMs(d2) - dateToUtcNoonMs(d1))).toBe(4);
    expect(addDaysToDateString('2026-10-24', 3)).toBe('2026-10-27'); // crosses Oct 25 DST fall-back
  });

  it('validates real calendar dates strictly', () => {
    expect(isValidDateString('2024-02-29')).toBe(true); // leap year
    expect(isValidDateString('2026-02-29')).toBe(false); // non-leap year
    expect(isValidDateString('2026-13-01')).toBe(false);
    expect(isValidDateString('2026-04-31')).toBe(false);
    expect(isValidDateString('2026-04-15T00:00:00.000Z')).toBe(false);
  });

  it('normalizes Warsaw midnight UTC ISO timestamps and Firestore Timestamps without day shift', () => {
    // Midnight March 15 in Warsaw (CET, UTC+1) serialized as ISO UTC is 2025-03-14T23:00:00.000Z
    expect(normalizeToDateString('2025-03-14T23:00:00.000Z', 'Europe/Warsaw')).toBe('2025-03-15');
    // Midnight July 15 in Warsaw (CEST, UTC+2) serialized as ISO UTC is 2025-07-14T22:00:00.000Z
    expect(normalizeToDateString('2025-07-14T22:00:00.000Z', 'Europe/Warsaw')).toBe('2025-07-15');
    // Pure YYYY-MM-DD passes straight through
    expect(normalizeToDateString('2025-11-02')).toBe('2025-11-02');
    // Firestore Timestamp duck-type
    const fakeFirestoreTs = {
      toDate: () => new Date('2025-07-14T22:00:00.000Z'),
    };
    expect(normalizeToDateString(fakeFirestoreTs, 'Europe/Warsaw')).toBe('2025-07-15');
  });
});

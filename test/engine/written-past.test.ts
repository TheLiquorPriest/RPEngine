// A time gone by as it is written (`writtenPast`): a date as the engine shows one, in the calendar's own names, read back to the same
// moment; a stamp and a date alone; a span ago, in minutes, hours and days or in the calendar's months and years; yesterday; a clock
// time as the last one before now; nothing after now. Every date here is invented.

import { describe, expect, test } from "bun:test";
import { calendarOf, clockAt, dateAt, formatClock, formatDay } from "../../src/engine/calendar";
import { writtenPast } from "../../src/engine/time";
import { baseWorld } from "../packs/support";

const DAY = 1440;
/** Thu 5 Nov 2026, 2:00 PM on the base world's calendar, whose epoch is Fri 16 Oct 2026, midnight. */
const NOW = 20 * DAY + 14 * 60;

describe("a time gone by, as it is written", () => {
  const cal = calendarOf(baseWorld());
  const past = (said: string, offset = 0): number | null => writtenPast(cal, NOW, said, () => offset);

  test("a date as the engine shows one reads back to its moment, and a day alone to its start", () => {
    expect(formatClock(cal, NOW)).toBe("Thu 5 Nov 2026, 2:00 PM");
    for (const at of [0, 3 * DAY + 8 * 60 + 5, 19 * DAY + 23 * 60 + 59, NOW]) {
      expect(past(formatClock(cal, at))).toBe(at);
      expect(past(formatDay(cal, at))).toBe(Math.floor(at / DAY) * DAY);
    }
    expect(past("Mon 19 Oct 2026, 8:05 AM")).toBe(3 * DAY + 8 * 60 + 5);
    expect(past("Monday 19 October 2026 at 20:15")).toBe(3 * DAY + 20 * 60 + 15);
    expect(past("19 oct 2026")).toBe(3 * DAY);
    // A weekday that is not the date's reads as nothing.
    expect(past("Tue 19 Oct 2026")).toBeNull();
    expect(past("31 Nov 2026")).toBeNull();
  });

  test("a stamp, and a date alone as the start of its day", () => {
    expect(past("2026-10-19 08:05")).toBe(3 * DAY + 8 * 60 + 5);
    expect(past("2026-10-19")).toBe(3 * DAY);
    expect(past("2026-13-01")).toBeNull();
  });

  test("a span ago, in lengths or in the calendar's months and years", () => {
    expect(past("two hours ago")).toBe(NOW - 120);
    expect(past("3 days earlier")).toBe(NOW - 3 * DAY);
    expect(past("an hour and a half before")).toBe(NOW - 90);
    expect(past("a week ago")).toBe(NOW - 7 * DAY);
    expect(past("a month ago")).toBe(past("Mon 5 Oct 2026, 2:00 PM"));
    expect(past("two years ago")).toBe(past("2024-11-05 14:00"));
    expect(past("a while ago")).toBeNull();
  });

  test("yesterday, and a clock time as the last one before now", () => {
    expect(past("yesterday")).toBe(19 * DAY);
    expect(past("yesterday at 10pm")).toBe(19 * DAY + 22 * 60);
    expect(past("noon")).toBe(20 * DAY + 12 * 60);
    expect(past("10pm")).toBe(19 * DAY + 22 * 60);
    expect(past("at 14:00")).toBe(NOW);
  });

  test("a part of the day gone by, this day's or the last one's; today; the day before yesterday", () => {
    expect(past("last night")).toBe(20 * DAY);
    expect(past("last evening")).toBe(19 * DAY + 18 * 60);
    expect(past("last morning")).toBe(20 * DAY + 6 * 60);
    expect(past("this morning")).toBe(20 * DAY + 6 * 60);
    expect(past("this afternoon")).toBe(20 * DAY + 12 * 60);
    // This evening is still to come at two in the afternoon; the calendar's night of today began at midnight.
    expect(past("this evening")).toBeNull();
    expect(past("tonight")).toBe(20 * DAY);
    expect(past("today")).toBe(20 * DAY);
    expect(past("earlier today")).toBe(20 * DAY);
    expect(past("the day before yesterday")).toBe(18 * DAY);
    expect(past("the day before yesterday at 10pm")).toBe(18 * DAY + 22 * 60);
    expect(past("the day before yesterday evening")).toBe(18 * DAY + 18 * 60);
    expect(past("last week")).toBe(NOW - 7 * DAY);
    expect(past("last month")).toBe(past("a month ago"));
    expect(past("last year")).toBe(past("a year ago"));
    expect(past("last fortnight")).toBeNull();
    expect(past("this 10pm")).toBeNull();
  });

  test("a weekday, short or in full, alone, after on or after last: the last such day before today, never today; with a time or a part of the day, that time of it", () => {
    // Today is a Thursday.
    expect(past("Tuesday")).toBe(18 * DAY);
    expect(past("on Tue")).toBe(18 * DAY);
    expect(past("last Tuesday")).toBe(18 * DAY);
    expect(past("Thursday")).toBe(13 * DAY);
    expect(past("Wednesday evening")).toBe(19 * DAY + 18 * 60);
    expect(past("on Tuesday at 9")).toBe(18 * DAY + 9 * 60);
    expect(past("Monday at 10pm")).toBe(17 * DAY + 22 * 60);
    expect(past("Tuesday in the morning")).toBe(18 * DAY + 6 * 60);
    expect(past("next Tuesday")).toBeNull();
    expect(past("Tuesday at 25")).toBeNull();
  });

  test("nothing after now is read, and a written time at a place is that place's", () => {
    expect(past(formatClock(cal, NOW + 1))).toBeNull();
    expect(past("2027-01-01")).toBeNull();
    expect(past("in two hours")).toBeNull();
    // An hour ahead of the clock's home zone, half past two there is half past one by the world's clock.
    expect(past("Thu 5 Nov 2026, 2:30 PM", 60)).toBe(NOW - 30);
    expect(past("Thu 5 Nov 2026, 3:30 PM", 60)).toBeNull();
  });

  test("a custom calendar's own names are read", () => {
    const world = baseWorld();
    world.calendar = { ...world.calendar, system: "custom", epoch: "0100-02-01T06:00", custom: { monthLengths: [10, 20], monthNames: ["Frost", "Thaw"], weekdayNames: ["A", "B", "C"] } };
    const custom = calendarOf(world);
    for (const at of [0, 5 * DAY + 60, 19 * DAY]) expect(writtenPast(custom, NOW, formatClock(custom, at))).toBe(at);
    expect(writtenPast(custom, NOW, "Thaw 1 0100")).toBeNull();
    // Its own weekdays: the last of each before today, at the start of its day or at the time written after it.
    const today = dateAt(custom, NOW).dayIndex;
    for (const [n, name] of ["A", "B", "C"].entries()) {
      const at = writtenPast(custom, NOW, `last ${name}`) ?? Number.NaN;
      const day = dateAt(custom, at);
      expect([day.weekday, day.minuteOfDay, day.dayIndex < today, day.dayIndex >= today - 3]).toEqual([n, 0, true, true]);
      expect(writtenPast(custom, NOW, `on ${name} at 9`)).toBe(clockAt(custom, day.dayIndex, 9 * 60));
    }
  });
});

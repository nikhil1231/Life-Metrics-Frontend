import { describe, expect, it } from "vitest";
import { isoDateToGoogleSerial as serialOf } from "./date";
import {
  bucketAverages,
  changeBetween,
  compareGroups,
  correlate,
  daysIn,
  longestStreak,
  mergeDays,
  pairsFor,
  previousRange,
  resolveRange,
  rollingAverage,
  rowsToDays,
  timeBuckets,
  weekdayOf,
  type InsightDay,
} from "./insights";
import { createEmptyDraft } from "./records";

const day = (serial: number, mood: number, sleep = mood, extra: Partial<InsightDay> = {}): InsightDay => ({
  serial, scores: { mood, sleep }, quality: null, j: "", ...extra,
});
const mapOf = (days: InsightDay[]) => new Map(days.map((item) => [item.serial, item]));

describe("insights maths", () => {
  it("reads sheet rows, skipping headers, blank days and out-of-range scores", () => {
    const serial = serialOf("2026-12-28");
    const days = rowsToDays([
      ["Date", "Discomfort"],
      [serial, 5, "", 99, 8, "", "", "", "", "", "", 7.5, "Y", "", "", "", "", "Good"],
      [serial + 1],
    ]);
    expect(days).toEqual([{ serial, scores: { discomfort: 5, exercise: 8, mood: 7.5 }, quality: 4, j: "Y" }]);
  });

  it("lays newer and pending device saves over the sheet, but not older ones", () => {
    const local = (date: string, mood: string, status: "pending" | "synced", updatedAt: number) => {
      const draft = createEmptyDraft(date);
      draft.scores.mood = mood;
      return { draft, rowNumber: 1, status, revision: 1, fingerprint: "", updatedAt };
    };
    const sheet = ["2026-12-01", "2026-12-02", "2026-12-03"].map((date) => day(serialOf(date), 5));
    const days = mergeDays(sheet, 100, {
      "2026-12-01": local("2026-12-01", "9", "pending", 50),
      "2026-12-02": local("2026-12-02", "9", "synced", 50),
      "2026-12-03": local("2026-12-03", "9", "synced", 150),
    });
    expect([...days.values()].map((item) => item.scores.mood)).toEqual([9, 5, 9]);
  });

  it("resolves time frames and the stretch before them", () => {
    const today = "2026-12-28";
    const end = serialOf(today);
    const days = mapOf([day(end - 400, 5), day(end, 6)]);
    const range = resolveRange({ id: "30d", from: "", to: "" }, today, days);
    expect(range).toEqual({ start: end - 29, end });
    expect(previousRange({ id: "30d", from: "", to: "" }, range)).toEqual({ start: end - 59, end: end - 30 });
    const all = resolveRange({ id: "all", from: "", to: "" }, today, days);
    expect(all.start).toBe(end - 400);
    expect(previousRange({ id: "all", from: "", to: "" }, all)).toBeNull();
    expect(resolveRange({ id: "custom", from: "2026-02-10", to: "2026-02-01" }, today, days))
      .toEqual({ start: serialOf("2026-02-01"), end: serialOf("2026-02-10") });
    expect(daysIn(days, range)).toHaveLength(1);
  });

  it("averages over trailing windows and leaves gaps where little was logged", () => {
    const days = mapOf([1, 2, 3, 20].map((serial) => day(serial, serial === 20 ? 9 : serial)));
    const averages = rollingAverage(days, "mood", { start: 1, end: 20 }, 7);
    expect(averages[2]).toBe(2);
    expect(averages[1]).toBeNull();
    expect(averages[19]).toBeNull();
    expect(bucketAverages([...days.values()], "mood", { start: 1, end: 20 }, 2)).toEqual([2, 9]);
  });

  it("knows weekdays, streaks and thin comparisons", () => {
    expect(weekdayOf(serialOf("2026-12-28"))).toBe(0);
    expect(weekdayOf(serialOf("2026-12-27"))).toBe(6);
    expect(longestStreak([1, 2, 3, 7, 8].map((serial) => day(serial, 5)))).toBe(3);
    expect(changeBetween([5, 5], [4, 4])).toBeNull();
    expect(changeBetween([6, 6, 6, 6, 6], [4, 4, 4, 4, 4])).toBe(2);
  });

  it("correlates same-day and next-day pairs, refusing thin or flat data", () => {
    const scores = Array.from({ length: 30 }, (_, index) => ((index * 7) % 10) + 1);
    // Mood follows the previous day's sleep exactly.
    const days = mapOf(scores.map((sleep, index) => day(index + 1, scores[index - 1] ?? 5, sleep)));
    const range = { start: 1, end: 30 };
    const next = correlate(pairsFor(days, range, "sleep", "mood", 1));
    expect(next?.r).toBeCloseTo(1);
    expect(next?.n).toBe(29);
    expect(Math.abs(correlate(pairsFor(days, range, "sleep", "mood", 0))!.r)).toBeLessThan(0.7);
    expect(correlate(pairsFor(days, { start: 1, end: 10 }, "sleep", "mood", 0))).toBeNull();
    expect(correlate(Array.from({ length: 20 }, (_, x) => ({ x, y: 5 })))).toBeNull();
  });

  it("ranks the biggest gaps between two groups of days first", () => {
    const good = Array.from({ length: 5 }, (_, index) => day(index, 8, 6));
    const bad = Array.from({ length: 5 }, (_, index) => day(index + 10, 3, 5));
    expect(compareGroups(good, bad).map((gap) => gap.key)).toEqual(["mood", "sleep"]);
  });

  it.each([[30], [90], [182], [365], [1200], [2600]])("splits %i days into buckets that cover every day once", (length) => {
    const end = serialOf("2026-12-28");
    const range = { start: end - length + 1, end };
    const buckets = timeBuckets(range);
    expect(buckets[0].start).toBe(range.start);
    expect(buckets[buckets.length - 1].end).toBe(end);
    buckets.slice(1).forEach((bucket, index) => expect(bucket.start).toBe(buckets[index].end + 1));
    expect(buckets.length).toBeLessThanOrEqual(16);
    expect(new Set(buckets.map((bucket) => bucket.label)).size).toBe(buckets.length);
  });
});

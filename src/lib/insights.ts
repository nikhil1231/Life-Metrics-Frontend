import { googleSerialToIsoDate, isoDateToGoogleSerial } from "./date";
import { rowToDraft } from "./records";
import type { LocalRecord } from "../services/localRecords";
import {
  METRIC_KEYS,
  METRIC_LABELS,
  QUALITY_VALUES,
  type JValue,
  type LifeMetricDraft,
  type MetricKey,
} from "../types";

/** One logged day. `serial` is the Google Sheets day number, which makes date maths plain integer maths. */
export type InsightDay = {
  serial: number;
  scores: Partial<Record<MetricKey, number>>;
  /** 1 (Awful) to 5 (Amazing). */
  quality: number | null;
  j: JValue | "";
};

export type DayMap = Map<number, InsightDay>;

/** Anything that can be charted per day: the eleven scores, plus quality of day. */
export type VariableKey = MetricKey | "quality";
export const VARIABLE_KEYS: readonly VariableKey[] = [...METRIC_KEYS, "quality"];
export const VARIABLE_LABELS: Record<VariableKey, string> = { ...METRIC_LABELS, quality: "Quality of day" };

const HIGHER_IS_WORSE: ReadonlySet<VariableKey> = new Set<VariableKey>(["discomfort", "panic"]);
export const isHigherWorse = (key: VariableKey): boolean => HIGHER_IS_WORSE.has(key);

export const valueOf = (day: InsightDay | undefined, key: VariableKey): number | null =>
  (key === "quality" ? day?.quality : day?.scores[key]) ?? null;

export const formatValue = (key: VariableKey, value: number): string =>
  key === "quality" && Number.isInteger(value)
    ? QUALITY_VALUES[value - 1] ?? String(value)
    : String(Math.round(value * 10) / 10);

export const draftToDay = (draft: LifeMetricDraft): InsightDay | null => {
  const day: InsightDay = {
    serial: isoDateToGoogleSerial(draft.date),
    scores: {},
    quality: draft.quality ? QUALITY_VALUES.indexOf(draft.quality) + 1 : null,
    j: draft.j,
  };
  METRIC_KEYS.forEach((key) => {
    const raw = draft.scores[key].trim();
    const value = Number(raw);
    if (raw !== "" && Number.isFinite(value) && value >= 0 && value <= 10) day.scores[key] = value;
  });
  const isEmpty = Object.keys(day.scores).length === 0 && day.quality === null && day.j === "";
  return isEmpty ? null : day;
};

/** Reads the sheet's A:R rows, skipping headers and days with nothing filled in. */
export const rowsToDays = (rows: unknown[][]): InsightDay[] =>
  rows.flatMap((row) => {
    const serial = row[0];
    if (typeof serial !== "number" || !Number.isFinite(serial)) return [];
    const day = draftToDay(rowToDraft(googleSerialToIsoDate(serial), row));
    return day ? [day] : [];
  });

/** The sheet's days, with anything saved on this device since they were fetched laid over the top. */
export const mergeDays = (
  sheetDays: InsightDay[],
  fetchedAt: number,
  local: Record<string, LocalRecord>,
): DayMap => {
  const days: DayMap = new Map(sheetDays.map((day) => [day.serial, day]));
  Object.values(local).forEach((record) => {
    if (record.status !== "pending" && record.updatedAt <= fetchedAt) return;
    const serial = isoDateToGoogleSerial(record.draft.date);
    const day = draftToDay(record.draft);
    if (day) days.set(serial, day);
    else days.delete(serial);
  });
  return days;
};

export type Range = { start: number; end: number };
export const FRAME_PRESETS = [
  { id: "30d", label: "30 days", days: 30 },
  { id: "90d", label: "90 days", days: 90 },
  { id: "6m", label: "6 months", days: 182 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "all", label: "All time", days: null },
] as const;
export type FrameId = (typeof FRAME_PRESETS)[number]["id"] | "custom";
export type TimeFrame = { id: FrameId; from: string; to: string };

export const rangeLength = ({ start, end }: Range): number => end - start + 1;

export const resolveRange = (frame: TimeFrame, today: string, days: DayMap): Range => {
  const end = isoDateToGoogleSerial(today);
  if (frame.id === "custom" && frame.from && frame.to) {
    const from = isoDateToGoogleSerial(frame.from);
    const to = isoDateToGoogleSerial(frame.to);
    return { start: Math.min(from, to), end: Math.max(from, to) };
  }
  const length = FRAME_PRESETS.find((preset) => preset.id === frame.id)?.days;
  if (length) return { start: end - length + 1, end };
  let first = end;
  days.forEach((_, serial) => { if (serial < first) first = serial; });
  return { start: first, end };
};

/** The equally long stretch just before a range, for "vs before" comparisons. All time has none. */
export const previousRange = (frame: TimeFrame, range: Range): Range | null =>
  frame.id === "all" ? null : { start: range.start - rangeLength(range), end: range.start - 1 };

export const daysIn = (days: DayMap, { start, end }: Range): InsightDay[] =>
  [...days.values()]
    .filter((day) => day.serial >= start && day.serial <= end)
    .sort((left, right) => left.serial - right.serial);

export const mean = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;

export const valuesOf = (days: InsightDay[], key: VariableKey): number[] =>
  days.map((day) => valueOf(day, key)).filter((value): value is number => value !== null);

const MIN_DAYS_TO_COMPARE = 5;

/** How far an average moved between two stretches, or null when either is too thin to say. */
export const changeBetween = (current: number[], previous: number[]): number | null => {
  if (current.length < MIN_DAYS_TO_COMPARE || previous.length < MIN_DAYS_TO_COMPARE) return null;
  return mean(current)! - mean(previous)!;
};

export const longestStreak = (days: InsightDay[]): number => {
  let longest = 0;
  let current = 0;
  days.forEach((day, index) => {
    current = index > 0 && days[index - 1].serial === day.serial - 1 ? current + 1 : 1;
    longest = Math.max(longest, current);
  });
  return longest;
};

export const smoothingWindow = (length: number): number => (length <= 100 ? 7 : length <= 200 ? 14 : 30);

/** Trailing average per day of the range; null where under a third of the window was logged. */
export const rollingAverage = (days: DayMap, key: VariableKey, range: Range, window: number): (number | null)[] =>
  Array.from({ length: rangeLength(range) }, (_, index) => {
    const values: number[] = [];
    for (let serial = range.start + index - window + 1; serial <= range.start + index; serial += 1) {
      const value = valueOf(days.get(serial), key);
      if (value !== null) values.push(value);
    }
    return values.length * 3 >= window ? mean(values) : null;
  });

/** Averages over `count` equal slices of the range, for sparklines. */
export const bucketAverages = (days: InsightDay[], key: VariableKey, range: Range, count: number): (number | null)[] => {
  const buckets: number[][] = Array.from({ length: Math.min(count, rangeLength(range)) }, () => []);
  days.forEach((day) => {
    const value = valueOf(day, key);
    if (value === null) return;
    buckets[Math.floor(((day.serial - range.start) / rangeLength(range)) * buckets.length)].push(value);
  });
  return buckets.map(mean);
};

/** 0 = Monday. Serial 0 (30 Dec 1899) was a Saturday. */
export const weekdayOf = (serial: number): number => (((serial + 5) % 7) + 7) % 7;

export type Correlation = { r: number; n: number };
export type Pair = { x: number; y: number };
export const MIN_PAIRS = 14;

/** Values of `x` against `y` on the same day, or `y` `lag` days later. */
export const pairsFor = (days: DayMap, range: Range, x: VariableKey, y: VariableKey, lag: number): Pair[] =>
  daysIn(days, { start: range.start, end: range.end - lag }).flatMap((day) => {
    const left = valueOf(day, x);
    const right = valueOf(days.get(day.serial + lag), y);
    return left === null || right === null ? [] : [{ x: left, y: right }];
  });

const sums = (pairs: Pair[]) => {
  const mx = mean(pairs.map((pair) => pair.x)) ?? 0;
  const my = mean(pairs.map((pair) => pair.y)) ?? 0;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  pairs.forEach(({ x, y }) => {
    xx += (x - mx) ** 2;
    yy += (y - my) ** 2;
    xy += (x - mx) * (y - my);
  });
  return { mx, my, xx, yy, xy };
};

/** Pearson's r, or null when there are too few days or one side never changes. */
export const correlate = (pairs: Pair[]): Correlation | null => {
  if (pairs.length < MIN_PAIRS) return null;
  const { xx, yy, xy } = sums(pairs);
  return xx < 1e-9 || yy < 1e-9 ? null : { r: xy / Math.sqrt(xx * yy), n: pairs.length };
};

export const trendLine = (pairs: Pair[]): { slope: number; intercept: number } | null => {
  const { mx, my, xx, xy } = sums(pairs);
  return xx < 1e-9 ? null : { slope: xy / xx, intercept: my - (xy / xx) * mx };
};

export const describeStrength = (r: number): string => {
  const size = Math.abs(r);
  return size < 0.15 ? "no real link" : size < 0.3 ? "a weak link" : size < 0.5 ? "a moderate link" : "a strong link";
};

export type GroupGap = { key: MetricKey; a: number; b: number };

/** Each score's average in two groups of days, biggest difference first. */
export const compareGroups = (a: InsightDay[], b: InsightDay[]): GroupGap[] =>
  METRIC_KEYS.flatMap((key) => {
    const left = valuesOf(a, key);
    const right = valuesOf(b, key);
    return left.length < MIN_DAYS_TO_COMPARE || right.length < MIN_DAYS_TO_COMPARE
      ? []
      : [{ key, a: mean(left)!, b: mean(right)! }];
  }).sort((left, right) => Math.abs(right.a - right.b) - Math.abs(left.a - left.b));

const formatSerial = (serial: number, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(
    new Date(`${googleSerialToIsoDate(serial)}T12:00:00Z`),
  );

export const formatDay = (serial: number): string =>
  formatSerial(serial, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const formatDayMonth = (serial: number): string => formatSerial(serial, { day: "numeric", month: "short" });
export const formatMonth = (serial: number): string => formatSerial(serial, { month: "short" });
export const formatMonthYear = (serial: number): string => formatSerial(serial, { month: "short", year: "2-digit" });

/** First-of-month serials inside a range. */
export const monthStarts = ({ start, end }: Range): number[] => {
  const [year, month] = googleSerialToIsoDate(start).split("-").map(Number);
  const starts: number[] = [];
  for (let offset = 0; ; offset += 1) {
    const date = new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
    const serial = isoDateToGoogleSerial(date);
    if (serial > end) return starts;
    if (serial >= start) starts.push(serial);
  }
};

/** Column groups for the "over time" grid: weeks for short frames, then months, then quarters, then years. */
export const timeBuckets = (range: Range): { label: string; start: number; end: number }[] => {
  const length = rangeLength(range);
  let starts: number[];
  let label: (serial: number) => string;
  if (length <= 100) {
    starts = [];
    for (let serial = range.start - weekdayOf(range.start); serial <= range.end; serial += 7) starts.push(serial);
    label = formatDayMonth;
  } else {
    const months = monthStarts(range);
    const [year, month] = googleSerialToIsoDate(range.start).split("-");
    const first = isoDateToGoogleSerial(`${year}-${month}-01`);
    const all = months[0] === first ? months : [first, ...months];
    const monthNumber = (serial: number) => Number(googleSerialToIsoDate(serial).slice(5, 7));
    const step = all.length <= 14 ? 1 : all.length <= 42 ? 3 : 12;
    starts = all.filter((serial, index) => index === 0 || (monthNumber(serial) - 1) % step === 0);
    label = (serial) =>
      step === 1
        ? formatMonthYear(serial)
        : step === 3
          ? `Q${Math.ceil(monthNumber(serial) / 3)} ${googleSerialToIsoDate(serial).slice(2, 4)}`
          : googleSerialToIsoDate(serial).slice(0, 4);
  }
  return starts.map((start, index) => ({
    label: label(start),
    start: Math.max(start, range.start),
    end: Math.min((starts[index + 1] ?? range.end + 1) - 1, range.end),
  }));
};

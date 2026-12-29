import { useEffect, useMemo, useState } from "react";
import { formatDisplayDate, googleSerialToIsoDate, isValidIsoDate } from "../lib/date";
import {
  changeBetween,
  compareGroups,
  correlate,
  daysIn,
  describeStrength,
  formatDay,
  formatValue,
  FRAME_PRESETS,
  isHigherWorse,
  longestStreak,
  mean,
  mergeDays,
  MIN_PAIRS,
  pairsFor,
  previousRange,
  rangeLength,
  resolveRange,
  smoothingWindow,
  timeBuckets,
  valueOf,
  valuesOf,
  VARIABLE_KEYS,
  VARIABLE_LABELS,
  weekdayOf,
  type DayMap,
  type InsightDay,
  type Range,
  type TimeFrame,
  type VariableKey,
} from "../lib/insights";
import type { LocalRecord } from "../services/localRecords";
import { SheetsApiError, type SheetGateway } from "../services/sheets";
import { METRIC_KEYS, METRIC_LABELS, QUALITY_VALUES, type MetricKey } from "../types";
import { CalendarHeatmap, CalendarLegend, Histogram, ScatterChart, Sparkline, TrendChart } from "./charts";
import "../insights.css";

export const INSIGHT_TABS = [
  { id: "overview", label: "Overview" },
  { id: "trends", label: "Trends" },
  { id: "patterns", label: "Patterns" },
  { id: "links", label: "Links" },
] as const;
export type InsightTab = (typeof INSIGHT_TABS)[number]["id"];

const HISTORY_KEY = "life_metrics_history_v1";
const FRAME_KEY = "life_metrics_insights_frame_v1";

type History = { days: InsightDay[]; fetchedAt: number };

const readStored = <T,>(key: string, isValid: (value: T) => boolean): T | null => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
    return parsed && isValid(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
const store = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only a convenience: the page refetches without it.
  }
};

const isFrame = (frame: TimeFrame): boolean =>
  FRAME_PRESETS.some((preset) => preset.id === frame.id) ||
  (frame.id === "custom" && isValidIsoDate(frame.from) && isValidIsoDate(frame.to));

type Props = {
  tab: InsightTab;
  today: string;
  gateway: SheetGateway | null;
  isOnline: boolean;
  pendingCount: number;
  localRecords: Record<string, LocalRecord>;
  onAuthExpired: () => void;
  onOpenDay: (date: string) => void;
};

export const InsightsPage = ({
  tab, today, gateway, isOnline, pendingCount, localRecords, onAuthExpired, onOpenDay,
}: Props) => {
  const [history, setHistory] = useState<History | null>(() =>
    readStored<History>(HISTORY_KEY, (value) => Array.isArray(value.days) && typeof value.fetchedAt === "number"));
  const [error, setError] = useState<string | null>(null);
  const [frame, setFrame] = useState<TimeFrame>(() =>
    readStored(FRAME_KEY, isFrame) ?? { id: "90d", from: "", to: "" });
  const [metric, setMetric] = useState<VariableKey>("mood");
  const [compare, setCompare] = useState<MetricKey | "">("");

  // Refetched once a save has synced, so the charts always end up matching the sheet.
  useEffect(() => {
    if (!gateway || !isOnline || pendingCount > 0) return;
    let active = true;
    const fetchedAt = Date.now();
    gateway
      .loadHistory()
      .then((days) => {
        if (!active) return;
        setHistory({ days, fetchedAt });
        setError(null);
        store(HISTORY_KEY, { days, fetchedAt });
      })
      .catch((reason: unknown) => {
        if (!active) return;
        if (reason instanceof SheetsApiError && reason.code === "auth") onAuthExpired();
        setError(reason instanceof Error ? reason.message : "Could not load your history.");
      });
    return () => {
      active = false;
    };
  }, [gateway, isOnline, onAuthExpired, pendingCount]);

  const days = useMemo(
    () => mergeDays(history?.days ?? [], history?.fetchedAt ?? 0, localRecords),
    [history, localRecords],
  );
  const range = useMemo(() => resolveRange(frame, today, days), [days, frame, today]);
  const inRange = useMemo(() => daysIn(days, range), [days, range]);
  const isLoading = !history && !error && Boolean(gateway) && isOnline;

  const changeFrame = (next: TimeFrame) => {
    setFrame(next);
    if (isFrame(next)) store(FRAME_KEY, next);
  };
  const openTrend = (key: MetricKey) => {
    setMetric(key);
    setCompare("");
    window.location.hash = "#insights/trends";
  };

  return (
    <main className="content insights">
      <div className="insights-top">
        <div>
          <p className="eyebrow">Insights</p>
          <h2>{INSIGHT_TABS.find((item) => item.id === tab)?.label}</h2>
        </div>
        <FramePicker frame={frame} range={range} today={today} onChange={changeFrame} />
      </div>

      <nav className="insight-tabs" aria-label="Insights sections">
        {INSIGHT_TABS.map(({ id, label }) => (
          <a key={id} href={`#insights/${id}`} aria-current={id === tab ? "page" : undefined}>{label}</a>
        ))}
      </nav>

      {error && <p className="notice notice--error" role="alert">{error}{history ? " Showing the last copy on this device." : ""}</p>}
      {!error && !history && !isLoading && (
        <p className="notice insights-notice" role="status">
          Only days saved on this device are shown until Google Sheets is connected.
        </p>
      )}

      {isLoading ? (
        <section className="loading-panel" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <p>Loading your history…</p>
        </section>
      ) : inRange.length === 0 ? (
        <section className="insight-card insight-empty">
          <h3>Nothing logged in this time frame</h3>
          <p>Pick a longer one to see your charts.</p>
        </section>
      ) : tab === "overview" ? (
        <Overview days={days} inRange={inRange} range={range} frame={frame} onOpenTrend={openTrend} />
      ) : tab === "trends" ? (
        <Trends
          days={days}
          inRange={inRange}
          range={range}
          metric={metric === "quality" ? "mood" : metric}
          compare={compare}
          onMetric={setMetric}
          onCompare={setCompare}
        />
      ) : tab === "patterns" ? (
        <Patterns days={days} inRange={inRange} range={range} metric={metric} onMetric={setMetric} onOpenDay={onOpenDay} />
      ) : (
        <Links days={days} inRange={inRange} range={range} />
      )}
    </main>
  );
};

const FramePicker = ({
  frame, range, today, onChange,
}: { frame: TimeFrame; range: Range; today: string; onChange: (frame: TimeFrame) => void }) => {
  const from = googleSerialToIsoDate(range.start);
  const to = googleSerialToIsoDate(range.end);
  return (
    <div className="frame-picker">
      <div className="pill-group" role="group" aria-label="Time frame">
        {FRAME_PRESETS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={frame.id === id} onClick={() => onChange({ id, from: "", to: "" })}>
            {label}
          </button>
        ))}
        <button type="button" aria-pressed={frame.id === "custom"} onClick={() => onChange({ id: "custom", from, to })}>
          Custom
        </button>
      </div>
      {frame.id === "custom" ? (
        <div className="frame-custom">
          <input
            type="date"
            aria-label="From"
            value={frame.from}
            max={today}
            onChange={(event) => event.target.value && onChange({ ...frame, from: event.target.value })}
          />
          <span>to</span>
          <input
            type="date"
            aria-label="To"
            value={frame.to}
            max={today}
            onChange={(event) => event.target.value && onChange({ ...frame, to: event.target.value })}
          />
        </div>
      ) : (
        <p className="frame-range">{formatDay(range.start)} – {formatDay(range.end)}</p>
      )}
    </div>
  );
};

/** An arrow and a number; coloured by whether the move is a good one, not by its direction. */
const Change = ({ value, higherWorse = false, unit = "" }: { value: number | null; higherWorse?: boolean; unit?: string }) => {
  if (value === null) return <span className="change">–</span>;
  const size = unit ? Math.round(Math.abs(value)) : Math.round(Math.abs(value) * 10) / 10;
  if (size === 0) return <span className="change">No change</span>;
  const good = value > 0 !== higherWorse;
  return (
    <span className={`change change--${good ? "good" : "bad"}`}>
      <span aria-hidden="true">{value > 0 ? "▲" : "▼"}</span>
      <span className="sr-only">{value > 0 ? "up" : "down"}</span> {size}{unit}
      <span className="sr-only">{good ? " (better)" : " (worse)"}</span>
    </span>
  );
};

const Overview = ({
  days, inRange, range, frame, onOpenTrend,
}: { days: DayMap; inRange: InsightDay[]; range: Range; frame: TimeFrame; onOpenTrend: (key: MetricKey) => void }) => {
  const before = previousRange(frame, range);
  const previous = before ? daysIn(days, before) : [];
  const versus = before ? `vs the ${rangeLength(range)} days before` : "";
  const mood = valuesOf(inRange, "mood");
  const quality = valuesOf(inRange, "quality");
  const goodShare = (values: number[]) => values.map((value) => (value >= 4 ? 100 : 0));
  const good = mean(goodShare(quality));
  const metrics = METRIC_KEYS.map((key) => ({
    key,
    average: mean(valuesOf(inRange, key)),
    change: changeBetween(valuesOf(inRange, key), valuesOf(previous, key)),
  }));
  const moves = metrics
    .filter((item) => item.change !== null && Math.abs(item.change) >= 0.3)
    .map((item) => ({ ...item, benefit: item.change! * (isHigherWorse(item.key) ? -1 : 1) }))
    .sort((left, right) => right.benefit - left.benefit);
  const best = moves[0]?.benefit > 0 ? moves[0] : null;
  const worst = moves.length > 0 && moves[moves.length - 1].benefit < 0 ? moves[moves.length - 1] : null;
  const describeMove = (move: (typeof moves)[number]) =>
    `${METRIC_LABELS[move.key]} (${move.change! > 0 ? "up" : "down"} ${Math.abs(move.change!).toFixed(1)})`;

  return (
    <>
      <dl className="stat-row">
        <div>
          <dt>Average mood</dt>
          <dd>{mood.length ? mean(mood)!.toFixed(1) : "–"}<small>/10</small></dd>
          {before && <Change value={changeBetween(mood, valuesOf(previous, "mood"))} />}
        </div>
        <div>
          <dt>Good or amazing days</dt>
          <dd>{good === null ? "–" : Math.round(good)}<small>%</small></dd>
          {before && <Change value={changeBetween(goodShare(quality), goodShare(valuesOf(previous, "quality")))} unit=" pts" />}
        </div>
        <div>
          <dt>Days logged</dt>
          <dd>{inRange.length}<small> of {rangeLength(range)}</small></dd>
        </div>
        <div>
          <dt>Longest logging streak</dt>
          <dd>{longestStreak(inRange)}<small> days</small></dd>
        </div>
      </dl>
      {versus && <p className="stat-note">Changes are {versus}.</p>}

      <section className="insight-card" aria-labelledby="metrics-title">
        <header>
          <h3 id="metrics-title">Every score at a glance</h3>
          <p>
            {best && `Most improved: ${describeMove(best)}. `}
            {worst && `Slipped most: ${describeMove(worst)}. `}
            Pick one to see its trend.
          </p>
        </header>
        <ul className="metric-rows">
          {metrics.map(({ key, average, change }) => (
            <li key={key}>
              <button type="button" onClick={() => onOpenTrend(key)}>
                <span className="metric-rows__name">{METRIC_LABELS[key]}</span>
                <Sparkline days={inRange} metric={key} range={range} />
                <strong>{average === null ? "–" : average.toFixed(1)}</strong>
                {before && <Change value={change} higherWorse={isHigherWorse(key)} />}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {quality.length > 0 && (
        <section className="insight-card" aria-labelledby="quality-title">
          <header>
            <h3 id="quality-title">Quality of day</h3>
            <p>{quality.length} rated {quality.length === 1 ? "day" : "days"}</p>
          </header>
          <div className="quality-bar" aria-hidden="true">
            {QUALITY_VALUES.map((label, index) => {
              const count = quality.filter((value) => value === index + 1).length;
              return count > 0 && <span key={label} className={`quality-${index + 1}`} style={{ flexGrow: count }} />;
            })}
          </div>
          <ul className="quality-legend">
            {QUALITY_VALUES.map((label, index) => {
              const count = quality.filter((value) => value === index + 1).length;
              return (
                <li key={label}>
                  <i className={`swatch quality-${index + 1}`} />
                  {label} <strong>{Math.round((count / quality.length) * 100)}%</strong>
                  <small>{count} {count === 1 ? "day" : "days"}</small>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
};

const VariableSelect = <T extends string>({
  label, value, options, onChange,
}: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) => (
  <label className="variable-select">
    <span>{label}</span>
    <select value={value} onChange={(event) => onChange(event.target.value as T)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>
);

const metricOptions = METRIC_KEYS.map((key) => ({ value: key, label: METRIC_LABELS[key] }));
const variableOptions = VARIABLE_KEYS.map((key) => ({ value: key, label: VARIABLE_LABELS[key] }));

const Trends = ({
  days, inRange, range, metric, compare, onMetric, onCompare,
}: {
  days: DayMap;
  inRange: InsightDay[];
  range: Range;
  metric: MetricKey;
  compare: MetricKey | "";
  onMetric: (key: MetricKey) => void;
  onCompare: (key: MetricKey | "") => void;
}) => {
  const smoothing = smoothingWindow(rangeLength(range));
  const second = compare && compare !== metric ? compare : "";
  const keys: MetricKey[] = second ? [metric, second] : [metric];
  const values = valuesOf(inRange, metric);
  const middle = [...values].sort((left, right) => left - right);
  const at = (share: number) => middle[Math.round((middle.length - 1) * share)];
  const scored = inRange.filter((day) => valueOf(day, metric) !== null);
  // The latest day at each extreme.
  const extreme = (target: number) => scored.findLast((day) => valueOf(day, metric) === target)!;

  return (
    <>
      <section className="insight-card" aria-labelledby="trend-title">
        <header className="insight-card__controls insight-card__controls--start">
          <h3 id="trend-title" className="sr-only">{METRIC_LABELS[metric]} over time</h3>
          <VariableSelect label="Show" value={metric} options={metricOptions} onChange={onMetric} />
          <VariableSelect<MetricKey | "">
            label="Compare with"
            value={second}
            options={[{ value: "", label: "Nothing" }, ...metricOptions.filter((option) => option.value !== metric)]}
            onChange={onCompare}
          />
        </header>
        {second && (
          <div className="series-legend">
            {keys.map((key, index) => (
              <span key={key}><i className={`line-key series-fill-${index + 1}`} />{METRIC_LABELS[key]}</span>
            ))}
          </div>
        )}
        <TrendChart days={days} keys={keys} range={range} smoothing={smoothing} />
        <p className="chart-note">
          Line: {smoothing}-day average.{rangeLength(range) <= 200 ? " Dots: single days." : " Hover or tap for single days."}
        </p>
      </section>

      {values.length > 0 && (
        <section className="insight-card" aria-labelledby="spread-title">
          <header>
            <h3 id="spread-title">How often each {METRIC_LABELS[metric].toLowerCase()} score comes up</h3>
            <p>Number of days at each score, rounded.</p>
          </header>
          <div className="spread">
            <Histogram values={values} />
            <dl className="spread__facts">
              <div><dt>Average</dt><dd>{mean(values)!.toFixed(1)}</dd></div>
              <div><dt>Middle half of days</dt><dd>{formatValue(metric, at(0.25))} to {formatValue(metric, at(0.75))}</dd></div>
              <div>
                <dt>Highest</dt>
                <dd>{formatValue(metric, middle[middle.length - 1])} <small>{formatDay(extreme(middle[middle.length - 1]).serial)}</small></dd>
              </div>
              <div>
                <dt>Lowest</dt>
                <dd>{formatValue(metric, middle[0])} <small>{formatDay(extreme(middle[0]).serial)}</small></dd>
              </div>
            </dl>
          </div>
        </section>
      )}
    </>
  );
};

const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** -4..4 on the diverging ramp, reaching full colour at `full`. */
const divergingClass = (value: number, full: number): string =>
  `gap-${Math.min(4, Math.max(-4, Math.round((value / full) * 4))) + 5}`;

const Patterns = ({
  days, inRange, range, metric, onMetric, onOpenDay,
}: {
  days: DayMap;
  inRange: InsightDay[];
  range: Range;
  metric: VariableKey;
  onMetric: (key: VariableKey) => void;
  onOpenDay: (date: string) => void;
}) => {
  const [selected, setSelected] = useState<number | null>(null);
  const [grouping, setGrouping] = useState<"weekday" | "time">("weekday");
  const picked = selected !== null && selected >= range.start && selected <= range.end ? selected : null;
  const pickedValue = picked === null ? null : valueOf(days.get(picked), metric);
  const groups = grouping === "weekday"
    ? WEEKDAY_NAMES.map((label, weekday) => ({ label, days: inRange.filter((day) => weekdayOf(day.serial) === weekday) }))
    : timeBuckets(range).map(({ label, start, end }) => ({
        label,
        days: inRange.filter((day) => day.serial >= start && day.serial <= end),
      }));

  return (
    <>
      <section className="insight-card" aria-labelledby="calendar-title">
        <header className="insight-card__controls">
          <h3 id="calendar-title">Day by day</h3>
          <VariableSelect label="Show" value={metric} options={variableOptions} onChange={onMetric} />
        </header>
        <CalendarHeatmap days={days} metric={metric} range={range} selected={picked} onSelect={setSelected} />
        <CalendarLegend metric={metric} />
        <div className="picked-day" aria-live="polite">
          {picked === null ? (
            <span>Pick a day to open its check-in.</span>
          ) : (
            <>
              <span>
                <strong>{formatDisplayDate(googleSerialToIsoDate(picked))}</strong>
                {" · "}
                {pickedValue === null ? "not logged" : `${VARIABLE_LABELS[metric]} ${formatValue(metric, pickedValue)}`}
              </span>
              <button className="button button--secondary" type="button" onClick={() => onOpenDay(googleSerialToIsoDate(picked))}>
                Open this day
              </button>
            </>
          )}
        </div>
      </section>

      <section className="insight-card" aria-labelledby="rhythm-title">
        <header className="insight-card__controls">
          <div>
            <h3 id="rhythm-title">{grouping === "weekday" ? "Your week" : "Over time"}</h3>
            <p>Average scores, coloured by how much better or worse than usual they are.</p>
          </div>
          <div className="pill-group" role="group" aria-label="Group by">
            <button type="button" aria-pressed={grouping === "weekday"} onClick={() => setGrouping("weekday")}>By weekday</button>
            <button type="button" aria-pressed={grouping === "time"} onClick={() => setGrouping("time")}>Over time</button>
          </div>
        </header>
        <div className="grid-scroll" tabIndex={0} role="region" aria-labelledby="rhythm-title">
          <table className={`heat-table${grouping === "weekday" ? " heat-table--week" : ""}`}>
            <thead>
              <tr><td />{groups.map(({ label }) => <th key={label} scope="col">{label}</th>)}</tr>
            </thead>
            <tbody>
              {METRIC_KEYS.map((key) => {
                const usual = mean(valuesOf(inRange, key));
                return (
                  <tr key={key}>
                    <th scope="row">{METRIC_LABELS[key]}</th>
                    {groups.map((group) => {
                      const values = valuesOf(group.days, key);
                      const average = mean(values);
                      return average === null || usual === null ? (
                        <td key={group.label} className="heat-none">–</td>
                      ) : (
                        <td
                          key={group.label}
                          className={divergingClass((average - usual) * (isHigherWorse(key) ? -1 : 1), 1.5)}
                          title={`${METRIC_LABELS[key]}, ${group.label}: ${average.toFixed(1)} (usually ${usual.toFixed(1)}, ${values.length} days)`}
                        >
                          {average.toFixed(1)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <GapLegend low="1.5 worse than usual" high="1.5 better" />
      </section>
    </>
  );
};

const GapLegend = ({ low, high }: { low: string; high: string }) => (
  <div className="heat-legend">
    <span>
      {low}
      <span className="heat-legend__ramp">
        {Array.from({ length: 9 }, (_, index) => <i key={index} className={`swatch gap-${index + 1}`} />)}
      </span>
      {high}
    </span>
  </div>
);

const formatR = (r: number): string => Math.abs(r) < 0.05 ? "0" : `${r < 0 ? "−" : ""}${Math.abs(r).toFixed(1).replace(/^0/, "")}`;

const Links = ({ days, inRange, range }: { days: DayMap; inRange: InsightDay[]; range: Range }) => {
  const [lag, setLag] = useState(0);
  const [chosen, setChosen] = useState<{ x: VariableKey; y: VariableKey } | null>(null);
  const [split, setSplit] = useState<"quality" | "j">("quality");

  const matrix = useMemo(
    () => VARIABLE_KEYS.map((y) => VARIABLE_KEYS.map((x) =>
      x === y && lag === 0 ? null : correlate(pairsFor(days, range, x, y, lag)))),
    [days, lag, range],
  );
  const strongest = VARIABLE_KEYS.flatMap((y, row) => VARIABLE_KEYS.flatMap((x, column) => {
    const link = matrix[row][column];
    return link && (lag === 0 ? column < row : column !== row) ? [{ x, y, ...link }] : [];
  })).sort((left, right) => Math.abs(right.r) - Math.abs(left.r)).slice(0, 4);

  const pair = chosen ?? strongest[0] ?? null;
  const pairs = pair ? pairsFor(days, range, pair.x, pair.y, lag) : [];
  const link = correlate(pairs);
  const later = lag === 1 ? " the next day" : "";
  const nameY = (key: VariableKey) => `${VARIABLE_LABELS[key]}${later}`;

  const groups = split === "quality"
    ? {
        a: { label: "Good or amazing days", days: inRange.filter((day) => (day.quality ?? 0) >= 4) },
        b: { label: "Bad or awful days", days: inRange.filter((day) => day.quality !== null && day.quality <= 2) },
      }
    : {
        a: { label: "J: yes", days: inRange.filter((day) => day.j === "Y") },
        b: { label: "J: no", days: inRange.filter((day) => day.j === "N") },
      };
  const gaps = compareGroups(groups.a.days, groups.b.days);

  return (
    <>
      <section className="insight-card" aria-labelledby="links-title">
        <header className="insight-card__controls">
          <div>
            <h3 id="links-title">What moves together</h3>
            <p>1 means two scores always rise together, −1 that they go opposite ways. It doesn’t prove a cause.</p>
          </div>
          <div className="pill-group" role="group" aria-label="Compare scores">
            {["Same day", "Next day"].map((label, value) => (
              <button key={label} type="button" aria-pressed={lag === value} onClick={() => { setLag(value); setChosen(null); }}>
                {label}
              </button>
            ))}
          </div>
        </header>

        {!pair ? (
          <p className="insight-empty">Links need at least {MIN_PAIRS} logged days. Pick a longer time frame.</p>
        ) : (
          <>
            <ul className="link-chips" aria-label="Strongest links">
              {strongest.map(({ x, y, r }) => (
                <li key={`${x}${y}`}>
                  <button type="button" aria-pressed={pair.x === x && pair.y === y} onClick={() => setChosen({ x, y })}>
                    {VARIABLE_LABELS[x]} {lag === 1 ? "→" : "&"} {VARIABLE_LABELS[y]} <strong>{formatR(r)}</strong>
                  </button>
                </li>
              ))}
            </ul>
            <div className="links-layout">
              <div className="links-layout__matrix">
                <div className="grid-scroll" tabIndex={0} role="region" aria-label="All links">
                  <table className="heat-table heat-table--links">
                    <thead>
                      <tr>
                        <td>{lag === 1 && <>Today →<br />Next day ↓</>}</td>
                        {VARIABLE_KEYS.map((x, column) => (lag === 1 || column < VARIABLE_KEYS.length - 1) && (
                          <th key={x} scope="col"><span>{VARIABLE_LABELS[x]}</span></th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {VARIABLE_KEYS.map((y, row) => (lag === 1 || row > 0) && (
                        <tr key={y}>
                          <th scope="row">{VARIABLE_LABELS[y]}</th>
                          {VARIABLE_KEYS.map((x, column) => {
                            if (lag === 0 && column >= row) return null; // the mirror image of the other half
                            const cell = matrix[row][column];
                            return (
                              <td key={x} className={cell ? divergingClass(cell.r, 0.7) : "heat-none"}>
                                {cell && (
                                  <button
                                    type="button"
                                    aria-pressed={pair.x === x && pair.y === y}
                                    aria-label={`${VARIABLE_LABELS[x]} and ${nameY(y)}: ${cell.r.toFixed(2)}`}
                                    title={`${VARIABLE_LABELS[x]} and ${nameY(y)}: ${cell.r.toFixed(2)}`}
                                    onClick={() => setChosen({ x, y })}
                                  >
                                    {formatR(cell.r)}
                                  </button>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <GapLegend low="Opposite ways" high="Together" />
              </div>
              <div className="links-layout__pair">
                <h4>{VARIABLE_LABELS[pair.x]} and {nameY(pair.y).toLowerCase()}</h4>
                <p>
                  {link
                    ? `${describeStrength(link.r).replace(/^./, (letter) => letter.toUpperCase())} over ${link.n} days${
                        Math.abs(link.r) < 0.15
                          ? "."
                          : `: when ${VARIABLE_LABELS[pair.x].toLowerCase()} is higher, ${VARIABLE_LABELS[pair.y].toLowerCase()} tends to be ${link.r > 0 ? "higher" : "lower"}${later}.`
                      }`
                    : "Not enough days to say in this time frame."}
                </p>
                <ScatterChart pairs={pairs} x={pair.x} y={pair.y} yLabel={nameY(pair.y)} />
                <p className="chart-note">Bigger circles are more days.</p>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="insight-card" aria-labelledby="split-title">
        <header className="insight-card__controls">
          <div>
            <h3 id="split-title">{split === "quality" ? "What good days look like" : "Days with and without J"}</h3>
            <p>Average scores, biggest difference first.</p>
          </div>
          <div className="pill-group" role="group" aria-label="Split days by">
            <button type="button" aria-pressed={split === "quality"} onClick={() => setSplit("quality")}>Good vs bad</button>
            <button type="button" aria-pressed={split === "j"} onClick={() => setSplit("j")}>J</button>
          </div>
        </header>
        {gaps.length === 0 ? (
          <p className="insight-empty">Needs at least 5 days of each kind. Pick a longer time frame.</p>
        ) : (
          <>
            <div className="series-legend">
              {[groups.a, groups.b].map((group, index) => (
                <span key={group.label}><i className={`dot-key series-fill-${index + 1}`} />{group.label} ({group.days.length})</span>
              ))}
            </div>
            <ul className="dumbbells">
              {gaps.map(({ key, a, b }) => (
                <li key={key} aria-label={`${METRIC_LABELS[key]}: ${a.toFixed(1)} against ${b.toFixed(1)}`}>
                  <span>{METRIC_LABELS[key]}</span>
                  <span className="dumbbell" aria-hidden="true">
                    <i className="dumbbell__bar" style={{ left: `${Math.min(a, b) * 10}%`, width: `${Math.abs(a - b) * 10}%` }} />
                    <i className="dumbbell__dot series-fill-2" style={{ left: `${b * 10}%` }} />
                    <i className="dumbbell__dot series-fill-1" style={{ left: `${a * 10}%` }} />
                  </span>
                  <span className="dumbbells__values" aria-hidden="true"><strong>{a.toFixed(1)}</strong> vs {b.toFixed(1)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
};

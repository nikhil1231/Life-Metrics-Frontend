import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import {
  bucketAverages,
  formatDay,
  formatDayMonth,
  formatMonth,
  formatMonthYear,
  formatValue,
  isHigherWorse,
  monthStarts,
  rangeLength,
  rollingAverage,
  trendLine,
  valueOf,
  weekdayOf,
  VARIABLE_LABELS,
  type DayMap,
  type InsightDay,
  type Pair,
  type Range,
  type VariableKey,
} from "../lib/insights";
import { googleSerialToIsoDate } from "../lib/date";
import { QUALITY_VALUES } from "../types";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Tracks an element's width so charts draw at their real size and text never scales. */
const useWidth = (fallback = 640) => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.floor(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
};

/** Sits above its point, or below it when there is no room, and never leaves the chart sideways. */
const Tip = ({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) => (
  <div
    className={`chart-tip${y < 84 ? " chart-tip--below" : ""}`}
    style={{ left: clamp(x, Math.min(90, width / 2), Math.max(width - 90, width / 2)), top: y }}
    role="status"
  >
    {children}
  </div>
);

const pathFor = (values: (number | null)[], x: (index: number) => number, y: (value: number) => number): string => {
  let drawing = false;
  return values
    .map((value, index) => {
      if (value === null) {
        drawing = false;
        return "";
      }
      const command = `${drawing ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
      drawing = true;
      return command;
    })
    .join("");
};

const dateTicks = (range: Range, plotWidth: number): { serial: number; label: string }[] => {
  const length = rangeLength(range);
  const room = Math.max(2, Math.floor(plotWidth / 60));
  if (length <= 70) {
    const step = Math.max(1, Math.ceil(length / 7 / room)) * 7;
    const ticks = [];
    for (let serial = range.end; serial >= range.start; serial -= step) {
      ticks.unshift({ serial, label: formatDayMonth(serial) });
    }
    return ticks;
  }
  const months = monthStarts(range);
  const step = [1, 2, 3, 6, 12, 24].find((size) => months.length / size <= room) ?? 24;
  return months
    .filter((serial) => {
      const [year, month] = googleSerialToIsoDate(serial).split("-").map(Number);
      return (year * 12 + month - 1) % step === 0;
    })
    .map((serial) => ({ serial, label: length > 200 ? formatMonthYear(serial) : formatMonth(serial) }));
};

export const TrendChart = ({
  days,
  keys,
  range,
  smoothing,
}: {
  days: DayMap;
  keys: VariableKey[];
  range: Range;
  smoothing: number;
}) => {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const height = 280;
  const pad = { top: 14, right: 40, bottom: 28, left: 26 };
  const length = rangeLength(range);
  const plotWidth = width - pad.left - pad.right;
  const x = (index: number) => pad.left + (length === 1 ? plotWidth / 2 : (index / (length - 1)) * plotWidth);
  const y = (value: number) => pad.top + (1 - value / 10) * (height - pad.top - pad.bottom);
  const series = keys.map((key) => ({ key, averages: rollingAverage(days, key, range, smoothing) }));
  const showDots = length <= 200;
  const index = active === null ? null : clamp(active, 0, length - 1);

  const ends = series.map(({ averages }) => {
    const last = averages.findLastIndex((value) => value !== null);
    return last < 0 ? null : { index: last, value: averages[last]!, labelY: y(averages[last]!) };
  });
  // Keep the two end values from printing on top of each other.
  if (ends[0] && ends[1] && Math.abs(ends[0].labelY - ends[1].labelY) < 15) {
    const middle = (ends[0].labelY + ends[1].labelY) / 2;
    const upper = ends[0].value >= ends[1].value ? 0 : 1;
    ends[upper]!.labelY = middle - 7.5;
    ends[1 - upper]!.labelY = middle + 7.5;
  }

  const handleMove = (event: PointerEvent<SVGSVGElement>) => {
    const left = event.currentTarget.getBoundingClientRect().left;
    setActive(clamp(Math.round(((event.clientX - left - pad.left) / plotWidth) * (length - 1)), 0, length - 1));
  };
  const handleKey = (event: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 }[event.key];
    if (!move) return;
    event.preventDefault();
    setActive((current) => clamp((current ?? length - 1) + (current === null ? 0 : move), 0, length - 1));
  };

  return (
    <div className="chart" ref={ref}>
      <svg
        width={width}
        height={height}
        role="img"
        tabIndex={0}
        aria-label={`${keys.map((key) => VARIABLE_LABELS[key]).join(" and ")} over time, ${smoothing}-day average. Use the arrow keys to read each day.`}
        onPointerMove={handleMove}
        onPointerDown={handleMove}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={handleKey}
      >
        {[0, 2, 4, 6, 8, 10].map((tick) => (
          <g key={tick}>
            <line className="chart-grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
            <text className="chart-text" x={pad.left - 8} y={y(tick) + 4} textAnchor="end">{tick}</text>
          </g>
        ))}
        {dateTicks(range, plotWidth).map(({ serial, label }) => (
          <text
            key={serial}
            className="chart-text"
            x={clamp(x(serial - range.start), pad.left + 8, width - 22)}
            y={height - 6}
            textAnchor="middle"
          >
            {label}
          </text>
        ))}
        {showDots && series.map(({ key }, order) =>
          Array.from({ length }, (_, day) => {
            const value = valueOf(days.get(range.start + day), key);
            return value === null ? null : (
              <circle key={`${key}${day}`} className={`series-fill-${order + 1} chart-dot`} cx={x(day)} cy={y(value)} r={2.5} />
            );
          }),
        )}
        {series.map(({ key, averages }, order) => (
          <path key={key} className={`series-line series-line-${order + 1}`} d={pathFor(averages, x, y)} />
        ))}
        {ends.map((end, order) => end && (
          <g key={keys[order]}>
            <circle className={`series-fill-${order + 1} chart-ring`} cx={x(end.index)} cy={y(end.value)} r={5} />
            <text className="chart-value" x={x(end.index) + 10} y={end.labelY + 4}>{end.value.toFixed(1)}</text>
          </g>
        ))}
        {index !== null && (
          <>
            <line className="chart-crosshair" x1={x(index)} x2={x(index)} y1={pad.top} y2={height - pad.bottom} />
            {series.map(({ key, averages }, order) => averages[index] !== null && (
              <circle key={key} className={`series-fill-${order + 1} chart-ring`} cx={x(index)} cy={y(averages[index]!)} r={5} />
            ))}
          </>
        )}
      </svg>
      {index !== null && (
        <Tip x={x(index)} y={height - pad.bottom} width={width}>
          <span className="chart-tip__title">{formatDay(range.start + index)}</span>
          {series.map(({ key, averages }, order) => {
            const value = valueOf(days.get(range.start + index), key);
            const average = averages[index];
            return (
              <span className="chart-tip__row" key={key}>
                <i className={`line-key series-fill-${order + 1}`} />
                <strong>{value === null ? "–" : formatValue(key, value)}</strong>
                {VARIABLE_LABELS[key]}{average === null ? "" : ` · avg ${average.toFixed(1)}`}
              </span>
            );
          })}
        </Tip>
      )}
    </div>
  );
};

export const Sparkline = ({ days, metric, range }: { days: InsightDay[]; metric: VariableKey; range: Range }) => {
  const values = bucketAverages(days, metric, range, 24);
  const known = values.filter((value): value is number => value !== null);
  if (known.length < 2) return <span className="sparkline" aria-hidden="true" />;
  // Each line uses its own scale (at least 3 points tall): it shows shape, the number beside it shows level.
  const middle = (Math.min(...known) + Math.max(...known)) / 2;
  const half = Math.max(1.5, (Math.max(...known) - Math.min(...known)) / 2);
  const points = values
    .map((value, index) => value === null ? null : [(index / (values.length - 1)) * 116 + 2, 14 - ((value - middle) / half) * 11])
    .filter((point): point is number[] => point !== null);
  return (
    <svg className="sparkline" viewBox="0 0 126 28" aria-hidden="true">
      <polyline points={points.map((point) => point.join(",")).join(" ")} />
      <circle cx={points[points.length - 1][0]} cy={points[points.length - 1][1]} r={4} />
    </svg>
  );
};

export const heatClass = (key: VariableKey, value: number): string =>
  key === "quality"
    ? `quality-${clamp(Math.round(value), 1, 5)}`
    : `${isHigherWorse(key) ? "warm" : "cool"}-${clamp(Math.round(value), 1, 10)}`;

export const CalendarHeatmap = ({
  days,
  metric,
  range,
  selected,
  onSelect,
}: {
  days: DayMap;
  metric: VariableKey;
  range: Range;
  selected: number | null;
  onSelect: (serial: number) => void;
}) => {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const [tipAt, setTipAt] = useState({ x: 0, y: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const labelWidth = 34;
  const top = 18;

  // Up to about a year fits one strip; anything longer gets a strip per calendar year, newest first.
  const strips: { title: string; range: Range }[] = [];
  if (rangeLength(range) <= 370) strips.push({ title: "", range });
  else {
    const firstYear = Number(googleSerialToIsoDate(range.start).slice(0, 4));
    const lastYear = Number(googleSerialToIsoDate(range.end).slice(0, 4));
    const yearStart = (year: number) =>
      range.end - Math.round((Date.parse(googleSerialToIsoDate(range.end)) - Date.UTC(year, 0, 1)) / 86_400_000);
    for (let year = lastYear; year >= firstYear; year -= 1) {
      strips.push({
        title: String(year),
        range: { start: Math.max(range.start, yearStart(year)), end: Math.min(range.end, yearStart(year + 1) - 1) },
      });
    }
  }
  const originOf = (strip: Range, title: string) => {
    const start = title ? range.end - Math.round((Date.parse(googleSerialToIsoDate(range.end)) - Date.UTC(Number(title), 0, 1)) / 86_400_000) : strip.start;
    return start - weekdayOf(start);
  };
  const weeks = Math.max(...strips.map(({ range: strip, title }) =>
    title ? 53 : Math.floor((strip.end - originOf(strip, title)) / 7) + 1));
  const step = clamp(Math.floor((width - labelWidth) / weeks), 12, 38);
  const cell = step - 2;
  const svgWidth = labelWidth + weeks * step;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = strips[0].title ? 0 : scrollRef.current.scrollWidth;
  }, [step, weeks]); // eslint-disable-line

  const show = (serial: number, element: Element) => {
    const box = element.getBoundingClientRect();
    const host = ref.current?.getBoundingClientRect();
    setActive(serial);
    setTipAt({ x: box.left - (host?.left ?? 0) + box.width / 2, y: box.top - (host?.top ?? 0) });
  };
  const handleKey = (event: KeyboardEvent) => {
    const current = selected ?? range.end;
    const move = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!move) return;
    event.preventDefault();
    onSelect(selected === null ? range.end : clamp(current + move, range.start, range.end));
  };

  const activeValue = active === null ? null : valueOf(days.get(active), metric);
  return (
    <div className="chart" ref={ref}>
      <div
        className="calendar-scroll"
        ref={scrollRef}
        tabIndex={0}
        role="group"
        aria-label={`${VARIABLE_LABELS[metric]} calendar. Use the arrow keys to pick a day.`}
        onKeyDown={handleKey}
        onPointerLeave={() => setActive(null)}
        onScroll={() => setActive(null)}
      >
        {strips.map(({ title, range: strip }) => {
          const origin = originOf(strip, title);
          return (
            <div className="calendar-strip" key={title || "strip"}>
              {title && <h4>{title}</h4>}
              <svg width={svgWidth} height={top + 7 * step}>
                {monthStarts(strip).map((serial) => (
                  <text
                    key={serial}
                    className="chart-text"
                    x={labelWidth + Math.ceil((serial - origin) / 7) * step}
                    y={11}
                  >
                    {Math.ceil((serial - origin) / 7) < weeks ? formatMonth(serial) : ""}
                  </text>
                ))}
                {WEEKDAYS.map((name, row) => (step >= 20 || row % 2 === 0) && (
                  <text key={name} className="chart-text" x={0} y={top + row * step + cell / 2 + 4}>{name}</text>
                ))}
                {Array.from({ length: rangeLength(strip) }, (_, offset) => {
                  const serial = strip.start + offset;
                  const value = valueOf(days.get(serial), metric);
                  const x = labelWidth + Math.floor((serial - origin) / 7) * step;
                  const y = top + weekdayOf(serial) * step;
                  return (
                    <rect
                      key={serial}
                      data-serial={serial}
                      className={`calendar-cell ${value === null ? "heat-none" : heatClass(metric, value)}${serial === selected ? " is-selected" : ""}`}
                      x={x}
                      y={y}
                      width={cell}
                      height={cell}
                      rx={Math.min(5, cell / 4)}
                      onPointerEnter={(event) => show(serial, event.currentTarget)}
                      onClick={() => onSelect(serial)}
                    />
                  );
                })}
              </svg>
            </div>
          );
        })}
      </div>
      {active !== null && (
        <Tip x={tipAt.x} y={tipAt.y} width={width}>
          <strong>{activeValue === null ? "Not logged" : formatValue(metric, activeValue)}</strong>
          <span className="chart-tip__title">{formatDay(active)}</span>
        </Tip>
      )}
    </div>
  );
};

/** Drawn as SVG like the calendar itself, so both are recoloured alike by dark-mode extensions. */
const Swatch = ({ shade }: { shade: string }) => (
  <svg className="swatch" aria-hidden="true"><rect className={shade} width="100%" height="100%" /></svg>
);

export const CalendarLegend = ({ metric }: { metric: VariableKey }) => (
  <div className="heat-legend">
    {metric === "quality" ? (
      QUALITY_VALUES.map((label, index) => (
        <span key={label}><Swatch shade={`quality-${index + 1}`} />{label}</span>
      ))
    ) : (
      <span>
        1
        <span className="heat-legend__ramp">
          {Array.from({ length: 10 }, (_, index) => <Swatch key={index} shade={heatClass(metric, index + 1)} />)}
        </span>
        10
      </span>
    )}
    <span><Swatch shade="heat-none" />Not logged</span>
  </div>
);

export const Histogram = ({ values }: { values: number[] }) => {
  const counts = Array.from({ length: 10 }, () => 0);
  values.forEach((value) => { counts[clamp(Math.round(value), 1, 10) - 1] += 1; });
  const most = Math.max(...counts, 1);
  return (
    <ol className="histogram" aria-label="Days at each score">
      {counts.map((count, index) => (
        <li key={index} aria-label={`Score ${index + 1}: ${count} ${count === 1 ? "day" : "days"}`}>
          <span className="histogram__count" aria-hidden="true">{count || ""}</span>
          <span className="histogram__bar" aria-hidden="true" style={{ height: `${(count / most) * 130}px` }} />
          <span className="histogram__score" aria-hidden="true">{index + 1}</span>
        </li>
      ))}
    </ol>
  );
};

export const ScatterChart = ({
  pairs,
  x: xKey,
  y: yKey,
  yLabel,
}: {
  pairs: Pair[];
  x: VariableKey;
  y: VariableKey;
  yLabel: string;
}) => {
  const [ref, width] = useWidth(420);
  const [active, setActive] = useState<string | null>(null);
  const height = 300;
  const pad = { top: 26, right: 16, bottom: 46, left: yKey === "quality" ? 60 : 28 };
  const domain = (key: VariableKey) => (key === "quality" ? [0.5, 5.5] : [0, 10.5]);
  const ticks = (key: VariableKey) => (key === "quality" ? [1, 2, 3, 4, 5] : [0, 2, 4, 6, 8, 10]);
  const [x0, x1] = domain(xKey);
  const [y0, y1] = domain(yKey);
  const x = (value: number) => pad.left + ((value - x0) / (x1 - x0)) * (width - pad.left - pad.right);
  const y = (value: number) => height - pad.bottom - ((value - y0) / (y1 - y0)) * (height - pad.top - pad.bottom);

  // Scores are mostly whole numbers, so days pile up on the same spot: draw one bubble per spot, sized by days.
  const spots = new Map<string, Pair & { count: number }>();
  pairs.forEach((pair) => {
    const spot = { x: Math.round(pair.x * 2) / 2, y: Math.round(pair.y * 2) / 2 };
    const id = `${spot.x}|${spot.y}`;
    spots.set(id, { ...spot, count: (spots.get(id)?.count ?? 0) + 1 });
  });
  const bubbles = [...spots.entries()].sort(([, left], [, right]) => right.count - left.count);
  const most = bubbles[0]?.[1].count ?? 1;
  const radius = (count: number) => Math.max(4, Math.sqrt(count / most) * 13);
  const line = trendLine(pairs);
  const xs = pairs.map((pair) => pair.x);
  const lineEnds = line && [Math.min(...xs), Math.max(...xs)].map((value) => ({
    x: x(value),
    y: y(clamp(line.intercept + line.slope * value, y0, y1)),
  }));
  const spot = active === null ? null : spots.get(active) ?? null;

  const handleMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    let best: string | null = null;
    let bestDistance = 24;
    bubbles.forEach(([id, bubble]) => {
      const distance = Math.hypot(x(bubble.x) - (event.clientX - box.left), y(bubble.y) - (event.clientY - box.top));
      if (distance < bestDistance) [best, bestDistance] = [id, distance];
    });
    setActive(best);
  };

  return (
    <div className="chart" ref={ref}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${VARIABLE_LABELS[xKey]} against ${yLabel}, ${pairs.length} days`}
        onPointerMove={handleMove}
        onPointerDown={handleMove}
        onPointerLeave={() => setActive(null)}
      >
        {ticks(yKey).map((tick) => (
          <g key={tick}>
            <line className="chart-grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
            <text className="chart-text" x={pad.left - 8} y={y(tick) + 4} textAnchor="end">{formatValue(yKey, tick)}</text>
          </g>
        ))}
        {ticks(xKey).map((tick) => (
          <text key={tick} className="chart-text" x={x(tick)} y={height - pad.bottom + 18} textAnchor="middle">
            {formatValue(xKey, tick)}
          </text>
        ))}
        <text className="chart-axis-title" x={0} y={11}>↑ {yLabel}</text>
        <text className="chart-axis-title" x={width - pad.right} y={height - 5} textAnchor="end">{VARIABLE_LABELS[xKey]} →</text>
        {bubbles.map(([id, bubble]) => (
          <circle
            key={id}
            className={`series-fill-1 bubble${id === active ? " is-active" : ""}`}
            cx={x(bubble.x)}
            cy={y(bubble.y)}
            r={radius(bubble.count)}
          />
        ))}
        {lineEnds && <line className="trend-line" x1={lineEnds[0].x} y1={lineEnds[0].y} x2={lineEnds[1].x} y2={lineEnds[1].y} />}
      </svg>
      {spot && (
        <Tip x={x(spot.x)} y={y(spot.y) - 8} width={width}>
          <strong>{spot.count} {spot.count === 1 ? "day" : "days"}</strong>
          <span>{VARIABLE_LABELS[xKey]} {formatValue(xKey, spot.x)}</span>
          <span>{yLabel} {formatValue(yKey, spot.y)}</span>
        </Tip>
      )}
    </div>
  );
};

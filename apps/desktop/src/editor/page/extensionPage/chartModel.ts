/** A `chart`'s geometry (XT13): nice ticks and the plotted points, pure. */

export interface Scale {
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly number[];
}

/** Round-number ticks covering [lo, hi]; a flat or empty range is widened. */
export function niceScale(lo: number, hi: number, count = 5): Scale {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return { min: 0, max: 1, ticks: [0, 1] };
  }
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / Math.max(1, count);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const frac = raw / pow;
  const step = (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10) * pow;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let i = 0; min + i * step <= max + step / 2; i++) {
    ticks.push(Number((min + i * step).toPrecision(12)));
  }
  return { min, max, ticks };
}

export function extent(values: readonly number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** One sentence per series for a reader that cannot see the plot. */
export function summarize(
  kind: string,
  x: string,
  y: string,
  series: readonly {
    name: string;
    points: readonly (readonly [number, number])[];
  }[],
): string {
  const parts = series.map((s) => {
    if (s.points.length === 0) return `${s.name}: no points`;
    const [lo, hi] = extent(s.points.map((p) => p[1]));
    return `${s.name}: ${s.points.length} points, ${y} from ${lo} to ${hi}`;
  });
  return `${kind} chart of ${y} against ${x}. ${parts.join("; ")}`;
}

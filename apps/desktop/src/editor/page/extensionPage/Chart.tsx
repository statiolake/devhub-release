/**
 * A `chart` (XT13): line and scatter series drawn as plain SVG, with axes
 * and a legend, in the UI font and the page's colour roles (so light and
 * dark follow the theme). The figure takes focus (Tab) and carries a
 * written summary; a "Data" disclosure holds every point as a table. A
 * series is told apart by colour and by marker shape. Nothing here is
 * clickable.
 */

import type { ChartNode } from "../../../../../../packages/extension-api/devhub";
import { extent, niceScale, summarize } from "./chartModel";

const W = 480;
const H = 280;
const M = { left: 52, right: 12, top: 12, bottom: 40 };

/** Series inks, from the page's roles; the shape repeats the colour's job. */
const INKS = [
  "var(--devhub-page-accent)",
  "var(--devhub-page-warning)",
  "var(--devhub-page-danger)",
  "color-mix(in srgb, var(--devhub-page-accent) 50%, var(--devhub-page-warning))",
  "color-mix(in srgb, var(--devhub-page-fg) 70%, var(--devhub-page-accent))",
  "var(--devhub-page-dim)",
];

function Marker({
  shape,
  x,
  y,
  ink,
}: {
  shape: number;
  x: number;
  y: number;
  ink: string;
}) {
  const r = 3.5;
  switch (shape % 4) {
    case 0:
      return <circle cx={x} cy={y} r={r} fill={ink} />;
    case 1:
      return (
        <rect x={x - r} y={y - r} width={2 * r} height={2 * r} fill={ink} />
      );
    case 2:
      return (
        <polygon
          points={`${x},${y - r - 1} ${x + r + 1},${y + r} ${x - r - 1},${y + r}`}
          fill={ink}
        />
      );
    default:
      return (
        <polygon
          points={`${x},${y - r - 1} ${x + r + 1},${y} ${x},${y + r + 1} ${x - r - 1},${y}`}
          fill={ink}
        />
      );
  }
}

const fmt = (n: number) => String(Number(n.toPrecision(6)));

export function ChartView({ node }: { readonly node: ChartNode }) {
  const all = node.series.flatMap((s) => s.points);
  const [xlo, xhi] = extent(all.map((p) => p[0]));
  const [ylo, yhi] = extent(all.map((p) => p[1]));
  const xs = niceScale(xlo, xhi);
  const ys = niceScale(ylo, yhi);
  const px = (v: number) =>
    M.left + ((v - xs.min) / (xs.max - xs.min || 1)) * (W - M.left - M.right);
  const py = (v: number) =>
    H -
    M.bottom -
    ((v - ys.min) / (ys.max - ys.min || 1)) * (H - M.top - M.bottom);
  const summary = summarize(node.kind, node.x.label, node.y.label, node.series);
  return (
    <figure className="devhub-extension-page-chart">
      <div
        className="devhub-extension-page-chart-frame"
        tabIndex={0}
        aria-label={summary}
        role="group"
      >
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
          {ys.ticks.map((t) => (
            <g key={`y${t}`}>
              <line
                className="grid"
                x1={M.left}
                x2={W - M.right}
                y1={py(t)}
                y2={py(t)}
              />
              <text
                className="tick"
                x={M.left - 6}
                y={py(t)}
                textAnchor="end"
                dominantBaseline="middle"
              >
                {fmt(t)}
              </text>
            </g>
          ))}
          {xs.ticks.map((t) => (
            <text
              key={`x${t}`}
              className="tick"
              x={px(t)}
              y={H - M.bottom + 14}
              textAnchor="middle"
            >
              {fmt(t)}
            </text>
          ))}
          <line
            className="axis"
            x1={M.left}
            x2={W - M.right}
            y1={H - M.bottom}
            y2={H - M.bottom}
          />
          <line
            className="axis"
            x1={M.left}
            x2={M.left}
            y1={M.top}
            y2={H - M.bottom}
          />
          <text
            className="label"
            x={(M.left + W - M.right) / 2}
            y={H - 6}
            textAnchor="middle"
          >
            {node.x.label}
          </text>
          <text
            className="label"
            transform={`translate(12 ${(M.top + H - M.bottom) / 2}) rotate(-90)`}
            textAnchor="middle"
          >
            {node.y.label}
          </text>
          {node.series.map((s, i) => {
            const ink = INKS[i % INKS.length];
            return (
              <g key={`${i}:${s.name}`}>
                {node.kind === "line" && s.points.length > 1 ? (
                  <polyline
                    points={s.points
                      .map((p) => `${px(p[0])},${py(p[1])}`)
                      .join(" ")}
                    fill="none"
                    stroke={ink}
                    strokeWidth={2}
                    strokeLinejoin="round"
                  />
                ) : null}
                {s.points.map((p, j) =>
                  node.kind === "scatter" || s.points.length <= 40 ? (
                    <Marker
                      key={j}
                      shape={i}
                      x={px(p[0])}
                      y={py(p[1])}
                      ink={ink}
                    />
                  ) : null,
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <ul className="devhub-extension-page-chart-legend" aria-label="Legend">
        {node.series.map((s, i) => (
          <li key={`${i}:${s.name}`}>
            <svg
              width="14"
              height="14"
              viewBox="-7 -7 14 14"
              aria-hidden="true"
            >
              <Marker shape={i} x={0} y={0} ink={INKS[i % INKS.length]} />
            </svg>
            {s.name}
          </li>
        ))}
      </ul>
      <details className="devhub-extension-page-chart-data">
        <summary>Data</summary>
        <table>
          <thead>
            <tr>
              <th>Series</th>
              <th>{node.x.label}</th>
              <th>{node.y.label}</th>
            </tr>
          </thead>
          <tbody>
            {node.series.flatMap((s, i) =>
              s.points.map((p, j) => (
                <tr key={`${i}:${j}`}>
                  <td>{s.name}</td>
                  <td>{fmt(p[0])}</td>
                  <td>{fmt(p[1])}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

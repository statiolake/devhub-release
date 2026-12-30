/**
 * A Vega-Lite chart as an SVG (`docs/agent-gui.md`, "Charts (Vega-Lite)"),
 * drawn like every other picture, as an `<img>` of a `data:` URL
 * (`diagramSvg.ts`).
 */

import type { Undrawn } from "./diagramSvg";
import { kilobytes } from "../../model/amounts";
import { CHART_DATA_RULE } from "../../model/figures";
import { isRecord } from "../../model/record";
import {
  MAX_SVG_OUTPUT,
  errorLine,
  prepareSvg,
  type SvgResult,
  tooLargeToDraw,
} from "./diagramSvg";
import { paintedOn } from "../../model/themes/color";
import type { DiagramTheme } from "./diagramTheme";
import { drawingKey, KeptDrawings } from "./kept";
import { Library } from "./library";

/** In characters. */
export const MAX_VEGA_SOURCE = 512 * 1024;

const libraries = new Library(async () => {
  const [vega, vegaLite, interpreter] = await Promise.all([
    import("vega"),
    import("vega-lite"),
    import("vega-interpreter"),
  ]);
  return { vega, vegaLite, interpreter };
});

export const NO_LOADING = `DevHub は spec 内のデータからグラフを描き、外部からは何も読み込まない: ${CHART_DATA_RULE}。`;

const refuse = () => Promise.reject(new Error(NO_LOADING));

/** A loader that loads nothing: no data, no image, no file. */
export const refusingLoader = {
  load: refuse,
  sanitize: refuse,
  http: refuse,
  file: refuse,
};

export function vegaConfig(theme: DiagramTheme): Record<string, unknown> {
  const font = theme.fontFamily;
  const label = {
    labelColor: theme.secondary,
    titleColor: theme.ink,
    labelFont: font,
    titleFont: font,
  };
  return {
    background: "transparent",
    font,
    view: { stroke: null },
    axis: {
      ...label,
      domainColor: theme.lineStrong,
      tickColor: theme.lineStrong,
      gridColor: theme.line,
    },
    legend: label,
    header: label,
    title: { color: theme.ink, subtitleColor: theme.secondary, font },
    mark: { color: theme.accent },
    rule: { color: theme.secondary },
    text: { color: theme.ink },
    range: {
      // Calm, distinct hues that read on either ground.
      category: [
        theme.accent,
        paintedOn("#e8833a", theme.background, 0.9),
        paintedOn("#3aa676", theme.background, 0.9),
        paintedOn("#c2569a", theme.background, 0.9),
        paintedOn("#8a6fd1", theme.background, 0.9),
        paintedOn("#d4b23f", theme.background, 0.9),
        paintedOn("#4bb3c4", theme.background, 0.9),
        paintedOn("#9a7b5f", theme.background, 0.9),
      ],
    },
  };
}

export function parseSpec(
  source: string,
): { readonly ok: true; readonly spec: object } | Undrawn {
  let spec: unknown;
  try {
    spec = JSON.parse(source);
  } catch (error) {
    return {
      ok: false,
      error: `spec が JSON ではありません: ${errorLine(error)}`,
    };
  }
  if (!isRecord(spec)) {
    return { ok: false, error: "spec が JSON オブジェクトではありません。" };
  }
  return { ok: true, spec };
}

async function draw(source: string, theme: DiagramTheme): Promise<SvgResult> {
  if (source.length > MAX_VEGA_SOURCE) {
    return {
      ok: false,
      error: tooLargeToDraw("グラフ", kilobytes(source.length)),
    };
  }
  const parsed = parseSpec(source);
  if (!parsed.ok) return parsed;
  const { vega, vegaLite, interpreter } = await libraries.get();
  let view: InstanceType<typeof vega.View> | undefined;
  try {
    const compiled = vegaLite.compile(parsed.spec as never, {
      config: vegaConfig(theme) as never,
    }).spec;
    const runtime = vega.parse(compiled, undefined, { ast: true });
    // Vega reports a load that failed to its logger and draws on without
    // the data; here it is the reason there is no chart.
    const errors: unknown[] = [];
    const logger = {
      level: () => logger,
      error: (...args: unknown[]) => {
        errors.push(args.at(-1));
        return logger;
      },
      warn: (...args: unknown[]) => {
        if (
          typeof args[0] === "string" &&
          /(?:Loading|Data ingestion) failed/u.test(args[0])
        )
          errors.push(args.at(-1));
        return logger;
      },
      info: () => logger,
      debug: () => logger,
    };
    view = new vega.View(runtime, {
      renderer: "none",
      loader: refusingLoader as never,
      expr: interpreter.expressionInterpreter,
      logger: logger as never,
    });
    await view.runAsync();
    if (errors.length > 0) return { ok: false, error: errorLine(errors[0]) };
    const svg = await view.toSVG();
    return prepareSvg(svg, { color: theme.ink, maxLength: MAX_SVG_OUTPUT });
  } catch (error) {
    return { ok: false, error: errorLine(error) };
  } finally {
    view?.finalize();
  }
}

const charts = new KeptDrawings<SvgResult>();

/** The chart already drawn under `theme`, so a block drawn again starts as it. */
export function drawnVegaLite(
  source: string,
  theme: DiagramTheme,
): SvgResult | undefined {
  return charts.drawn(drawingKey(source, theme));
}

/** Never rejects: a chart that cannot be drawn is the line that says why. */
export function renderVegaLite(
  source: string,
  theme: DiagramTheme,
): Promise<SvgResult> {
  return charts.render(
    drawingKey(source, theme),
    () =>
      draw(source, theme).catch(
        (error: unknown): SvgResult => ({ ok: false, error: errorLine(error) }),
      ),
    // Libraries that would not load are tried again for the next chart.
    (result) => !result.ok && libraries.unloaded,
  );
}

/**
 * Mermaid, drawn on demand and never on the window's thread.
 *
 * The diagrams frame is made when the first diagram is drawn: a page of
 * DevHub's own in a process of its own (`DIAGRAMS_ORIGIN`), hidden, with no IPC
 * of DevHub's (`pageIpc.ts` answers `SHELL_ORIGIN` only). Mermaid lays a
 * diagram out in a DOM — it measures text — so it cannot run in a worker; in
 * the frame, a large diagram's layout is that process's time, not the time of a
 * key the person typed (`docs/decisions/window.md`). The frame's SVG is
 * prepared here (`diagramSvg.ts`) and drawn as an image, never as markup.
 *
 * A document not served by DevHub (the phone's page, vitest's) has no such
 * frame; there Mermaid runs in place (`mermaidDraw.ts`).
 */

import { limitLength } from "../../model/amounts";
import {
  MAX_MERMAID_SOURCE,
  MAX_SVG_OUTPUT,
  tooLargeToDraw,
  prepareSvg,
  type SvgResult,
} from "./diagramSvg";
import type { DiagramTheme } from "./diagramTheme";
import { drawingKey, KeptDrawings } from "./kept";
import type { MermaidSvg } from "./mermaidDraw";

import {
  DIAGRAMS_ORIGIN,
  DIAGRAMS_PAGE,
  SHELL_ORIGIN,
} from "../../model/origins";

export { DIAGRAMS_ORIGIN };
const FRAME_PAGE = DIAGRAMS_PAGE;

export interface MermaidAsk {
  readonly id: number;
  readonly source: string;
  readonly theme: DiagramTheme;
}
export interface MermaidAnswer {
  readonly kind: "answer";
  readonly id: number;
  readonly result: MermaidSvg;
}

export type FrameSaid = { readonly kind: "ready" } | MermaidAnswer;

/** Past this, a drawing that has not come back is said to have failed, the frame's own loading counted. */
const FRAME_PATIENCE_MS = 30_000;

type Drawer = (source: string, theme: DiagramTheme) => Promise<MermaidSvg>;

let drawer: Drawer | undefined;

function theDrawer(): Drawer {
  drawer ??=
    typeof location !== "undefined" && location.origin === SHELL_ORIGIN
      ? frameDrawer()
      : (source, theme) =>
          import("./mermaidDraw").then(({ drawMermaidSvg }) =>
            drawMermaidSvg(source, theme),
          );
  return drawer;
}

export function frameDrawer(): Drawer {
  const waiting = new Map<number, (result: MermaidSvg) => void>();
  let next = 0;
  const frame = document.createElement("iframe");
  frame.src = FRAME_PAGE;
  frame.className = "diagrams-frame";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  let loaded = false;
  const ready = new Promise<void>((resolve) => {
    window.addEventListener("message", (event: MessageEvent) => {
      const data = fromTheFrame(event, frame.contentWindow);
      if (data === undefined) return;
      if (data.kind === "ready") {
        loaded = true;
        resolve();
        return;
      }
      waiting.get(data.id)?.(checkedSvg(data.result));
      waiting.delete(data.id);
    });
  });
  document.body.append(frame);
  return (source, theme) => {
    const id = ++next;
    return new Promise<MermaidSvg>((resolve) => {
      const late = setTimeout(() => {
        waiting.delete(id);
        resolve({
          ok: false,
          error: `図の描画が ${limitLength(FRAME_PATIENCE_MS)}以内に終わりませんでした。`,
          ...(loaded ? {} : { unloaded: true }),
        });
      }, FRAME_PATIENCE_MS);
      waiting.set(id, (result) => {
        clearTimeout(late);
        resolve(result);
      });
      const ask: MermaidAsk = { id, source, theme };
      void ready.then(() => {
        if (waiting.has(id))
          frame.contentWindow!.postMessage(ask, DIAGRAMS_ORIGIN);
      });
    });
  };
}

/**
 * A message the window heard, as the diagrams frame's: `undefined` when it
 * is not from that frame's window (another frame's, the page's own), and a
 * fault when that window speaks from any origin but the diagrams frame's
 * (it was navigated elsewhere).
 */
export function fromTheFrame(
  event: Pick<MessageEvent, "source" | "origin" | "data">,
  frame: Window | null,
): FrameSaid | undefined {
  if (frame === null || event.source !== frame) return undefined;
  if (event.origin !== DIAGRAMS_ORIGIN)
    throw new Error(`the diagrams frame spoke from ${event.origin}`);
  return event.data as FrameSaid;
}

/** The frame's answer, as the shape it must have: anything else is a fault. */
export function checkedSvg(result: MermaidSvg): MermaidSvg {
  if (result.ok === true && typeof result.svg === "string") return result;
  if (result.ok === false && typeof result.error === "string") return result;
  throw new Error(
    "the diagrams frame answered something that is not a drawing",
  );
}

const drawings = new KeptDrawings<SvgResult>();

export function drawnMermaid(
  source: string,
  theme: DiagramTheme,
): SvgResult | undefined {
  return drawings.drawn(drawingKey(source, theme));
}

/** Never rejects. */
export function renderMermaid(
  source: string,
  theme: DiagramTheme,
): Promise<SvgResult> {
  return drawings.render(
    drawingKey(source, theme),
    async () => {
      if (source.length > MAX_MERMAID_SOURCE)
        return {
          ok: false,
          error: tooLargeToDraw("図", `${source.length} 文字`),
        };
      const made = await theDrawer()(source, theme);
      return made.ok
        ? prepareSvg(made.svg, {
            fromMermaid: true,
            color: theme.ink,
            maxLength: MAX_SVG_OUTPUT,
          })
        : made;
    },
    (result) => !result.ok && "unloaded" in result,
  );
}

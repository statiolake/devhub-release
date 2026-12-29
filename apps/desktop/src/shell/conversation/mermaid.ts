/**
 * Mermaid, drawn on demand and never on the window's thread.
 *
 * Nothing of Mermaid is in the window until the first ```mermaid block of a
 * session has closed. Then the diagrams frame is made: a page of DevHub's own
 * at another origin (`devhub-app://diagrams`, so Chromium gives it a
 * process of its own), hidden, with no IPC of DevHub's (`pageIpc.ts` answers
 * `devhub-app://shell` only). Mermaid lays a diagram out in a DOM — it
 * measures text — so it cannot run in a worker; in the frame, a large
 * diagram's layout is that process's time, not the time of a key the person
 * typed (`docs/decisions/window.md`). The frame answers with Mermaid's SVG,
 * and it is prepared here, by the same rule as every picture
 * (`diagramSvg.ts`): drawn as an image, never as markup.
 *
 * A document not served by DevHub (the phone's page, vitest's) has no such
 * frame; there Mermaid runs in place (`mermaidDraw.ts`).
 *
 * A drawing is kept by its source and its theme: the same block drawn again
 * — the answer settling, the transcript scrolled back — is the same promise.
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

/** The frame's page, at an origin of its own. */
import {
  DIAGRAMS_ORIGIN,
  DIAGRAMS_PAGE,
  SHELL_ORIGIN,
} from "../../model/origins";

export { DIAGRAMS_ORIGIN };
const FRAME_PAGE = DIAGRAMS_PAGE;

/** What the frame is asked, and what it answers. */
export interface MermaidAsk {
  readonly id: number;
  readonly source: string;
  readonly theme: DiagramTheme;
}
export interface MermaidAnswer {
  readonly id: number;
  readonly result: MermaidSvg;
}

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

/** The diagrams frame, made at the first drawing, and its answers by id. */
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
      if ("ready" in data) {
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
): { readonly ready: true } | MermaidAnswer | undefined {
  if (frame === null || event.source !== frame) return undefined;
  if (event.origin !== DIAGRAMS_ORIGIN)
    throw new Error(`the diagrams frame spoke from ${event.origin}`);
  return event.data as { readonly ready: true } | MermaidAnswer;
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

/**
 * The drawing of `source` under `theme` if it has already been made, so a
 * block drawn again — the answer settling into one document — starts as the
 * picture rather than as its code for a frame.
 */
export function drawnMermaid(
  source: string,
  theme: DiagramTheme,
): SvgResult | undefined {
  return drawings.drawn(drawingKey(source, theme));
}

/**
 * `source` drawn under `theme`: the picture, or the line that says
 * why there is none. Never rejects.
 */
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
    // A library, or its frame, that would not load is tried again for the next drawing.
    (result) => !result.ok && "unloaded" in result,
  );
}

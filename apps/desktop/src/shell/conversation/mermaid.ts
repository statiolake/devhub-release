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

import {
  MAX_MERMAID_SOURCE,
  MAX_SVG_OUTPUT,
  prepareSvg,
  type SvgResult,
} from "./diagramSvg";
import type { DiagramTheme } from "./diagramTheme";
import type { MermaidSvg } from "./mermaidDraw";

/** The frame's page, at an origin of its own. */
import {
  DIAGRAMS_ORIGIN,
  DIAGRAMS_PAGE,
  SHELL_ORIGIN,
} from "../../ipc/origins";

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

/** Past this, a drawing that has not come back is said to have failed. */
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
function frameDrawer(): Drawer {
  const waiting = new Map<number, (result: MermaidSvg) => void>();
  let next = 0;
  const frame = document.createElement("iframe");
  frame.src = FRAME_PAGE;
  frame.className = "diagrams-frame";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  const ready = new Promise<void>((resolve) => {
    window.addEventListener("message", (event: MessageEvent) => {
      const data = fromTheFrame(event, frame.contentWindow);
      if (data === undefined) return;
      if ("ready" in data) {
        resolve();
        return;
      }
      waiting.get(data.id)?.(checked(data.result));
      waiting.delete(data.id);
    });
  });
  document.body.append(frame);
  return async (source, theme) => {
    await ready;
    const id = ++next;
    return new Promise<MermaidSvg>((resolve) => {
      const late = setTimeout(() => {
        waiting.delete(id);
        resolve({
          ok: false,
          error: `図の描画が ${FRAME_PATIENCE_MS / 1000} 秒以内に終わりませんでした。`,
        });
      }, FRAME_PATIENCE_MS);
      waiting.set(id, (result) => {
        clearTimeout(late);
        resolve(result);
      });
      const ask: MermaidAsk = { id, source, theme };
      frame.contentWindow!.postMessage(ask, DIAGRAMS_ORIGIN);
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
export function checked(result: MermaidSvg): MermaidSvg {
  if (result.ok === true && typeof result.svg === "string") return result;
  if (result.ok === false && typeof result.error === "string") return result;
  throw new Error(
    "the diagrams frame answered something that is not a drawing",
  );
}

const kept = new Map<string, Promise<SvgResult>>();
/** The same drawings, once they have arrived: what a block drawn again starts from. */
const arrived = new Map<string, SvgResult>();
const KEEP = 64;

function keyOf(source: string, theme: DiagramTheme): string {
  return `${JSON.stringify(theme)}\n${source}`;
}

/**
 * The drawing of `source` under `theme` if it has already been made, so a
 * block drawn again — the answer settling into one document — starts as the
 * picture rather than as its code for a frame.
 */
export function drawnMermaid(
  source: string,
  theme: DiagramTheme,
): SvgResult | undefined {
  return arrived.get(keyOf(source, theme));
}

/**
 * `source` drawn under `theme`: the picture, or the line that says
 * why there is none. Never rejects.
 */
export function renderMermaid(
  source: string,
  theme: DiagramTheme,
): Promise<SvgResult> {
  const key = keyOf(source, theme);
  const hit = kept.get(key);
  if (hit !== undefined) {
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  const settled: Promise<SvgResult> =
    source.length > MAX_MERMAID_SOURCE
      ? Promise.resolve({
          ok: false,
          error: `図が大きすぎて描画できません（${source.length} 文字）。`,
        })
      : theDrawer()(source, theme).then((made) =>
          made.ok
            ? prepareSvg(made.svg, {
                fromMermaid: true,
                color: theme.ink,
                maxLength: MAX_SVG_OUTPUT,
              })
            : made,
        );
  kept.set(key, settled);
  if (kept.size > KEEP) {
    const oldest = kept.keys().next().value!;
    kept.delete(oldest);
    arrived.delete(oldest);
  }
  void settled.then((outcome) => {
    // A library that would not load is tried again for the next drawing.
    if (!outcome.ok && "unloaded" in outcome) {
      kept.delete(key);
      return;
    }
    if (kept.has(key)) arrived.set(key, outcome);
  });
  return settled;
}

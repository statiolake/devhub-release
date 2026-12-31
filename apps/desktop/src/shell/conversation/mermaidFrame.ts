/**
 * The diagrams frame's page (`mermaid-frame.html`), which `mermaid.ts` makes
 * and asks.
 */

import type { FrameSaid } from "./mermaid";
import { askOf } from "./mermaidAsk";
import { drawMermaidSvg } from "./mermaidDraw";
import { SHELL_ORIGIN } from "../../model/origins";

const say = (said: FrameSaid): void => {
  window.parent.postMessage(said, SHELL_ORIGIN);
};

window.addEventListener("message", (event: MessageEvent) => {
  const ask = askOf(event, window.parent);
  void drawMermaidSvg(ask.source, ask.theme).then((result) => {
    say({ kind: "answer", id: ask.id, result });
  });
});
say({ kind: "ready" });

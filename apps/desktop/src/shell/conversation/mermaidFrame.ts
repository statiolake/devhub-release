/**
 * The diagrams frame's page (`mermaid-frame.html`), which `mermaid.ts` makes
 * and asks.
 */

import type { MermaidAnswer } from "./mermaid";
import { askOf } from "./mermaidAsk";
import { drawMermaidSvg } from "./mermaidDraw";
import { SHELL_ORIGIN } from "../../model/origins";

window.addEventListener("message", (event: MessageEvent) => {
  const ask = askOf(event, window.parent);
  void drawMermaidSvg(ask.source, ask.theme).then((result) => {
    const answer: MermaidAnswer = { id: ask.id, result };
    window.parent.postMessage(answer, SHELL_ORIGIN);
  });
});
window.parent.postMessage({ ready: true }, SHELL_ORIGIN);

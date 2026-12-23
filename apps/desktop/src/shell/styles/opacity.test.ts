/**
 * An opacity is a thing drawn whole, not at all, or out of play
 * (`docs/design-language.md`, "Opacity"): `--dim`, or `--dim-dragged` for the
 * source of a drag. Nothing is made quieter, disabled or old by a strength
 * of its own.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

/**
 * What a rule may give `opacity`: whole, nothing, the two tokens (the pane's
 * veil is the rest of `--dim-dragged`), and what goes to nothing with
 * Reduce Motion.
 */
const ALLOWED =
  /^(?:0|1|var\(--dim(?:-dragged)?\)|calc\(1 - var\(--dim-dragged\)\)|var\(--motion-travel\)|calc\([^()]*var\(--motion-travel\)[^()]*\))$/u;

/**
 * The strengths that are a surface's own, each to become an ink or go. A
 * line leaves this list when its rule does; none is added.
 */
const OWN: readonly string[] = [
  "editor/page/lspTrace/lspTrace.css: .lsp-trace-response .lsp-trace-method, .lsp-trace-error .lsp-trace-method { opacity: 0.8 }",
  // The plan's lines that are not the pointed node's ("Orchestrator plan").
  'shell/agents/planGraph.css: .orchestrator-graph-edges > path[data-lit="false"] { opacity: 0.35 }',
  "shell/conversation/lines.css: .conversation-notice-folded-entries { opacity: 0.8 }",
  "shell/components/sidebar/sidebarRow.css: .row-project-badge { opacity: 0.85 }",
  "settings/settings.css: .sf-extension-capability { opacity: 0.75 }",
];

/** The rules of a sheet that give `opacity` a strength of their own. A keyframe is a motion, not a state. */
function own(css: string, file: string): string[] {
  const text = css
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gu, "");
  const out: string[] = [];
  for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const value = /(?:^|;)\s*opacity\s*:\s*([^;]+)/u
      .exec(body!)?.[1]
      ?.replace(/\s+/gu, " ")
      .trim();
    if (value === undefined || ALLOWED.test(value)) continue;
    out.push(
      `${file}: ${selector!.replace(/\s+/gu, " ").trim()} { opacity: ${value} }`,
    );
  }
  return out;
}

describe("an opacity", () => {
  it("is whole, nothing, or one of the two that mean out of play", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((one) => /\.css$/u.test(one))
      .sort()
      .flatMap((file) => own(readFileSync(join(SRC, file), "utf8"), file));
    expect(found.sort()).toEqual([...OWN].sort());
  });

  it("is seen where a rule writes a strength, and not in a keyframe", () => {
    expect(
      own(
        ".a { opacity: 0.5; } .b { opacity: var(--dim); } .c { color: red; opacity: calc(1 - var(--dim-dragged)) } @keyframes k { 50% { opacity: 0.3; } } .d:hover { opacity: 0.99 }",
        "x.css",
      ),
    ).toEqual([
      "x.css: .a { opacity: 0.5 }",
      "x.css: .d:hover { opacity: 0.99 }",
    ]);
  });
});

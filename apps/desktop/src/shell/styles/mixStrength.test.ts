/**
 * A colour is mixed at a strength a token names
 * (`docs/design-language.md`, "Strengths"): a sheet that writes
 * `color-mix()` gives it `var(--ink-…)`, not a percentage of its own.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

/**
 * The mixes at a strength of their own, by sheet: `selector { strength }`.
 * A line leaves this list when its rule takes a token; none is added.
 */
const OWN: readonly string[] = [
  // The Editor's marks for characters that are not seen: two strengths
  // tell a no-break space from a plain one.
  "editor/monaco/view.css: .devhub-invisible-ideographic { 18% }",
  "editor/monaco/view.css: .devhub-invisible-nbsp { 35% }",
  "editor/monaco/view.css: .devhub-invisible-space { 22% }",
  "editor/monaco/view.css: .devhub-invisible-zerowidth, .devhub-invisible-control { 35% }",
  "editor/page/suggest.css: .devhub-editor-page .monaco-editor .suggest-widget .monaco-list-row .suggest-icon { 18% }",
  // Drawn over a web page, whose colours are the site's.
  "pageOverlay/pageOverlay.css: .browser-agent-box { 70% 18% }",
  "pageOverlay/pageOverlay.css: .browser-agent-look { 55% }",
  "pageOverlay/pageOverlay.css: .browser-pin-outline { 85% }",
  "shell/find/find.css: ::highlight(find-match) { 30% }",
  'shell/conversation/toolCalls.css: .conversation-diff-line[data-line="empty"] { 60% }',
  "shell/conversation/workflow.css: .conversation-workflow-meter-running { 45% }",
  "shell/conversation/composer.css: .conversation-dictation-wave { 30% }",
  "shell/pageHost/pageHost.css: .browser-comments-picking { 10% }",
  "shell/pane/panePage.css: .pane-handle { 70% }",
  // The parts of a chart.
  'taskManager/taskManager.css: [data-part="wiredBytes"] { 50% }',
  'taskManager/taskManager.css: [data-part="cachedBytes"] { 20% }',
  "taskManager/taskManager.css: .tm-bar > span > span { 45% }",
  "taskManager/taskManager.css: .tm-row[data-heavy] .tm-bar > span { 35% }",
];

/** The rules of a sheet that mix a colour at a percentage of their own. */
function own(css: string, file: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const out: string[] = [];
  for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const strengths = [...body!.matchAll(/color-mix\(([^;]*)/gu)].flatMap(
      ([, mix]) => mix!.match(/\b\d+(?:\.\d+)?%/gu) ?? [],
    );
    if (strengths.length > 0)
      out.push(
        `${file}: ${selector!.replace(/\s+/gu, " ").trim()} { ${strengths.join(" ")} }`,
      );
  }
  return out;
}

describe("a colour mixed in a sheet", () => {
  it("has a strength a token names, or is one of those counted", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((one) => /\.css$/u.test(one) && !one.endsWith("tokens.css"))
      .flatMap((file) => own(readFileSync(join(SRC, file), "utf8"), file));
    expect(found.sort()).toEqual([...OWN].sort());
  });

  it("is seen where a rule writes a percentage, and not where it names a token", () => {
    expect(
      own(
        ".a { color: color-mix(in srgb, var(--accent) 40%, transparent); } .b { color: color-mix(in srgb, var(--accent) var(--ink-tint), transparent); } .c { width: 40%; }",
        "x.css",
      ),
    ).toEqual(["x.css: .a { 40% }"]);
  });
});

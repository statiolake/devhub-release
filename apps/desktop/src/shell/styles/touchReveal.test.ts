import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * What shows only under the pointer (`opacity: 0`, and 1 on a hover) is still
 * pressed where it cannot be seen. A finger has no hover, so each such control
 * says what it is on a touch screen (`pointer: coarse`): drawn, or not there.
 */
const shell = fileURLToPath(new URL("..", import.meta.url));

interface Rule {
  readonly selector: string;
  readonly body: string;
}

function rulesOf(css: string): readonly Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(
    ([, selector = "", body = ""]) => ({ selector: selector.trim(), body }),
  );
}

/** The class a selector ends in; none for a drawn part (`::after`). */
function subjectOf(selector: string): string | undefined {
  return /\.([\w-]+)(?:\[[^\]]*\]|:[\w-]+)*$/u.exec(selector.trim())?.[1];
}

const COARSE = /@media \(pointer: coarse\) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/gu;

describe("what a hover brings up", () => {
  const css = readdirSync(shell, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".css"))
    .map((path) => readFileSync(`${shell}/${path}`, "utf8"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/gu, "");
  const coarse = [...css.matchAll(COARSE)].flatMap(([, inner = ""]) =>
    rulesOf(inner),
  );
  const rules = rulesOf(css.replace(COARSE, ""));
  const having = (from: readonly Rule[], body: RegExp, selector = /./u) =>
    new Set(
      from
        .filter((rule) => body.test(rule.body))
        .flatMap((rule) => rule.selector.split(/,(?![^(]*\))/u))
        .filter((one) => selector.test(one))
        .flatMap((one) => subjectOf(one) ?? []),
    );

  it("is drawn or gone on a touch screen, never unseen and pressable", () => {
    const unseen = having(rules, /(?:^|;)\s*opacity: 0;/u);
    const revealed = [
      ...having(rules, /(?:^|;)\s*opacity: 1;/u, /:hover/u),
    ].filter((name) => unseen.has(name));
    expect(revealed).toContain("row-action-button");
    const said = having(coarse, /opacity: (?:1|var\(--dim\));|display: none;/u);
    expect(revealed.filter((name) => !said.has(name))).toEqual([]);
  });
});

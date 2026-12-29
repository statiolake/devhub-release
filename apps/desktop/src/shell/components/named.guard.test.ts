/**
 * An icon-only button is an `IconButton`, which takes its name and gives it to
 * the tooltip too. What is no `IconButton` and still draws no words has both
 * from `named`: one that writes its `aria-label` by hand is one that can
 * forget the tooltip.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { shippedSources, treeOf } from "../../model/sourceImports.testKit";

/** The files with a button that reads as icon-only and is not named here, and why. */
const NOT_NAMED: Readonly<Record<string, string>> = {
  "shell/components/IconButton.tsx": "it is the button: who draws it names it",
  "shell/components/AskButton.tsx": "it hands on the name it is given",
  "shell/components/sidebar/AgentRow.tsx": "the row's tooltip says it",
  "shell/components/sidebar/WorkspaceRow.tsx": "the row's tooltip says it",
  "shell/components/sidebar/rowParts.tsx": "the row's tooltip says it",
  "shell/tooltip/TooltipApp.tsx": "it is in a tooltip",
  "shell/conversation/RequestCard.tsx": "a component draws its words",
};

/** Where the class of an icon button is written but in `IconButton.tsx`, and why. */
const WRITES_THE_CLASS: Readonly<Record<string, string>> = {
  "frameParts/names.ts":
    "the names an extension's frame has the classes under, not a button",
  "shell/components/sidebar/WorkspaceRow.tsx":
    "a mark that stands where a link's button would: it is not pressed",
};

/** Whether anything `node` holds may draw words: text, or a value not known to be none. */
function drawsWords(node: ts.Node): boolean {
  if (ts.isJsxText(node)) return node.text.trim() !== "";
  if (ts.isJsxSelfClosingElement(node)) return false;
  if (ts.isJsxElement(node) || ts.isJsxFragment(node))
    return node.children.some(drawsWords);
  if (ts.isJsxExpression(node))
    return node.expression !== undefined && drawsWords(node.expression);
  if (ts.isParenthesizedExpression(node)) return drawsWords(node.expression);
  if (ts.isConditionalExpression(node))
    return drawsWords(node.whenTrue) || drawsWords(node.whenFalse);
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return drawsWords(node.right);
  return node.kind !== ts.SyntaxKind.NullKeyword;
}

/** The icon-only buttons of a source, each with whether `named` names it. */
function iconButtons(tree: ts.SourceFile): { line: number; named: boolean }[] {
  const found: { line: number; named: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    const opening = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : undefined;
    if (
      opening !== undefined &&
      ["button", "AskButton", "IconButton"].includes(
        opening.tagName.getText(tree),
      )
    ) {
      const written = opening.attributes.properties.map((one) =>
        one.getText(tree),
      );
      const isIcon =
        written.some((one) => one.startsWith("icon=")) ||
        opening.tagName.getText(tree) === "IconButton" ||
        !(ts.isJsxElement(node) && node.children.some(drawsWords));
      // Out of what a screen reader and the keyboard meet: no control of its own.
      if (isIcon && !written.includes('aria-hidden="true"'))
        found.push({
          line:
            tree.getLineAndCharacterOfPosition(opening.getStart(tree)).line + 1,
          named:
            written.some((one) =>
              /^(?:\{\.\.\.named\(|icon=|label=)/u.test(one),
            ) && !written.includes("tip={null}"),
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe("an icon-only button", () => {
  const sources = shippedSources().filter(
    ({ path, text }) =>
      path.endsWith(".tsx") && /<(?:button|AskButton|IconButton)/u.test(text),
  );

  it("has its name and its tooltip from `named`", () => {
    const buttons = sources
      .filter(({ path }) => !(path in NOT_NAMED))
      .flatMap((source) =>
        iconButtons(treeOf(source)).map((one) => ({
          ...one,
          at: `${source.path}:${String(one.line)}`,
        })),
      );
    expect(buttons.length).toBeGreaterThan(30);
    expect(buttons.filter((one) => !one.named).map(({ at }) => at)).toEqual([]);
  });

  it("is left out only in files that have one", () => {
    for (const path of Object.keys(NOT_NAMED)) {
      const source = sources.find((one) => one.path === path);
      expect(
        source !== undefined &&
          iconButtons(treeOf(source)).some((one) => !one.named),
        path,
      ).toBe(true);
    }
  });

  it("is drawn by IconButton alone: nothing else writes its class", () => {
    const writes = shippedSources()
      .filter(({ text }) => /\bmac-icon-button\b/u.test(text))
      .map(({ path }) => path)
      .filter((path) => path !== "shell/components/IconButton.tsx");
    expect(writes.sort()).toEqual(Object.keys(WRITES_THE_CLASS).sort());
  });
});

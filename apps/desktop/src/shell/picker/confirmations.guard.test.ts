/**
 * A question of two rows of which one refuses is a confirmation, drawn as a
 * dialog (`QuickPick`): the drawing goes by the row's mark (`refuses`), so
 * a two-row question whose row only sounds like a refusal would stay a
 * list. Every such row is marked where the question is declared.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { shippedSources, treeOf } from "../../model/sourceImports.testKit";

/** A row's English name that says no. */
const SOUNDS_LIKE_NO =
  /^(?:Cancel|Don't\b|Do Not\b|Keep\b|No\b|Not Now|Never\b)/u;

/** The unmarked refusals among the two-row questions of `text`. */
export function unmarkedRefusals(path: string, text: string): string[] {
  const tree = treeOf({ path, text });
  /** A row written in place, or the constant of this file it names. */
  const row = (node: ts.Expression): ts.ObjectLiteralExpression | undefined => {
    if (ts.isObjectLiteralExpression(node)) return node;
    if (!ts.isIdentifier(node)) return undefined;
    let found: ts.ObjectLiteralExpression | undefined;
    const visit = (one: ts.Node): void => {
      if (
        ts.isVariableDeclaration(one) &&
        one.name.getText() === node.text &&
        one.initializer !== undefined &&
        ts.isObjectLiteralExpression(one.initializer)
      )
        found = one.initializer;
      ts.forEachChild(one, visit);
    };
    visit(tree);
    return found;
  };
  const value = (of: ts.ObjectLiteralExpression, name: string) =>
    of.properties.find(
      (one): one is ts.PropertyAssignment =>
        ts.isPropertyAssignment(one) && one.name.getText() === name,
    )?.initializer;
  const wrong: string[] = [];
  const visit = (node: ts.Node): void => {
    // Any list of two: the rows in place (`rows: [...]`), a constant that
    // holds them, or what a function gives back for them.
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 2) {
      const rows = node.elements.map(row);
      const marked = rows.some(
        (one) => one !== undefined && value(one, "refuses") !== undefined,
      );
      for (const one of rows) {
        const english = one === undefined ? undefined : value(one, "english");
        if (
          !marked &&
          english !== undefined &&
          ts.isStringLiteralLike(english) &&
          SOUNDS_LIKE_NO.test(english.text)
        )
          wrong.push(
            `${path}:${String(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1)} ${english.text}`,
          );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return wrong;
}

describe("a two-row question with a row that says no", () => {
  it("marks that row as refusing, so it is drawn as a dialog", () => {
    expect(
      shippedSources()
        .filter(({ text }) => text.includes("english"))
        .flatMap(({ path, text }) => unmarkedRefusals(path, text)),
    ).toEqual([]);
  });

  it("is found where the mark is missing, in place or by a constant, and not where it is there or the rows are three", () => {
    const source = [
      'const CANCEL = { word: "cancel", label: "キャンセル", english: "Cancel" };',
      'ask({ title: "a", rows: [{ label: "開く", english: "Open" }, { label: "開かない", english: "Don\'t Open" }] });',
      'ask({ title: "b", rows: [CANCEL, { label: "削除", english: "Delete" }] });',
      'ask({ title: "c", rows: [{ label: "開く", english: "Open" }, { label: "開かない", english: "Don\'t Open", refuses: true }] });',
      'const ROWS = [{ label: "閉じる", english: "Close" }, { label: "キャンセル", english: "Cancel" }]; ask({ title: "e", rows: ROWS });',
      'ask({ title: "d", rows: [{ label: "a", english: "A" }, { label: "b", english: "B" }, { label: "キャンセル", english: "Cancel" }] });',
    ].join("\n");
    expect(unmarkedRefusals("a.ts", source)).toEqual([
      "a.ts:2 Don't Open",
      "a.ts:3 Cancel",
      "a.ts:5 Cancel",
    ]);
  });
});

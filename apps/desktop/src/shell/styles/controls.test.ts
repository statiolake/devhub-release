/**
 * What is pressed or typed into is a primitive (`docs/design/primitives.md`):
 * every `button`, `input`, `textarea` and `select` the code writes has a
 * primitive's class, so its size, its states and its focus are the one
 * sheet's. The few that no primitive draws are counted here by file, and
 * the count only goes down.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../../model/testSupport.testKit";

const SRC = join(__dirname, "..", "..");

/** The primitives something is pressed or typed into by. */
const PRIMITIVES = new Set([
  "mac-button",
  "mac-icon-button",
  "mac-hit",
  "mac-list-row",
  "mac-twisty",
  "mac-inner-tab-name",
  "mac-inner-tabs-chip",
  "mac-place-chip",
  "mac-item-link",
  "mac-field",
  "mac-popup",
  "mac-checkbox",
  "mac-switch",
]);

/** The box that is a field, whose input is bare (`macos.css`). */
const FIELD_BOX = "mac-field-box";

const CONTROLS = new Set(["button", "input", "textarea", "select"]);

/**
 * What is no primitive, by file, with why. A count is exact: whoever moves
 * one to a primitive lowers it in the same commit, and nobody raises one.
 */
const LISTED: Readonly<Record<string, number>> = {
  // A link in a line of text: the words themselves, underlined.
  "shell/conversation/RefLink.tsx": 1,
  "shell/conversation/PreviewFigure.tsx": 1,
  "shell/tooltip/TooltipApp.tsx": 1,
  // The line under a composer that opens what goes on behind it.
  "shell/conversation/BackgroundTasks.tsx": 1,
  // The plan's drawing: a node, and the count of those off screen.
  "shell/agents/OrchestratorOffscreen.tsx": 1,
  "shell/agents/PlanNode.tsx": 1,
  // The radio or box over a whole row, seen only by the row's state.
  "shell/conversation/ElicitationForm.tsx": 1,
  "shell/conversation/QuestionForm.tsx": 1,
  // A picture that opens.
  "shell/conversation/EntryParts.tsx": 1,
  // A pane's empty slot, pressed anywhere.
  "shell/pane/PaneApp.tsx": 1,
  // The phone's grip, swiped as much as pressed.
  "web/StatusSheet.tsx": 1,
  // The Sidebar's rows: the tree's item has the row's states, and the
  // button in it is its hit area; an Issue's title is a link in the row.
  "shell/components/sidebar/rowParts.tsx": 1,
  "shell/components/sidebar/WorkspaceRow.tsx": 1,
  // `mac-place-chip`, in the attributes it shares with the chip that is
  // not pressed.
  "shell/components/PlaceChip.tsx": 1,
};

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

/** The class names an element's `className` spells, whatever joins them. */
function classesOf(tag: Tag): readonly string[] {
  for (const one of tag.attributes.properties)
    if (ts.isJsxAttribute(one) && one.name.getText() === "className")
      return one.initializer?.getText().match(/[\w-]+/gu) ?? [];
  return [];
}

function inFieldBox(tag: Tag): boolean {
  for (let at: ts.Node = tag.parent; at !== undefined; at = at.parent)
    if (
      ts.isJsxElement(at) &&
      at.openingElement !== tag &&
      classesOf(at.openingElement).includes(FIELD_BOX)
    )
      return true;
  return false;
}

/** The controls of one file that no primitive draws: each as it is written. */
function bareControls(name: string, text: string): readonly string[] {
  const file = ts.createSourceFile(
    name,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      CONTROLS.has(node.tagName.getText())
    ) {
      const kind = node.tagName.getText();
      const classes = classesOf(node);
      const bare = kind === "input" || kind === "textarea";
      if (
        !classes.some((one) => PRIMITIVES.has(one)) &&
        !(bare && inFieldBox(node))
      )
        found.push(
          `<${kind} class="${classes.join(" ")}">, line ${String(file.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
  (path) =>
    path.endsWith(".tsx") &&
    !path.endsWith(".test.tsx") &&
    !isTestSupport(path),
);

describe("what is pressed or typed into", () => {
  it("is a primitive, or is counted here", () => {
    const wrong: string[] = [];
    for (const path of files) {
      const name = relative("", path).replaceAll("\\", "/");
      const found = bareControls(name, readFileSync(join(SRC, path), "utf8"));
      const listed = LISTED[name] ?? 0;
      if (found.length > listed)
        wrong.push(
          `${name} has ${String(found.length)} controls with no primitive's class, over its ${String(listed)}. Give the new one a primitive (docs/design/primitives.md):\n  ${found.join("\n  ")}`,
        );
      if (found.length < listed)
        wrong.push(
          `${name} has ${String(found.length)} controls with no primitive's class, under its ${String(listed)}: lower it in LISTED`,
        );
    }
    expect(wrong).toEqual([]);
  });

  it("lists only files that are there", () => {
    const there = new Set(files.map((path) => path.replaceAll("\\", "/")));
    expect(Object.keys(LISTED).filter((name) => !there.has(name))).toEqual([]);
  });

  it("sees a control with no primitive, and one in a field's box", () => {
    expect(
      bareControls(
        "a.tsx",
        `const a = (
          <div>
            <button className="mine">x</button>
            <button className={\`mac-button \${wide ? "wide" : ""}\`} />
            <input type="checkbox" />
            <label className="mac-field-box"><input /></label>
            <label className="mac-field-box"><button /></label>
          </div>
        );`,
      ),
    ).toEqual([
      '<button class="mine">, line 3',
      '<input class="">, line 5',
      '<button class="">, line 7',
    ]);
  });
});

/**
 * Every row DevHub words itself has an English name (`docs/design-language.md`
 * "The row": the title, and its English title beneath, matched alike).
 *
 * The definitions are read where they are: the commands, the Editor's ex
 * commands, the command line's table, and the literal rows of the pickers
 * and quick picks. A row whose label is data (a file, a branch, a title)
 * has none and is not looked at.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../core/builtins";
import { editorCommands } from "./lineCompletion";
import { complete } from "../../model/commandLine";
import {
  commandLineEntries,
  commandLineTable,
} from "../../model/commandLineEntries";
import { COMMANDS } from "../../model/commands";
import { defaultBindings } from "../../model/keybindings";
import { openPicker, namesOf } from "../../model/picker";
import { isTestSupport } from "../../model/testSupport.testKit";

const JAPANESE = /[぀-ヿ一-鿿]/u;
/** English: no Japanese, and a letter to read. */
const english = (text: string | undefined): boolean =>
  text !== undefined && !JAPANESE.test(text) && /[A-Za-z]/u.test(text);

const table = () =>
  commandLineTable(
    commandLineEntries({
      bindings: defaultBindings("mac"),
      available: () => true,
      extensions: [{ repository: "o/r", title: "Review", palette: [] }],
    }),
    editorCommands(builtinRegistry("mac"), { mode: "normal", overTree: false }),
  );

describe("English names", () => {
  it("every command has one", () => {
    expect(
      COMMANDS.filter((one) => !english(one.english)).map((one) => one.id),
    ).toEqual([]);
  });

  it("every ex command of the Editor has one", () => {
    expect(
      builtinRegistry("mac")
        .exCommands()
        .filter((one) => one.name !== "" && !english(one.english))
        .map((one) => one.name),
    ).toEqual([]);
  });

  it("every row of the command line whose title is DevHub's Japanese has one", () => {
    expect(
      table()
        .all()
        .filter(
          (one) =>
            one.title !== undefined &&
            JAPANESE.test(one.title) &&
            !english(one.english),
        )
        .map((one) => one.name),
    ).toEqual([]);
  });

  it("the command line finds a command by its English name, and says it in its details", () => {
    const found = complete(table(), "recently closed", 15, () => []);
    expect(found.items[0]?.insert).toBe("open_recently_closed");
    expect(found.items[0]?.description).toContain("最近閉じた項目…");
    expect(found.items[0]?.description).toContain("Recently Closed…");
    expect(
      complete(table(), "reload the ed", 13, () => []).items[0]?.insert,
    ).toBe("restart");
  });

  it("a picker row is matched by its English name as by its label", () => {
    const rows = [
      { id: "new", label: "新しいプロジェクト…", english: "New Project…" },
      {
        id: "clone",
        label: "プロジェクトをクローン…",
        english: "Clone Project…",
      },
    ];
    expect(namesOf(rows[0]!)).toEqual(["New Project…", "新しいプロジェクト…"]);
    const found = (query: string) =>
      openPicker(rows, { query }).rows.map((one) => one.item.id);
    expect(found("clone")).toEqual(["clone"]);
    expect(found("新しい")).toEqual(["new"]);
  });

  // The pickers' and quick picks' rows written out in the source: an
  // object with a `label` in Japanese says `english` beside it.
  it("no row written in the source has a Japanese label and no English name", () => {
    const src = fileURLToPath(new URL("../..", import.meta.url));
    const files = [
      ...["shell/picker", "shell/components/shell"].flatMap((dir) =>
        readdirSync(join(src, dir))
          .filter((name) => /\.tsx?$/u.test(name) && !isTestSupport(name))
          // The Issue sheet's rows are its own work in progress.
          .filter((name) => name !== "IssueAssignmentPicker.tsx")
          .map((name) => join(dir, name)),
      ),
      "main/pane/newPanes.ts",
      "main/pane/paneRights.ts",
      "main/pane/paneService.ts",
      "main/pane/agentPages.ts",
      "main/pane/editorPages.ts",
      "editor/page/fileTree/tree.ts",
    ];
    const missing: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(src, file), "utf8");
      // A picker's rows, not a dialog's answers or a pane's buttons.
      if (file.startsWith("shell/") && !/PickerItem|pinned=\{/u.test(text))
        continue;
      const lines = text.split("\n");
      lines.forEach((line, index) => {
        if (!/^\s*(\{ )?(word: "[^"]*", )?label: ["`]/u.test(line)) return;
        if (!JAPANESE.test(line)) return;
        // What the bar of a list's scopes is called to a screen reader: no row.
        if (lines[index - 1]?.trim() === "scope={{") return;
        // The label may run over a few lines; `english` follows it, or
        // `of`: what is there now, called by its own name.
        const near = lines.slice(index, index + 6);
        if (!near.some((one) => /\b(?:english|of):/u.test(one)))
          missing.push(`${file}:${String(index + 1)}`);
      });
    }
    expect(missing).toEqual([]);
  });
});

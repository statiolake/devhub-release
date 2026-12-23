// @vitest-environment jsdom
/**
 * What the command line offers and what it runs are one table
 * (`docs/keybindings.md` "The command line"), the Editor's side: in an
 * Editor and where there is none (a terminal, a browser, an Agent pane),
 * every name offered, and every line typed before that is offered again,
 * is one that runs there. What DevHub's do with each in view is
 * `main/shell/commandLineOffers.test.ts`'s.
 */

import { describe, expect, it } from "vitest";
import {
  lineRuns,
  readLine,
  whoRuns,
  type CommandTable,
} from "../../model/commandLine";
import {
  commandLineEntries,
  commandLineTable,
} from "../../model/commandLineEntries";
import { builtinRegistry } from "../core/builtins";
import { editor, pageUnderJsdom } from "./controller.testKit";
import { editorCommands } from "./lineCompletion";

pageUnderJsdom();

const registry = builtinRegistry("mac");
const entries = commandLineEntries({ bindings: [], available: () => true });

/** Lines typed before: DevHub's, the Editor's, a pane's, a path, a typo, none's. */
const TYPED = [
  "toggle_sidebar",
  "toggle_sidebar now",
  "pane list",
  "pane nonsense",
  "split",
  "split notes.md",
  "w",
  "%s/a/b/g",
  "'<,'>sort",
  "12",
  "!ls",
  "e notes.md | set number",
  "ka",
  "action:noSuchAction",
  "only",
  "wirte",
];

const offered = (table: CommandTable) =>
  table
    .all()
    .filter((one) => one.disabled !== true)
    .map((one) => one.name);

describe("a line opened with no Editor", () => {
  const table = commandLineTable(entries, editorCommands(registry));

  it("offers only names that run there", () => {
    for (const name of offered(table)) {
      const who = whoRuns(table, name, false);
      expect(who, name).toMatchObject({ kind: "devhub" });
      if (who.kind === "devhub" && who.line !== undefined)
        expect(readLine(table, who.line), name).toMatchObject({ kind: "run" });
    }
  });

  it("offers again only the lines that run there", () => {
    expect(TYPED.filter((line) => lineRuns(table, line))).toEqual([
      "toggle_sidebar",
      "pane list",
      "split",
    ]);
  });
});

describe("a line opened in an Editor", () => {
  const at = async () => {
    const e = await editor();
    e.keys(":");
    const context = e.lineContext(":");
    const table = commandLineTable(entries, context.editorCommands);
    return {
      table,
      reads: (line: string) => context.target?.reads?.(line) === true,
    };
  };

  it("offers only names that run there", async () => {
    const { table, reads } = await at();
    const names = offered(table);
    expect(names).toContain("write");
    expect(names).not.toContain("only");
    for (const name of names) {
      const who = whoRuns(table, name, true);
      if (who.kind === "devhub") continue;
      expect(who, name).toEqual({ kind: "editor" });
      // By its name; what it needs after it is typed next.
      const named = registry.exMatches(name);
      if (named.length === 0) expect(reads(name), name).toBe(true);
      else
        expect(
          named.map((one) => one.name),
          name,
        ).toEqual([name]);
    }
  });

  it("offers again only the lines that run there", async () => {
    const { table, reads } = await at();
    expect(TYPED.filter((line) => lineRuns(table, line, reads))).toEqual([
      "toggle_sidebar",
      "pane list",
      "split",
      "split notes.md",
      "w",
      "%s/a/b/g",
      "'<,'>sort",
      "12",
      "!ls",
      "e notes.md | set number",
      "ka",
    ]);
  });
});

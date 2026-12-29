/**
 * Every press of a page or a menu runs a command, or is counted with why
 * (`actsOutsideCommands.ts`): a new button that bypasses the commands fails
 * here until it runs one, or is written down. The pages are the window's,
 * the Editor's, DevHub's other windows' and the phone's.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OTHER_ACTS, PRESSES, WHY, type Why } from "./actsOutsideCommands.js";

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));

/** The files under `dir` (from `src`) ending in `extension`, tests left out. */
function files(dir: string, extension: string): readonly string[] {
  return (readdirSync(join(SRC, dir), { recursive: true }) as string[])
    .filter(
      (one) => one.endsWith(extension) && !one.endsWith(`.test${extension}`),
    )
    .map((one) =>
      relative(SRC, join(SRC, dir, one))
        .split("\\")
        .join("/"),
    )
    .sort();
}

/** The text from `start` to the close of the first `{` after it. */
function balanced(text: string, start: number): string {
  const open = text.indexOf("{", start);
  if (open < 0) return text.slice(start);
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}") {
      depth--;
      if (depth === 0) return text.slice(start, at + 1);
    }
  }
  return text.slice(start);
}

/** Where pages are: the window's, the Editor's, DevHub's other windows', the phone's. */
const PAGES = [
  "shell",
  "editor/page",
  "settings",
  "taskManager",
  "tokenManager",
  "pageOverlay",
  "web",
] as const;

/** A press handled, or handed to a button that waits for its answer (`AskButton`) or is one glyph (`IconButton`). */
const PAGE_PRESS =
  /\bon(?:Click|Select)=\{|(?<=<AskButton\b[^<]*)\bask=\{|(?<=<IconButton\b[^<]*)\bonPress=\{/gu;
const MENU_PRESS = /\bclick:\s*\(/gu;

/** How many presses of `file` run no command. */
function pressesOutsideCommands(file: string, press: RegExp): number {
  const text = readFileSync(join(SRC, file), "utf8");
  const runs = PRESSES.find((one) => one.source === file)?.runs ?? [];
  // A menu's `runCommand(`, a page's `runCommandLine(` / `commandLineRun(`,
  // or a call of the file's own function by its bare name (not `.then(`,
  // not `x.run(`).
  const own = runs.length === 0 ? "" : `|(?<![.\\w])(?:${runs.join("|")})\\(`;
  const command = new RegExp(
    `\\b(?:runCommand|runCommandLine|commandLineRun)\\(${own}`,
    "u",
  );
  let count = 0;
  for (const found of text.matchAll(press))
    if (!command.test(balanced(text, found.index))) count++;
  return count;
}

const counted = (presses: Readonly<Partial<Record<Why, number>>>): number =>
  Object.values(presses).reduce<number>((sum, n) => sum + (n ?? 0), 0);

describe("acts outside the commands", () => {
  const scanned = new Map<string, number>([
    ...PAGES.flatMap((dir) => files(dir, ".tsx")).map(
      (file) => [file, pressesOutsideCommands(file, PAGE_PRESS)] as const,
    ),
    ...files("main", ".ts").map(
      (file) => [file, pressesOutsideCommands(file, MENU_PRESS)] as const,
    ),
  ]);

  it("are every press of a page or a menu that runs no command, counted by why", () => {
    const found = Object.fromEntries([...scanned].filter(([, n]) => n > 0));
    const listed = Object.fromEntries(
      PRESSES.filter((one) => counted(one.presses) > 0).map((one) => [
        one.source,
        counted(one.presses),
      ]),
    );
    expect(found).toEqual(listed);
  });

  it("name only files there are, each once", () => {
    const names = PRESSES.map((one) => one.source);
    expect(names.filter((one) => !scanned.has(one))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("say what each one still to be a command is", () => {
    expect(
      PRESSES.filter(
        (one) => (one.presses.todo ?? 0) > 0 && (one.todo ?? "") === "",
      ).map((one) => one.source),
    ).toEqual([]);
    for (const why of Object.values(WHY)) expect(why.length).toBeGreaterThan(0);
    for (const one of OTHER_ACTS) expect(one.why.length).toBeGreaterThan(0);
  });
});

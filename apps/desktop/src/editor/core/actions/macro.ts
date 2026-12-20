/**
 * Macros (`docs/editor.md` "Marks, jumps, macros"): `q{reg}` records the keys
 * typed (each IME commit as its text) and `q` stores them in the register as
 * charwise text in Vim notation, `qA` appending. `@{reg}` runs a register's
 * text as keys, `[count]` times, stopping at the first command that fails;
 * `@@` is the register last run, `Q` (Neovim) the one last recorded, `@:`
 * the last ex line (the register `":`). In visual mode `@{reg}` runs once on
 * each selected line, like `:'<,'>normal @{reg}`. A macro runs once with
 * all the cursors: each command in it acts on all of them.
 *
 * The engine does the recording and `feedKeys` (`ChangeContext`); the keys
 * a macro runs are not recorded again.
 */

import type { ChangeContext } from "../context";
import { parseKeys } from "../keys";
import { defineAction, defineState } from "../registry";
import type { Key, RegisterValue } from "../types";

/** The register `@@` runs: the last one `@` ran (`":` included). */
export const lastExecuted = defineState<string | undefined>({
  id: "macroLastExecuted",
  scope: "engine",
  init: () => undefined,
});

/** The register `Q` runs: the last one `q` recorded. */
export const lastRecorded = defineState<string | undefined>({
  id: "macroLastRecorded",
  scope: "engine",
  init: () => undefined,
});

/** The registers `q` records into (`:help q`): letters, digits and `"`. */
const RECORDABLE = /^[a-zA-Z0-9"]$/u;

/** A register's text as Vim runs it: a linewise register ends in a line end. */
function textOf(value: RegisterValue): string {
  const text = value.values.flat().join("\n");
  return value.type === "line" ? `${text}\n` : text;
}

/** The keys of a register's text: raw control characters (a macro yanked from Vim) are keys too. */
function keysOf(text: string): Key[] {
  return parseKeys(
    text
      .replaceAll("\x1b", "<Esc>")
      .replaceAll("\r", "<CR>")
      .replaceAll("\n", "<CR>")
      .replaceAll("\t", "<Tab>"),
  );
}

/**
 * Run register `name` `count` times. False (and the command failed) where
 * the register is empty or invalid, or a command in it failed: the rest of
 * the count does not run.
 */
function run(ctx: ChangeContext, name: string, count: number): boolean {
  if (name === ":") {
    const line = ctx.registers.get(":");
    if (line === undefined) {
      ctx.error("E30: 繰り返すコマンドがありません");
      return false;
    }
    const text = line.values.flat().join("\n");
    // The first repetition that fails stops the count.
    for (let i = 0; i < count; i++) if (!ctx.runEx(text)) return false;
    return true;
  }
  if (!ctx.registers.isValid(name) || /^[_+*]$/u.test(name)) {
    ctx.error(`E354: レジスタ名が正しくありません: '${name}'`);
    return false;
  }
  const value = ctx.registers.get(name);
  if (value === undefined) {
    ctx.error(`E748: レジスタ ${name} は空です`);
    return false;
  }
  let keys: Key[];
  try {
    keys = keysOf(textOf(value));
  } catch (e) {
    ctx.error(e instanceof Error ? e.message : String(e));
    return false;
  }
  for (let i = 0; i < count; i++) {
    if (!ctx.feedKeys(keys)) {
      ctx.fail();
      return false;
    }
  }
  return true;
}

/** `@{char}`: `@` is the register last run, anything else a register. */
function resolve(ctx: ChangeContext, char: string): string | undefined {
  if (char !== "@") return char;
  const last = ctx.get(lastExecuted);
  if (last === undefined) ctx.error("E748: 前に実行したレジスタがありません");
  return last;
}

export const record = defineAction({
  id: "macroRecord",
  title: "マクロの記録を始める / やめる",
  english: "Record Macro / Stop Recording",
  keys: ["q"],
  modes: ["normal"],
  chars: ({ recording }) => (recording ? 0 : 1),
  run(ctx) {
    const register = ctx.recording;
    if (register !== undefined) {
      const keys = ctx.stopRecording();
      const text = keys.map((k) => (k === "<" ? "<lt>" : k)).join("");
      ctx.registers.yank(register, {
        type: "char",
        values: [text.split("\n")],
      });
      ctx.set(lastRecorded, register);
      return;
    }
    const name = ctx.chars[0];
    if (!RECORDABLE.test(name)) {
      ctx.fail();
      return;
    }
    ctx.startRecording(name);
  },
});

export const execute = defineAction({
  id: "macroExecute",
  title: "レジスタのマクロを実行",
  english: "Run Macro",
  keys: ["@"],
  modes: ["normal"],
  chars: 1,
  run(ctx, count) {
    const name = resolve(ctx, ctx.chars[0]);
    if (name === undefined) return;
    ctx.set(lastExecuted, name);
    run(ctx, name, count);
  },
});

export const executeLastRecorded = defineAction({
  id: "macroExecuteLastRecorded",
  title: "最後に記録したマクロを実行",
  english: "Run Last Recorded Macro",
  keys: ["Q"],
  modes: ["normal"],
  run(ctx, count) {
    const name = ctx.get(lastRecorded);
    if (name === undefined) {
      ctx.error("E748: 記録したレジスタがありません");
      return;
    }
    ctx.set(lastExecuted, name);
    run(ctx, name, count);
  },
});

export const executeVisual = defineAction({
  id: "macroExecuteVisual",
  title: "選択した各行でマクロを実行",
  english: "Run Macro on Selected Lines",
  keys: ["@"],
  modes: ["visual"],
  chars: 1,
  run(ctx, count) {
    const name = resolve(ctx, ctx.chars[0]);
    if (name === undefined) return;
    ctx.set(lastExecuted, name);
    const lines = new Set<number>();
    for (const c of ctx.cursors.cursors) {
      const a = c.anchor.lineNumber;
      const h = c.head.lineNumber;
      for (let l = Math.min(a, h); l <= Math.max(a, h); l++) lines.add(l);
    }
    ctx.enterMode("normal");
    // As `:normal` on a range: the lines are numbered once, not followed
    // through what the macro does to the text.
    for (const line of [...lines].sort((a, b) => a - b)) {
      if (line > ctx.buffer.getLineCount()) break;
      ctx.placeCursors([{ lineNumber: line, column: 1 }], 0);
      if (!run(ctx, name, count)) return;
    }
  },
});

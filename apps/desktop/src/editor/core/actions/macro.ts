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

import { keysOfText, textOfKeys } from "../keys";
import { valueText, textValue } from "../registers";
import { vimError, uncoded } from "../../../model/vimErrors";
import { failureText } from "../../../model/failure";
import type { ChangeContext, RegisterValue } from "../context";
import { onEachLine } from "../eachLine";
import { linesIn, linesSelected, mergeSharing } from "../lineSpans";
import { defineAction, defineState } from "../registry";
import type { Key } from "../types";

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

/**
 * What `@{char}` and `:@{char}` run: the register (`@` is the one last run)
 * and its text, noted as the one last run. Nothing, and the reason said,
 * where there is none to run.
 */
export function registerToRun(
  ctx: ChangeContext,
  char: string,
): { readonly name: string; readonly value: RegisterValue } | undefined {
  const name = char === "@" ? ctx.get(lastExecuted) : char;
  if (name === undefined) {
    ctx.error(vimError.noLastRegister);
    return undefined;
  }
  if (!ctx.registers.isRunnable(name)) {
    ctx.error(vimError.registerName(name));
    return undefined;
  }
  const value = ctx.registers.get(name);
  if (value === undefined) {
    ctx.error(
      name === ":" ? vimError.noLastCommand : vimError.emptyRegister(name),
    );
    return undefined;
  }
  ctx.set(lastExecuted, name);
  return { name, value };
}

/**
 * How register `char` runs `count` times, as one undo step, stopping at the
 * first command that fails. The run is false, and the command failed, then.
 */
function macroOf(
  ctx: ChangeContext,
  char: string,
  count: number,
): (() => boolean) | undefined {
  const found = registerToRun(ctx, char);
  if (found === undefined) return undefined;
  let once: () => boolean;
  if (found.name === ":") {
    const line = found.value.values.flat().join("\n");
    once = () => ctx.runEx(line);
  } else {
    let keys: readonly Key[];
    try {
      keys = keysOfText(valueText(found.value));
    } catch (e) {
      ctx.error(uncoded(failureText(e)));
      return undefined;
    }
    once = () => ctx.feedKeys(keys, { oneUndoStep: true });
  }
  return () =>
    ctx.oneUndoStep(() => {
      for (let i = 0; i < count; i++) {
        if (!once()) {
          ctx.fail();
          return false;
        }
      }
      return true;
    });
}

export const record = defineAction({
  id: "macroRecord",
  title: "マクロの記録を始める / やめる",
  english: "Record Macro / Stop Recording",
  keys: ["q"],
  modes: ["normal", "visual"],
  chars: ({ recording }) => (recording ? 0 : 1),
  run(ctx) {
    const register = ctx.recording;
    if (register !== undefined) {
      const keys = ctx.stopRecording();
      const text = textOfKeys(keys);
      ctx.registers.yank(register, textValue(text));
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
    macroOf(ctx, ctx.chars[0], count)?.();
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
      ctx.error(vimError.noRecordedRegister);
      return;
    }
    macroOf(ctx, name, count)?.();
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
    const run = macroOf(ctx, ctx.chars[0], count);
    if (run === undefined) return;
    const lines = linesIn(mergeSharing(ctx.cursors.cursors.map(linesSelected)));
    ctx.enterMode("normal");
    onEachLine(ctx, lines, run);
  },
});

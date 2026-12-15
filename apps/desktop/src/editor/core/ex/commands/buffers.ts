/**
 * Buffers (`:help buffer-list`): `:b :bn :bN :bp :bf :br :bl :ls :files
 * :buffers :bd :bw`. They are the session's operations
 * (`editor/session/buffers.ts`), run once however many cursors there are. A
 * buffer that is not found is Vim's E86 / E93 / E94, none listed E85. A
 * modified buffer does not stop `:b` (Neovim's 'hidden').
 *
 * A number before the name names buffers too: `:3b` is `:b 3`, `:2bd` is
 * `:bd 2`, `:2,4bd` the buffers 2 to 4 that there are (listed ones for
 * `:bd`), `:%bd` all of them; none there is E516 (E517 for `:bw`). The
 * arguments are buffer names (`%`, `#` are the window's buffers:
 * `findBuffer`), not file names.
 *
 * Not here: `:sb` and `:ball`, and `:bunload`.
 */

import {
  deleteBuffers,
  editBuffer,
  edgeBuffer,
  findBuffer,
  formatBufferLine,
  listBuffers,
  stepBuffer,
  type Found,
} from "../../../session/buffers";
import { andThen, failed, ok, type Step } from "../../../session/model";
import type { ExContext } from "../../context";
import { defineEx } from "../../registry";

/** Edit the buffer `found` names, or fail with its error. */
function editFound(ctx: ExContext, found: Found): void {
  const { state } = ctx.session;
  // Another buffer is a jump (Vim's setpcmark): `CTRL-O` comes back.
  if (found.error === undefined && found.buffer !== ctx.buffer.id)
    ctx.markJump();
  ctx.session.apply(
    found.error === undefined
      ? editBuffer(state, { buffer: found.buffer })
      : failed(state, found.error),
  );
}

export const buffer = defineEx({
  name: "buffer",
  title: "番号か名前のバッファに切り替える",
  english: "Switch to the buffer by number or name",
  abbrev: "b",
  bang: true,
  bar: true,
  args: "raw",
  complete: "buffer",
  range: "number",
  run(ctx, command) {
    const arg = command.args.trim();
    const { state } = ctx.session;
    const n = command.spans?.[0].end;
    if (n !== undefined) {
      if (arg !== "") {
        ctx.error(`E488: 余分な文字があります: ${arg}`);
        return;
      }
      // `:$b`: the last buffer
      const last = Math.max(...state.buffers.keys());
      editFound(ctx, findBuffer(state, String(n === Infinity ? last : n)));
      return;
    }
    // `:b` alone stays on the buffer the window shows
    if (arg === "") return;
    editFound(ctx, findBuffer(state, arg));
  },
});

/** The count `:bn [N]` takes: absent is 1. */
function stepCount(ctx: ExContext, arg: string): number | undefined {
  const a = arg.trim();
  if (a === "") return 1;
  if (!/^\d+$/u.test(a)) {
    ctx.error(`E488: 余分な文字があります: ${a}`);
    return undefined;
  }
  if (Number(a) === 0) {
    ctx.error("E939: 回数には正の数を指定してください");
    return undefined;
  }
  return Number(a);
}

function step(ctx: ExContext, sign: 1 | -1, arg: string): void {
  const count = stepCount(ctx, arg);
  if (count === undefined) return;
  editFound(ctx, stepBuffer(ctx.session.state, sign * count));
}

export const bnext = defineEx({
  name: "bnext",
  title: "次のバッファ",
  english: "Next buffer",
  abbrev: "bn",
  bang: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => step(ctx, 1, command.args),
});

export const bprevious = defineEx({
  name: "bprevious",
  title: "前のバッファ",
  english: "Previous buffer",
  abbrev: "bp",
  bang: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => step(ctx, -1, command.args),
});

export const bNext = defineEx({
  name: "bNext",
  title: "前のバッファ（:bprevious と同じ）",
  english: "Previous buffer (same as :bprevious)",
  abbrev: "bN",
  bang: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => step(ctx, -1, command.args),
});

function edge(ctx: ExContext, last: boolean): void {
  editFound(ctx, edgeBuffer(ctx.session.state, last));
}

export const bfirst = defineEx({
  name: "bfirst",
  title: "最初のバッファ",
  english: "First buffer",
  abbrev: "bf",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx) => edge(ctx, false),
});

export const brewind = defineEx({
  name: "brewind",
  title: "最初のバッファ（:bfirst と同じ）",
  english: "First buffer (same as :bfirst)",
  abbrev: "br",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx) => edge(ctx, false),
});

export const blast = defineEx({
  name: "blast",
  title: "最後のバッファ",
  english: "Last buffer",
  abbrev: "bl",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx) => edge(ctx, true),
});

/** `:ls[!] [flags]` and its names: the buffer list as its output (one line: the message line). */
function list(ctx: ExContext): void {
  const { state } = ctx.session;
  const entries = listBuffers(state, {
    bang: ctx.command.bang,
    flags: ctx.command.args,
  });
  if (entries.length === 0) return;
  ctx.output(
    entries.map((entry) => formatBufferLine(state, entry)).join("\n"),
    `:${ctx.command.name}`,
  );
}

export const ls = defineEx({
  name: "ls",
  title: "バッファの一覧",
  english: "List buffers",
  bang: true,
  bar: true,
  args: "raw",
  run: (ctx) => list(ctx),
});

export const files = defineEx({
  name: "files",
  title: "バッファの一覧（:ls と同じ）",
  english: "List buffers (same as :ls)",
  bang: true,
  bar: true,
  args: "raw",
  run: (ctx) => list(ctx),
});

export const buffers = defineEx({
  name: "buffers",
  title: "バッファの一覧（:ls と同じ）",
  english: "List buffers (same as :ls)",
  bang: true,
  bar: true,
  args: "raw",
  run: (ctx) => list(ctx),
});

/**
 * `:bd[!] [N|name …]` (`wipe`: `:bw`), the current buffer without an
 * argument; one after another, as the session does, so the ones before a
 * failure stay deleted.
 */
function remove(ctx: ExContext, wipe: boolean): void {
  const { state } = ctx.session;
  const names = ctx.command.args.trim().split(/\s+/u).filter(Boolean);
  const span = ctx.command.spans?.[0];
  if (span !== undefined && names.length > 0) {
    ctx.error(`E488: 余分な文字があります: ${names.join(" ")}`);
    return;
  }
  let targets = names.length > 0 ? names : ["%"];
  if (span !== undefined) {
    targets = [...state.buffers.values()]
      .filter(
        (b) =>
          b.number >= span.start && b.number <= span.end && (wipe || b.listed),
      )
      .sort((a, b) => a.number - b.number)
      .map((b) => String(b.number));
    if (targets.length === 0) {
      ctx.error(
        wipe
          ? "E517: 破棄するバッファがありません"
          : "E516: 削除するバッファがありません",
      );
      return;
    }
  }
  let result: Step = ok(state);
  for (const name of targets) {
    result = andThen(result, (s) => {
      const found = findBuffer(s, name);
      return found.error === undefined
        ? deleteBuffers(s, {
            buffers: [found.buffer],
            force: ctx.command.bang,
            wipe,
          })
        : failed(s, found.error);
    });
  }
  ctx.session.apply(result);
}

export const bdelete = defineEx({
  name: "bdelete",
  title: "バッファを一覧から外して閉じる",
  english: "Unlist the buffer and close it",
  range: "number",
  abbrev: "bd",
  bang: true,
  bar: true,
  args: "raw",
  complete: "buffer",
  run: (ctx) => remove(ctx, false),
});

export const bwipeout = defineEx({
  name: "bwipeout",
  title: "バッファを閉じ、マークなどの記録も消す",
  english: "Close the buffer and forget its marks and history",
  range: "number",
  abbrev: "bw",
  bang: true,
  bar: true,
  args: "raw",
  complete: "buffer",
  run: (ctx) => remove(ctx, true),
});

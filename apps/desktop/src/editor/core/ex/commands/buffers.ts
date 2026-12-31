/**
 * Buffers (`:help buffer-list`): the session's operations, as the keys' are
 * (`actions/tabsBuffers.ts`). A modified buffer does not stop `:b` (Neovim's
 * 'hidden').
 *
 * A number before the name names buffers too: `:3b` is `:b 3`, `:2,4bd` the
 * buffers 2 to 4 that there are (listed ones for `:bd`), `:%bd` all of them.
 * The arguments are buffer names (`%`, `#` are the window's buffers:
 * `findBuffer`), not file names.
 *
 * Not here: `:sb` and `:ball`, and `:bunload`.
 */

import { spanHas } from "../../lineSpans";
import { numberArgument, numberBefore } from "../dispatch";
import { vimError } from "../../../../model/vimErrors";
import {
  buffersInOrder,
  deleteBuffers,
  findBuffer,
  formatBufferLine,
  listBuffers,
  numberedBuffer,
  stepBuffer,
} from "../../../session/buffers";
import { andThen, failed, ok, type SessionStep } from "../../../session/model";
import type { ExContext } from "../../context";
import { editEdge, editFound } from "../../actions/tabsBuffers";
import { defineEx, defineExAs } from "../../registry";
import { namesTyped } from "../../fileNames";

export const buffer = defineEx({
  name: "buffer",
  title: "番号か名前のバッファに切り替える",
  english: "Switch to the buffer by number or name",
  abbreviation: "b",
  bang: true,
  apart: true,
  bar: true,
  args: "raw",
  complete: "buffer",
  range: "number",
  run(ctx, command) {
    const arg = command.args;
    const { state } = ctx.session;
    const n = numberBefore(command);
    if (n !== undefined) {
      if (arg !== "") {
        ctx.error(vimError.trailing(arg));
        return;
      }
      // `:$b`: the last buffer
      const last = Math.max(...state.buffers.keys());
      editFound(ctx, numberedBuffer(state, n === Infinity ? last : n));
      return;
    }
    // `:b` alone stays on the buffer the window shows
    if (arg === "") return;
    editFound(ctx, findBuffer(state, arg));
  },
});

function step(ctx: ExContext, sign: 1 | -1, arg: string): void {
  const typed = numberArgument(arg);
  if (typed.kind === "refused") {
    ctx.error(typed.refusal);
    return;
  }
  const count = typed.value ?? 1;
  if (count === 0) {
    ctx.error(vimError.count);
    return;
  }
  editFound(ctx, stepBuffer(ctx.session.state, sign * count));
}

export const bnext = defineEx({
  name: "bnext",
  title: "次のバッファ",
  english: "Next buffer",
  abbreviation: "bn",
  bang: true,
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => step(ctx, 1, command.args),
});

export const bprevious = defineEx({
  name: "bprevious",
  title: "前のバッファ",
  english: "Previous buffer",
  abbreviation: "bp",
  bang: true,
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => step(ctx, -1, command.args),
});

export const bNext = defineExAs(bprevious, "bNext", "bN");

export const bfirst = defineEx({
  name: "bfirst",
  title: "最初のバッファ",
  english: "First buffer",
  abbreviation: "bf",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run: (ctx) => editEdge(ctx, false),
});

export const brewind = defineExAs(bfirst, "brewind", "br");

export const blast = defineEx({
  name: "blast",
  title: "最後のバッファ",
  english: "Last buffer",
  abbreviation: "bl",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run: (ctx) => editEdge(ctx, true),
});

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
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx) => list(ctx),
});

export const files = defineExAs(ls, "files");
export const buffers = defineExAs(ls, "buffers");

/**
 * `wipe`: `:bw`. One after another, as the session does, so the ones before a
 * failure stay deleted.
 */
function remove(ctx: ExContext, wipe: boolean): void {
  const { state } = ctx.session;
  const names = namesTyped(ctx.command.args);
  const span = ctx.command.spans?.[0];
  if (span !== undefined && names.length > 0) {
    ctx.error(vimError.trailing(names.join(" ")));
    return;
  }
  let targets = names.length > 0 ? names : ["%"];
  if (span !== undefined) {
    targets = buffersInOrder(state)
      .filter((b) => spanHas(span, b.number) && (wipe || b.listed))
      .map((b) => String(b.number));
    if (targets.length === 0) {
      ctx.error(vimError.noBufferToClose(wipe));
      return;
    }
  }
  let result: SessionStep = ok(state);
  for (const name of targets) {
    result = andThen(result, (s) => {
      const found = findBuffer(s, name);
      return found.kind === "ok"
        ? deleteBuffers(s, {
            buffers: [found.value],
            force: ctx.command.bang,
            wipe,
          })
        : failed(s, found.refusal);
    });
  }
  ctx.session.apply(result);
}

export const bdelete = defineEx({
  name: "bdelete",
  title: "バッファを一覧から外して閉じる",
  english: "Unlist the buffer and close it",
  range: "number",
  abbreviation: "bd",
  bang: true,
  apart: true,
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
  abbreviation: "bw",
  bang: true,
  apart: true,
  bar: true,
  args: "raw",
  complete: "buffer",
  run: (ctx) => remove(ctx, true),
});

/**
 * Ex commands that list or set what the editor remembers (`:help :reg`,
 * `:help :marks`, `:help :=`, `:help :mark`, `:help :undo`, `:help :@`):
 * `:reg :di :marks :=`, `:ma :k`, `:undo :redo`, `:@`. A listing of more than
 * one line is its output buffer (`:reg`, `:marks`).
 */

import { valueText } from "../../registers";
import { vimError } from "../../../../model/vimErrors";
import { markAt, putMark } from "../../actions/marks";
import { lastExecuted } from "../../actions/macro";
import type { ExCommand, ExContext } from "../../context";
import { defineEx } from "../../registry";
import { controlsShown } from "../../text";
import { bufferName, bufferOf } from "../../../session/model";

// ---- :reg :di --------------------------------------------------------------------

const REGISTER_ORDER = [
  '"',
  ..."0123456789",
  ..."abcdefghijklmnopqrstuvwxyz",
  "-",
  "*",
  "+",
  ".",
  ":",
  "%",
  "/",
];

function listRegisters(ctx: ExContext, command: ExCommand): void {
  const wanted = [...command.args.replaceAll(/\s+/gu, "")];
  const names =
    wanted.length > 0
      ? REGISTER_ORDER.filter((n) => wanted.includes(n))
      : REGISTER_ORDER;
  const rows: string[] = [];
  for (const name of names) {
    const value = ctx.registers.get(name);
    if (!value) continue;
    const type =
      value.type === "line" ? "l" : value.type === "block" ? "b" : "c";
    rows.push(`  ${type}  "${name}   ${controlsShown(valueText(value))}`);
  }
  ctx.output(["Type Name Content", ...rows].join("\n"), `:${command.name}`);
}

export const registers = defineEx({
  name: "registers",
  title: "レジスタの一覧",
  english: "List registers",
  abbreviation: "reg",
  bar: true,
  args: "raw",
  run: listRegisters,
});

export const display = defineEx({
  name: "display",
  title: "レジスタの一覧（:registers と同じ）",
  english: "List registers (same as :registers)",
  abbreviation: "di",
  bar: true,
  args: "raw",
  run: listRegisters,
});

// ---- :marks ----------------------------------------------------------------------

const MARK_ORDER = [
  "'",
  ..."abcdefghijklmnopqrstuvwxyz",
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "[",
  "]",
  "^",
  ".",
  "<",
  ">",
];

export const marksList = defineEx({
  name: "marks",
  title: "マークの一覧",
  english: "List marks",
  bar: true,
  args: "raw",
  run(ctx, command) {
    const wanted = [...command.args.replaceAll(/\s+/gu, "")];
    const names =
      wanted.length > 0
        ? MARK_ORDER.filter((n) => wanted.includes(n))
        : MARK_ORDER;
    const rows: string[] = [];
    for (const name of names) {
      const mark = markAt(ctx, name);
      if (mark === undefined) continue;
      const { pos } = mark;
      const text =
        mark.buffer === ctx.buffer.id
          ? ctx.buffer
              .getLineContent(
                Math.min(pos.lineNumber, ctx.buffer.getLineCount()),
              )
              .replace(/^\s+/u, "")
          : bufferName(
              ctx.session.state,
              bufferOf(ctx.session.state, mark.buffer),
            );
      rows.push(
        ` ${name} ${String(pos.lineNumber).padStart(6)} ${String(pos.column - 1).padStart(4)} ${text}`,
      );
    }
    if (wanted.length > 0 && rows.length === 0) {
      ctx.error(`E283: "${command.args.trim()}" に当たるマークがありません`);
      return;
    }
    ctx.output(["mark line  col file/text", ...rows].join("\n"), ":marks");
  },
});

// ---- := --------------------------------------------------------------------------

export const lineNumber = defineEx({
  name: "=",
  title: "行番号を表示する（範囲がなければ最終行の番号）",
  english: "Show the line number (no range: the last line's)",
  range: true,
  bar: true,
  args: "none",
  run(ctx, command) {
    if (!command.spans) {
      ctx.message(`全 ${String(ctx.buffer.getLineCount())} 行`);
      return;
    }
    ctx.message(`${String(command.spans[command.spans.length - 1].end)} 行目`);
  },
});

// ---- :mark :k --------------------------------------------------------------------

function setMarkAt(ctx: ExContext, command: ExCommand): void {
  const spans = command.spans;
  const line = spans
    ? spans[spans.length - 1].end
    : ctx.cursors.cursors[ctx.cursors.primary].head.lineNumber;
  if (!putMark(ctx, command.args.trim(), { lineNumber: line, column: 1 }))
    ctx.error("E191: 引数には英字 1 文字か ' か ` を指定してください");
}

export const mark = defineEx({
  name: "mark",
  title: "行にマークを付ける",
  english: "Set a mark on the line",
  abbreviation: "ma",
  range: true,
  bar: true,
  args: "required",
  run: setMarkAt,
});

export const k = defineEx({
  name: "k",
  title: "行にマークを付ける（:mark と同じ）",
  english: "Set a mark on the line (same as :mark)",
  range: true,
  bar: true,
  args: "required",
  run: setMarkAt,
});

// ---- :undo :redo -----------------------------------------------------------------

export const undo = defineEx({
  name: "undo",
  title: "元に戻す",
  english: "Undo",
  abbreviation: "u",
  bar: true,
  args: "none",
  run(ctx) {
    if (ctx.undo(1) === 0) ctx.fail();
  },
});

export const redo = defineEx({
  name: "redo",
  title: "やり直す",
  english: "Redo",
  abbreviation: "red",
  bar: true,
  args: "none",
  run(ctx) {
    if (ctx.redo(1) === 0) ctx.fail();
  },
});

// ---- :@ --------------------------------------------------------------------------

export const execute = defineEx({
  name: "@",
  title: "レジスタの中身をコマンドラインとして実行する",
  english: "Run a register's contents as a command line",
  range: true,
  bar: true,
  args: "none",
  register: true,
  run(ctx, command) {
    let name = command.register ?? "@";
    if (name === "@") {
      const last = ctx.get(lastExecuted);
      if (last === undefined) {
        ctx.error(vimError.noLastRegister);
        return;
      }
      name = last;
    }
    if (!ctx.registers.isRunnable(name)) {
      ctx.error(vimError.registerName(name));
      return;
    }
    const value = ctx.registers.get(name);
    if (!value) {
      ctx.error(
        name === ":" ? vimError.noLastCommand : vimError.emptyRegister(name),
      );
      return;
    }
    ctx.set(lastExecuted, name);
    // The cursor goes to the line of the range first.
    const spans = command.spans;
    if (spans) {
      ctx.placeCursors(
        [{ lineNumber: spans[spans.length - 1].end, column: 1 }],
        0,
      );
    }
    for (const line of value.values.flat()) {
      if (!ctx.runEx(line)) {
        ctx.fail();
        return;
      }
    }
  },
});

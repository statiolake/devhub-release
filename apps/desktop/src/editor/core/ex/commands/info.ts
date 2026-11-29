/**
 * Ex commands that list or set what the editor remembers (`:help :reg`,
 * `:help :marks`, `:help :=`, `:help :mark`, `:help :undo`, `:help :@`):
 * `:reg :di :marks :=`, `:ma :k`, `:undo :redo`, `:@`. A listing of more than
 * one line opens the pager.
 */

import { fileMarks, isFileMark, marks } from "../../actions/marks";
import { lastExecuted } from "../../actions/macro";
import type { ExCommand, ExContext, RegisterValue } from "../../context";
import type { TableRow } from "../../table";
import { defineEx } from "../../registry";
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

/** A register's text as `:reg` shows it: line ends as `^J`, control characters as `^X`. */
function shown(value: RegisterValue): string {
  const parts = value.values.map((lines) => lines.join("\n"));
  let text = parts.join("\n");
  if (value.type === "line") text += "\n";
  return [...text]
    .map((c) => {
      const code = c.codePointAt(0) ?? 0;
      if (code === 0x7f) return "^?";
      if (code < 0x20) return `^${String.fromCodePoint(code + 64)}`;
      return c;
    })
    .join("");
}

const REGISTER_TYPES: Readonly<Record<RegisterValue["type"], string>> = {
  char: "characters",
  line: "lines",
  block: "block",
};

function listRegisters(ctx: ExContext, command: ExCommand): void {
  const wanted = [...command.args.replaceAll(/\s+/gu, "")];
  const names =
    wanted.length > 0
      ? REGISTER_ORDER.filter((n) => wanted.includes(n))
      : REGISTER_ORDER;
  const rows: string[] = [];
  const table: TableRow[] = [];
  for (const name of names) {
    const value = ctx.registers.get(name);
    if (!value) continue;
    const type =
      value.type === "line" ? "l" : value.type === "block" ? "b" : "c";
    rows.push(`  ${type}  "${name}   ${shown(value)}`);
    table.push({
      cells: [
        { text: `"${name}`, mono: true },
        { text: REGISTER_TYPES[value.type], dim: true },
        { text: shown(value), mono: true },
      ],
    });
  }
  ctx.table(
    {
      title: "Registers",
      columns: [{ label: "Name" }, { label: "Type" }, { label: "Content" }],
      rows: table,
    },
    ["Type Name Content", ...rows].join("\n"),
  );
}

export const registers = defineEx({
  name: "registers",
  abbrev: "reg",
  bar: true,
  args: "raw",
  run: listRegisters,
});

export const display = defineEx({
  name: "display",
  abbrev: "di",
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
  bar: true,
  args: "raw",
  run(ctx, command) {
    const wanted = [...command.args.replaceAll(/\s+/gu, "")];
    const names =
      wanted.length > 0
        ? MARK_ORDER.filter((n) => wanted.includes(n === "'" ? "'" : n))
        : MARK_ORDER;
    const rows: string[] = [];
    const table: TableRow[] = [];
    const local = ctx.get(marks);
    const files = ctx.get(fileMarks);
    for (const name of names) {
      let text: string;
      let pos;
      // the line's text (buffer text), or another buffer's name
      let here = true;
      if (isFileMark(name)) {
        const mark = files.get(name);
        if (!mark) continue;
        pos = mark.pos;
        if (mark.buffer === ctx.buffer.id) {
          text = ctx.buffer
            .getLineContent(Math.min(pos.lineNumber, ctx.buffer.getLineCount()))
            .replace(/^\s+/u, "");
        } else {
          const { state } = ctx.session;
          text = bufferName(state, bufferOf(state, mark.buffer));
          here = false;
        }
      } else {
        pos = local.get(name);
        if (!pos) continue;
        text = ctx.buffer
          .getLineContent(Math.min(pos.lineNumber, ctx.buffer.getLineCount()))
          .replace(/^\s+/u, "");
      }
      rows.push(
        ` ${name} ${String(pos.lineNumber).padStart(6)} ${String(pos.column - 1).padStart(4)} ${text}`,
      );
      table.push({
        cells: [
          { text: name, mono: true },
          String(pos.lineNumber),
          String(pos.column - 1),
          here ? { text, mono: true } : { text, dim: true },
        ],
      });
    }
    if (wanted.length > 0 && rows.length === 0) {
      ctx.error(`E283: No marks matching "${command.args.trim()}"`);
      return;
    }
    ctx.table(
      {
        title: "Marks",
        columns: [
          { label: "Mark" },
          { label: "Line", align: "end" },
          { label: "Col", align: "end" },
          { label: "File / Text" },
        ],
        rows: table,
      },
      ["mark line  col file/text", ...rows].join("\n"),
    );
  },
});

// ---- := --------------------------------------------------------------------------

export const lineNumber = defineEx({
  name: "=",
  range: true,
  bar: true,
  args: "none",
  run(ctx, command) {
    if (!command.spans) {
      ctx.message(String(ctx.buffer.getLineCount()));
      return;
    }
    ctx.message(String(command.spans[command.spans.length - 1].end));
  },
});

// ---- :mark :k --------------------------------------------------------------------

function setMarkAt(ctx: ExContext, command: ExCommand): void {
  const name = command.args.trim();
  const mark = name === "`" ? "'" : name;
  if (!/^(?:[a-zA-Z]|['[\]<>])$/u.test(mark)) {
    ctx.error("E191: Argument must be a letter or forward/backward quote");
    return;
  }
  const spans = command.spans;
  const line = spans
    ? spans[spans.length - 1].end
    : ctx.cursors.cursors[ctx.cursors.primary].head.lineNumber;
  const pos = { lineNumber: line, column: 1 };
  if (isFileMark(mark)) {
    ctx.set(
      fileMarks,
      new Map(ctx.get(fileMarks)).set(mark, { buffer: ctx.buffer.id, pos }),
    );
  } else {
    ctx.set(marks, new Map(ctx.get(marks)).set(mark, pos));
  }
}

export const mark = defineEx({
  name: "mark",
  abbrev: "ma",
  range: true,
  bar: true,
  args: "required",
  run: setMarkAt,
});

export const k = defineEx({
  name: "k",
  range: true,
  bar: true,
  args: "required",
  run: setMarkAt,
});

// ---- :undo :redo -----------------------------------------------------------------

export const undo = defineEx({
  name: "undo",
  abbrev: "u",
  bar: true,
  args: "none",
  run(ctx) {
    if (ctx.undo(1) === 0) {
      ctx.message("Already at oldest change");
      ctx.fail();
    }
  },
});

export const redo = defineEx({
  name: "redo",
  abbrev: "red",
  bar: true,
  args: "none",
  run(ctx) {
    if (ctx.redo(1) === 0) {
      ctx.message("Already at newest change");
      ctx.fail();
    }
  },
});

// ---- :@ --------------------------------------------------------------------------

export const execute = defineEx({
  name: "@",
  range: true,
  bar: true,
  args: "none",
  register: true,
  run(ctx, command) {
    let name = command.register ?? "@";
    if (name === "@") {
      const last = ctx.get(lastExecuted);
      if (last === undefined) {
        ctx.error("E748: No previously used register");
        return;
      }
      name = last;
    }
    if (!ctx.registers.isValid(name) || /^[_+*]$/u.test(name)) {
      ctx.error(`E354: Invalid register name: '${name}'`);
      return;
    }
    const value = ctx.registers.get(name);
    if (!value) {
      ctx.error(
        name === ":"
          ? "E30: No previous command line"
          : `E748: Register ${name} is empty`,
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

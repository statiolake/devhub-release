/**
 * `:set` (`:help :set`) over every option by name or short name
 * (`ChangeContext.options`): `name` `noname` `invname` `name!` `name?`
 * `name&` `name=value` `name:value` `name+=value` `name-=value`
 * `name^=value`, several to a line, and `:set` alone (the options that are
 * not at their defaults), `:set all`, `:set all&`. Each argument is applied
 * in order; one that fails says why, stops the command, and leaves the ones
 * before it applied, as Vim does. A value an option's `validate` refuses
 * gives the reason it states (E474, E487).
 *
 * Queries show as `tabstop=4`, `noexpandtab`, `ignorecase`, several joined
 * by two spaces. `+=` `-=` `^=` on a string option work on items of a
 * comma list (`nrformats`, `whichwrap`, and any option whose default has a
 * comma), on the characters of others.
 */

import type { OptionInfo, OptionValue } from "../../context";
import type { ExContext } from "../../context";
import type { TableRow } from "../../table";
import { defineEx } from "../../registry";

/** Options that are comma lists whatever their default is. */
const COMMA_LISTS = new Set(["nrformats", "whichwrap"]);

const isList = (info: OptionInfo) =>
  COMMA_LISTS.has(info.name) ||
  (typeof info.default === "string" && info.default.includes(","));

/** The arguments of a `:set` line: split at blanks that no backslash escapes. */
function split(args: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (ch === "\\" && i + 1 < args.length) {
      current += ch + args[++i];
    } else if (/\s/u.test(ch)) {
      if (current !== "") out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current !== "") out.push(current);
  return out;
}

/** A value as typed: `\ ` is a blank and `\\` a backslash. */
const unescape = (value: string) => value.replace(/\\([ \t\\])/gu, "$1");

const escape = (value: string) => value.replace(/[ \t\\]/gu, "\\$&");

function show(info: OptionInfo, value: OptionValue): string {
  if (info.type === "boolean") return value ? info.name : `no${info.name}`;
  return `${info.name}=${typeof value === "string" ? escape(value) : String(value)}`;
}

const SYNTAX =
  /^(?<name>[A-Za-z]+)(?<op>\+=|-=|\^=|=|:|!|&vim|&vi|&|\?)?(?<value>[^]*)$/u;

class Failure extends Error {}

function setValue(ctx: ExContext, info: OptionInfo, value: OptionValue): void {
  const refused = ctx.options.set(info.name, value);
  if (refused !== undefined) throw new Failure(refused);
}

/** The value `+=` `-=` `^=` give. */
function combine(
  info: OptionInfo,
  now: OptionValue,
  op: "+=" | "-=" | "^=",
  text: string,
  arg: string,
): OptionValue {
  if (info.type === "number") {
    const n = number(text, arg);
    return op === "+="
      ? Number(now) + n
      : op === "-="
        ? Number(now) - n
        : Number(now) * n;
  }
  const value = unescape(text);
  const current = String(now);
  const list = isList(info);
  const items = list ? current.split(",").filter((s) => s !== "") : [];
  if (op === "-=") {
    if (list) {
      const at = items.indexOf(value);
      return at < 0 ? current : items.filter((_, i) => i !== at).join(",");
    }
    const at = current.indexOf(value);
    return at < 0
      ? current
      : current.slice(0, at) + current.slice(at + value.length);
  }
  if (list) {
    if (items.includes(value)) return current;
    return (op === "+=" ? [...items, value] : [value, ...items]).join(",");
  }
  return op === "+=" ? current + value : value + current;
}

function number(text: string, arg: string): number {
  if (!/^[+-]?\d+$/u.test(text))
    throw new Failure(`E521: Number required after =: ${arg}`);
  return Number(text);
}

/** Set or show one option; true when it listed options (`all`). */
function one(
  ctx: ExContext,
  arg: string,
  shown: string[],
  listed: TableRow[],
): boolean {
  const parsed = SYNTAX.exec(arg)?.groups;
  if (!parsed) throw new Failure(`E518: Unknown option: ${arg}`);
  const { name, op = "", value: text } = parsed;
  if (name === "all" && (op === "" || op.startsWith("&")) && text === "") {
    if (op === "") {
      lines(ctx, ctx.options.list(), shown, listed);
      return true;
    }
    for (const info of ctx.options.list()) setValue(ctx, info, info.default);
    return false;
  }
  let info = ctx.options.find(name);
  let prefix: "" | "no" | "inv" = "";
  if (!info && name.startsWith("no")) {
    info = ctx.options.find(name.slice(2));
    prefix = "no";
  } else if (!info && name.startsWith("inv")) {
    info = ctx.options.find(name.slice(3));
    prefix = "inv";
  }
  if (!info) throw new Failure(`E518: Unknown option: ${name}`);
  const invalid = new Failure(`E474: Invalid argument: ${arg}`);
  const now = ctx.options.get(info.name);
  if (prefix !== "") {
    if (info.type !== "boolean" || op !== "" || text !== "") throw invalid;
    setValue(ctx, info, prefix === "no" ? false : !now);
    return false;
  }
  if (op !== "=" && op !== ":" && !op.endsWith("=") && text !== "")
    throw invalid;
  if (op === "" || op === "?") {
    if (op === "" && info.type === "boolean") setValue(ctx, info, true);
    else shown.push(show(info, now));
  } else if (op === "!") {
    if (info.type !== "boolean") throw invalid;
    setValue(ctx, info, !now);
  } else if (op.startsWith("&")) {
    setValue(ctx, info, info.default);
  } else if (info.type === "boolean") {
    throw invalid;
  } else if (op === "=" || op === ":") {
    setValue(
      ctx,
      info,
      info.type === "number" ? number(text, arg) : unescape(text),
    );
  } else {
    setValue(
      ctx,
      info,
      combine(info, now, op as "+=" | "-=" | "^=", text, arg),
    );
  }
  return false;
}

/** The pager's lines of `list` (a header, then one option a line). */
function lines(
  ctx: ExContext,
  list: readonly OptionInfo[],
  shown: string[],
  listed: TableRow[],
): void {
  const sorted = [...list].sort((a, b) => (a.name < b.name ? -1 : 1));
  const rows = sorted.map(
    (info) => `  ${show(info, ctx.options.get(info.name))}`,
  );
  shown.push(["--- Options ---", ...rows].join("\n"));
  for (const info of sorted) {
    const value = ctx.options.get(info.name);
    listed.push({
      cells: [
        info.name,
        info.type === "boolean"
          ? value
            ? "on"
            : "off"
          : { text: String(value), mono: info.type === "string" },
        {
          text: ctx.options.isDefault(info.name) ? "default" : "set",
          dim: true,
        },
      ],
    });
  }
}

export const set = defineEx({
  name: "set",
  abbrev: "se",
  bar: true,
  args: "raw",
  complete: "option",
  run(ctx, command) {
    const shown: string[] = [];
    // the options a listing showed (`:set`, `:set all`): a table
    const listed: TableRow[] = [];
    let listing = false;
    const args = split(command.args);
    try {
      if (args.length === 0) {
        lines(
          ctx,
          ctx.options
            .list()
            .filter((info) => !ctx.options.isDefault(info.name)),
          shown,
          listed,
        );
        listing = true;
      }
      for (const arg of args) listing = one(ctx, arg, shown, listed) || listing;
    } catch (error) {
      if (error instanceof Failure) {
        ctx.error(error.message);
        return;
      }
      throw error;
    }
    // Queries of one line join as Vim's do; a listing is a table.
    if (listing) {
      ctx.table(
        {
          title: "Options",
          columns: [{ label: "Option" }, { label: "Value" }, { label: "" }],
          rows: listed,
        },
        shown.join("  "),
      );
    } else if (shown.length > 0) ctx.message(shown.join("  "));
  },
});

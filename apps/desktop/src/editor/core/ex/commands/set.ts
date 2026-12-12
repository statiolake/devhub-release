/**
 * `:set`, `:setglobal`, `:setlanguage`, `:setwindow`, `:setbuffer` in the Editor
 * (`model/settingCommands.ts`, `docs/editor.md` "Settings"): each line is
 * read by the command line's grammar against the signatures derived from
 * the settings (`readLine`), so `:set editor.tab_width 2` is the same line
 * here as on DevHub's command line; the Editor runs it because a buffer's
 * and a window's values are its own.
 *
 * - `:set key value`: at the narrowest scope the setting admits (the
 *   buffer's or the window's, else the run-time global), and it says which.
 *   `:setlanguage` sets it for the current buffer's language.
 * - `:set key`: the value in effect and where it comes from; `:set` alone:
 *   a table of the settings whose value is not their default.
 * - `--unset` drops the value at that scope; `--persist` writes the
 *   setting's file (`settings.toml`, or `editor-settings.toml` for an
 *   extension's): its plain key, or with `:setlanguage` the language's
 *   section, waited for as any result is.
 *
 * There are no Vim option forms (`ts=4`, `noname`, `name!`, `name?`,
 * `+=`, `:setlocal`): `docs/editor.md` lists each old option's key.
 */

import {
  helpText,
  readLine,
  type CommandDeclaration,
} from "../../../../model/commandLine";
import {
  SETTING_COMMANDS,
  settingCommands,
  settingFile,
  settingRequest,
  sourceWords,
  type SettingCommand,
} from "../../../../model/settingCommands";
import type { SettingScope } from "../../../../model/settingLayers";
import { shown } from "../../../../model/schema";
import type { ExContext, OptionInfo, OptionValue } from "../../context";
import { DEADLINE_MS } from "../../pending";
import { defineEx, type ExEntry } from "../../registry";
import type { TableRow } from "../../table";

/** The five commands' declarations over the settings this page has (DevHub's and the extensions'). */
function declarations(ctx: ExContext): readonly CommandDeclaration[] {
  return settingCommands(
    ctx.options.list().map((info) => ({
      key: info.name,
      schema: info.schema,
      default: info.default,
      scopes: info.scopes,
      description: info.description,
    })),
  );
}

function said(info: OptionInfo, ctx: ExContext): string {
  const { value, source, language } = ctx.options.resolve(info.name);
  return `${info.name} = ${shown(value)} (${sourceWords(source, info.name, language)})`;
}

function run(name: SettingCommand, ctx: ExContext, args: string): void {
  const table = declarations(ctx);
  const read = readLine({ all: () => table }, `${name} ${args}`);
  if (read.kind === "refused") {
    ctx.error(`E: ${read.message}`);
    return;
  }
  if (read.kind === "help") {
    ctx.output(helpText(read.command));
    return;
  }
  const request = settingRequest(read.invocation);
  if ("error" in request) {
    ctx.error(`E: ${request.error}`);
    return;
  }
  if (request.kind === "list") {
    const rows: TableRow[] = [];
    for (const info of ctx.options.list()) {
      const { value, source, language } = ctx.options.resolve(info.name);
      if (value === info.default) continue;
      rows.push({
        cells: [
          { text: info.name, mono: true },
          { text: shown(value), mono: true },
          { text: sourceWords(source, info.name, language), dim: true },
        ],
      });
    }
    ctx.table(
      {
        title: "設定",
        columns: [{ label: "設定" }, { label: "値" }, { label: "どこの値か" }],
        rows,
      },
      rows.length === 0 ? "すべて既定値です" : `${String(rows.length)} 件`,
    );
    return;
  }
  const info = ctx.options.find(request.key);
  if (info === undefined)
    throw new Error(`set: ${request.key} was read but is no setting`);
  if (request.kind === "show") {
    ctx.message(said(info, ctx));
    return;
  }
  const value =
    request.kind === "set" ? (request.value as OptionValue) : undefined;
  if (request.persist) {
    // `:set` writes the global value; `:setlanguage` the language's.
    const written = name === "setlanguage" ? "language" : "global";
    const file = settingFile(info.name);
    const settled = ctx.options.persist(info.name, value, written);
    ctx.awaitResult(
      { server: "DevHub", what: file, settled, cancel: () => {} },
      (after) => {
        after.message(`${said(info, after)}: ${file} に書きました`);
      },
      { deadlineMs: DEADLINE_MS.long },
    );
    return;
  }
  const scope: SettingScope =
    SETTING_COMMANDS[name] ?? info.scopes[info.scopes.length - 1];
  const refused = ctx.options.set(info.name, value, scope);
  if (refused !== undefined) {
    ctx.error(`E: ${refused}`);
    return;
  }
  ctx.message(said(info, ctx));
}

const define = (name: SettingCommand, abbrev: string): ExEntry =>
  defineEx({
    name,
    abbrev,
    args: "raw",
    bar: true,
    complete: "option",
    run(ctx, command) {
      run(name, ctx, command.args);
    },
  });

export const set = define("set", "se");
export const setglobal = define("setglobal", "setg");
export const setlanguage = define("setlanguage", "setla");
export const setwindow = define("setwindow", "setw");
export const setbuffer = define("setbuffer", "setb");

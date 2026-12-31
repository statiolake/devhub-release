/**
 * `:set`, `:setglobal`, `:setlanguage`, `:setwindow`, `:setbuffer` in the
 * Editor (`model/settingCommands.ts`, `docs/editor.md` "Settings"): each line
 * is read by the command line's grammar against the signatures derived from the
 * settings (`readLine`), so `:set editor.tab_width 2` is the same line here as
 * on DevHub's command line; the Editor runs it because a buffer's and a
 * window's values are its own.
 *
 * There are no Vim option forms (`ts=4`, `noname`, `+=`, `:setlocal`):
 * `docs/editor.md` lists each old option's key.
 */

import { uncoded } from "../../../../model/vimErrors";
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
  editorSettingSaid,
  type SettingCommand,
} from "../../../../model/settingCommands";
import type {
  SettingValue,
  SettingDeclaration,
  SettingScope,
} from "../../../../model/settingLayers";
import type { ExContext } from "../../context";
import { DEADLINE_MS, askLater } from "../../pending";
import { defineEx, type ExEntry } from "../../registry";

/** Over the settings this page has (DevHub's and the extensions'). */
function declarations(ctx: ExContext): readonly CommandDeclaration[] {
  return settingCommands(ctx.options.list());
}

function said(info: SettingDeclaration, ctx: ExContext): string {
  return editorSettingSaid(info.key, ctx.options.resolve(info.key));
}

function run(name: SettingCommand, ctx: ExContext, args: string): void {
  const table = declarations(ctx);
  const read = readLine({ all: () => table }, `${name} ${args}`);
  if (read.kind === "refused") {
    ctx.error(uncoded(read.message));
    return;
  }
  if (read.kind === "help") {
    ctx.output(helpText(read.command), `:${name} --help`);
    return;
  }
  const asked = settingRequest(read.invocation);
  if (asked.kind === "refused") {
    ctx.error(uncoded(asked.refusal));
    return;
  }
  const request = asked.value;
  if (request.kind === "list") {
    const rows: string[] = [];
    for (const info of ctx.options.list()) {
      if (ctx.options.resolve(info.key).value === info.default) continue;
      rows.push(said(info, ctx));
    }
    // One changed setting is still a listing: its own buffer, as `:set`'s.
    ctx.output(
      rows.length === 0 ? "すべて既定値です" : ["設定", ...rows].join("\n"),
      `:${name}`,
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
    request.kind === "set" ? (request.value as SettingValue) : undefined;
  if (request.persist) {
    const written = name === "setlanguage" ? "language" : "global";
    const file = settingFile(info.key);
    ctx.awaitResult(
      askLater(file, () => ctx.options.persist(info.key, value, written)),
      (after) => {
        after.message(`${said(info, after)}: ${file} に書きました`);
      },
      { deadline: { kind: "after", ms: DEADLINE_MS.long } },
    );
    return;
  }
  const scope: SettingScope =
    SETTING_COMMANDS[name].scope ?? info.scopes[info.scopes.length - 1];
  const refused = ctx.options.set(info.key, value, scope);
  if (refused !== undefined) {
    ctx.error(uncoded(refused));
    return;
  }
  ctx.message(said(info, ctx));
}

const define = (name: SettingCommand, abbreviation: string): ExEntry =>
  defineEx({
    name,
    title: SETTING_COMMANDS[name].title,
    english: SETTING_COMMANDS[name].english,
    abbreviation,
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

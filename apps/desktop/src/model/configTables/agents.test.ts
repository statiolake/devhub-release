import { describe, expect, it } from "vitest";
import { AGENTS } from "./agents.js";
import { settingValueRefusal, type ConfigSetting } from "./declare.js";

const { claude, codex, antigravity, ask_before_commands } = AGENTS.keys;

const taken = (setting: ConfigSetting, value: unknown) =>
  settingValueRefusal(setting, value) === undefined;

describe("[agents.<cli>]", () => {
  it("refuses a model that is not one word", () => {
    for (const { model } of [claude.keys, codex.keys]) {
      expect(taken(model, "gpt-x")).toBe(true);
      for (const value of ["", "--resume", "two words"])
        expect(settingValueRefusal(model, value)).toEqual({
          code: "invalid_cli_default",
          hint: "書けるのは 1 つのモデル名（別名か完全な ID）です。",
        });
    }
  });

  it("refuses an effort the CLI does not take", () => {
    expect(taken(claude.keys.effort, "ultra")).toBe(false);
    expect(taken(codex.keys.effort, "ultra")).toBe(true);
    expect(taken(codex.keys.effort, "Hi gh")).toBe(false);
  });

  it("refuses a mode the CLI does not have", () => {
    expect(taken(claude.keys.mode, "full-access")).toBe(false);
    expect(taken(codex.keys.mode, "acceptEdits")).toBe(false);
    expect(taken(codex.keys.mode, "read-only")).toBe(true);
    expect(taken(antigravity.keys.mode, "dontAsk")).toBe(false);
  });

  it("says in the row which CLI does not take what was typed", () => {
    expect(codex.keys.effort.row.refused("HIGH")).toBe(
      'Codex は effort に "HIGH" を受け付けません',
    );
  });
});

describe("[agents] ask_before_commands", () => {
  it("names the first entry that is not a command's first words", () => {
    expect(settingValueRefusal(ask_before_commands, ["ssh", "ssh *"])).toEqual({
      code: "invalid_ask_command",
      at: [1],
    });
  });

  it("asks before the defaults and what can be read of the file while it cannot be read", () => {
    const { closed } = ask_before_commands.permission;
    expect(closed(["git push", "ssh *", 3])).toEqual([
      ...ask_before_commands.default,
      "git push",
    ]);
    expect(closed("all")).toEqual(ask_before_commands.default);
  });
});

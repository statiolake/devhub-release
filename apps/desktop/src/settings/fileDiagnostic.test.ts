/**
 * What the Settings window says of what is wrong with the file: what DevHub
 * runs on, why (`model/diagnosticReason.test.ts`), and what can be done.
 */

import { RUNS_ON_LAST_READ } from "../model/configPermissions";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { describe, expect, it } from "vitest";
import {
  diagnosticTechnical,
  fileDiagnosticMessage,
  leftOutText,
} from "./fileDiagnostic";
import { leftOutNotice, ruleMessage } from "../model/diagnosticReason";

describe("what is wrong with the file", () => {
  it("has its code in the report, and not on the screen", () => {
    const diagnostic = {
      code: "invalid_timeout",
      path: ["general", "x"],
    } as const;
    expect(diagnosticTechnical(diagnostic)).toBe("invalid_timeout general.x");
    const said = fileDiagnosticMessage(diagnostic);
    expect(said).toContain(ruleMessage("invalid_timeout"));
    expect(said).not.toContain("invalid_timeout");
  });

  it("says retired keys as their sentences, naming each key once", () => {
    const hint =
      'extensions."me/a".page は使われなくなりました。拡張機能のページは、ペーンになりました。このキーは削除してください。';
    const message = fileDiagnosticMessage({
      code: "retired_key",
      path: ["extensions", "me/a", "page"],
      hint,
    });
    expect(message).toBe(
      `${SETTINGS_FILE_NAME} を読み込めません。${RUNS_ON_LAST_READ}${hint}`,
    );
    expect(message.split('extensions."me/a".page')).toHaveLength(2);
  });

  it("says a key binding's problem alone: it is whole", () => {
    const hint = "pageHost（ペーンの見出しとツールバー）の x は使えません。";
    expect(
      leftOutText({
        code: "invalid_keybinding",
        path: ["keybindings", 1, "in"],
        entry: ["keybindings", 1],
        hint,
      }),
    ).toBe(
      `keybindings[1].in: ${hint}${SETTINGS_FILE_NAME} で直してください。`,
    );
  });

  it("says of a key DevHub does not know that it has no effect and can go, and no more", () => {
    expect(
      leftOutText({ code: "unknown_key", path: ["general", "colour"] }),
    ).toBe(
      "general.colour は、このバージョンの DevHub にない項目なので効果がなく、綴り間違いでなければ削除してかまいません。",
    );
    const hint = "browser.mode の内容は別の場所に移りました。";
    expect(
      leftOutText({ code: "retired_key", path: ["browser", "mode"], hint }),
    ).toBe(hint);
  });

  it("says what a key DevHub does not know costs, where it costs more than itself", () => {
    expect(
      leftOutText({
        code: "unknown_key",
        path: ["agent_profiles", 1, "colour"],
        entry: ["agent_profiles", 1],
      }),
    ).toContain("agent_profiles[1] は使われません");
  });

  it("says why any other entry is not used, and how it is put right, without its code", () => {
    expect(
      leftOutText({
        code: "invalid_type",
        path: ["terminal", "agent_access"],
        deletes: [["terminal", "agent_access"]],
      }),
    ).toBe(
      `${ruleMessage("invalid_type")}正しい値を設定すると置き換わり、削除するとデフォルトに戻ります。`,
    );
    // The value in force, which it can be replaced with.
    expect(
      leftOutText({
        code: "invalid_type",
        path: ["terminal", "agent_access"],
        deletes: [["terminal", "agent_access"]],
        now: "[]",
      }),
    ).toBe(
      `${ruleMessage("invalid_type")}今の値は \`[]\` です。この値に置き換えるか、ほかの値を設定すると直り、削除するとデフォルトに戻ります。`,
    );
    // More than a value: nothing is set over it.
    expect(
      leftOutText({
        code: "invalid_type",
        path: ["keybindings"],
        deletes: [["keybindings"]],
        goes: ['keybindings."<D-j>" = "show_terminal"'],
      }),
    ).toBe(
      `${ruleMessage("invalid_type")}ここに値を設定するには、残したい内容を移してから削除してください。削除するとデフォルトに戻ります。`,
    );
    expect(
      leftOutText({
        code: "invalid_profile_kind",
        path: ["agent_profiles", 1, "kind"],
        entry: ["agent_profiles", 1],
      }),
    ).toBe(
      `agent_profiles[1].kind: ${ruleMessage("invalid_profile_kind")}settings.toml で直してください。`,
    );
  });

  it("says that there are such entries as an error only where one is more than a key DevHub does not know", () => {
    const unknown = {
      code: "unknown_key",
      path: ["general", "colour"],
    } as const;
    expect(leftOutNotice(SETTINGS_FILE_NAME, [unknown])).toEqual({
      level: "info",
      summary: "settings.toml の general.colour を使っていません。",
      detail:
        "general.colour は、このバージョンの DevHub にない項目なので効果がなく、綴り間違いでなければ削除してかまいません。ほかの設定は使っています。",
    });
    expect(
      leftOutNotice(SETTINGS_FILE_NAME, [
        {
          code: "invalid_type",
          path: ["agent_profiles", 1, "kind"],
          entry: ["agent_profiles", 1],
          hint: "書けるのは文字列です。",
        },
      ]),
    ).toEqual({
      level: "error",
      summary: "settings.toml の agent_profiles[1].kind を使っていません。",
      detail:
        "書けるのは文字列です。agent_profiles[1] ごと使いません。ほかの設定は使っています。",
    });
    for (const other of [
      { code: "invalid_type", path: ["general", "notify_sound"] },
      {
        code: "unknown_key",
        path: ["agent_profiles", 1, "colour"],
        entry: ["agent_profiles", 1],
      },
    ] as const)
      expect(leftOutNotice(SETTINGS_FILE_NAME, [unknown, other]).level).toBe(
        "error",
      );
  });

  it("names the position when the diagnostic is about the file, not a field", () => {
    const message = fileDiagnosticMessage({
      code: "parse",
      location: { line: 27, column: 2 },
    });
    expect(message).toContain("TOML として正しくないため");
    expect(message).toContain("27 行目、2 列目: ");
  });
});

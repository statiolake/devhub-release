import { ok } from "./result.js";
import { CLOSES_ITSELF } from "./troubles.js";
import { RECOGNISED_HERE } from "./voiceInput.js";
import { NAMED_BEFORE } from "./workspaceSettings.js";
import { describe, expect, it } from "vitest";
import { settingsPath } from "./menuPath.js";
import {
  FOLDER_TRUST_COVERS,
  GIT_WITHOUT_PROGRAMS,
  packagesCondition,
  settingsCondition,
  untrustedCondition,
} from "./settingsProblems.js";

describe("a text said in both registers", () => {
  it.each([
    FOLDER_TRUST_COVERS,
    GIT_WITHOUT_PROGRAMS,
    NAMED_BEFORE,
    RECOGNISED_HERE,
    CLOSES_ITSELF,
  ])("says the same in each: $note", ({ message, note }) => {
    const plain = [
      ["ありません。", "ない。"],
      ["あります。", "ある。"],
      ["動きます。", "動く。"],
      ["閉じます。", "閉じる。"],
      ["使います。", "使う。"],
      ["なります。", "なる。"],
      ["してください。", "する。"],
      ["です。", "。"],
    ].reduce((text, [polite, one]) => text.replaceAll(polite!, one!), message);
    expect(plain).toBe(note);
  });
});

describe("the settings tree's standing notice", () => {
  const program = {
    file: "[editor.language_servers.fake]",
    kind: "program" as const,
    message:
      '言語サーバー fake は "/home/user/work/app/tools/server.mjs" を実行しますが、リポジトリ /home/user/work/app の中にあり、そのリポジトリは信頼されていません。そのため起動しません',
  };

  it("is taken down when nothing is wrong", () => {
    expect(settingsCondition("/home/user/work/app", [])).toBeUndefined();
  });

  it("names what is not used in one line and what to do in one, with no path in either", () => {
    const words = settingsCondition("/home/user/work/app/", [
      program,
      { ...program, message: "another" },
      { file: "editor-settings.toml", kind: "key", message: "x は使えません" },
    ])!;
    expect(words.summary).toBe(
      "app のエディタの設定のうち、[editor.language_servers.fake]、editor-settings.toml の一部を使っていません。",
    );
    expect(words.detail).toBe(
      `信頼していないフォルダのプログラムは実行しません。使うなら ${settingsPath("Trust")} でフォルダを信頼してください。editor-settings.toml: x は使えません。読めなかった設定は、そのファイルを直すと使われます。どれのことかは「詳細をコピー」で確認できます。`,
    );
    expect(`${words.summary}${words.detail}`).not.toMatch(/\/home|\n/u);
  });

  it("names the servers that do not run, once each, beside the settings not used", () => {
    const down = {
      file: "[editor.language_servers.gopls]",
      kind: "server" as const,
      server: "gopls",
      message:
        "gopls: gopls が PATH にありません（探した場所: /usr/local/bin, /usr/bin）",
      reason: "プログラム gopls が PATH にありません",
    };
    const words = settingsCondition("/home/user/work/app", [
      down,
      { ...down, message: "gopls: ended", reason: "終了しました" },
      { ...down, server: "pyright" },
      program,
    ])!;
    expect(words.summary).toBe(
      "app の言語サーバー gopls、pyright が動いていません。エディタの設定のうち、[editor.language_servers.fake] を使っていません。",
    );
    expect(words.detail).toMatch(
      /^gopls: プログラム gopls が PATH にありません。gopls: 終了しました。pyright: .*:lsp restart.*信頼/u,
    );
    expect(settingsCondition(undefined, [down])!.detail).toBe(
      "gopls: プログラム gopls が PATH にありません。言語サーバーは、プログラムをインストールするか設定を直してから、エディタの :lsp restart で起動してください。",
    );
  });

  it("keeps every problem whole, under the folder, for the copy", () => {
    const words = settingsCondition("/home/user/work/app", [program])!;
    expect(words.technical).toBe(
      `/home/user/work/app\n[editor.language_servers.fake]: ${program.message}`,
    );
  });

  it("says the person's own file without a folder", () => {
    const words = settingsCondition(undefined, [program])!;
    expect(words.summary).toBe(
      "エディタの設定のうち、[editor.language_servers.fake] を使っていません。",
    );
    expect(words.technical).toBe(
      `[editor.language_servers.fake]: ${program.message}`,
    );
    // Only what is wrong is said what to do about.
    expect(words.detail).not.toContain("読めなかった");
    expect(
      settingsCondition(undefined, [
        { file: "editor-settings.toml", kind: "key", message: "x" },
      ])!.detail,
    ).toBe(
      "editor-settings.toml: x。読めなかった設定は、そのファイルを直すと使われます。",
    );
  });
});

describe("what a folder goes without for want of trust", () => {
  const place = "リポジトリ /home/user/work/app";
  const without = (servers: string[], extensions: string[], files: string[]) =>
    untrustedCondition(
      "/home/user/work/app",
      { servers, extensions, files },
      ok(place),
    );

  it("is said in one line, whatever waits, with what trusting it does", () => {
    expect(without(["gopls"], ["Tasks"], ["a.toml"]).summary).toBe(
      "app では、言語サーバー gopls と拡張機能 Tasks を起動していません。フォルダの a.toml を読んでいません。",
    );
    expect(without([], [], ["a.toml"]).summary).toBe(
      "app では、フォルダの a.toml を読んでいません。",
    );
    const { detail } = without(["gopls"], [], []);
    expect(detail).toContain(`${place} を信頼していないためです。`);
    expect(detail).toContain("補完");
    expect(detail).toContain("信頼すると、");
    // The same files under the same trust are one note, whatever waits.
    expect(without(["gopls"], [], ["a.toml"]).technical).toBe(
      without(["gopls", "taplo"], ["Tasks"], ["a.toml"]).technical,
    );
  });
});

describe("the packages that could not be installed", () => {
  it("gives a cause one stop, whichever language it is in", () => {
    const failed = (message: string) => ({
      file: "gopls",
      kind: "package" as const,
      server: "gopls",
      message,
    });
    expect(
      packagesCondition([
        failed("The registry is down."),
        failed("止まった。"),
        failed("理由なし"),
      ])!.detail,
    ).toBe("The registry is down.止まった。理由なし。");
  });
});

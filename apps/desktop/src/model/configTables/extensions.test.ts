import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../config.js";
import {
  fileOf,
  codeOf,
  MINIMAL,
  refusalOf,
  settings,
  VERSION,
} from "../config.testKit.js";
import { REFUSED_KEYS, retiredKeySentences } from "../retiredKeys.js";

describe("extensions", () => {
  const text = settings(
    '[extensions."alice/docker.devhub"]\nversion = "v1.2.0"\nenabled = false\nsecrets = { token = "devhub://local/docker-hub-token" }\n[extensions."alice/docker.devhub".hosts]\n"build-box" = ["clipboard.read"]\n"build-box/toolchain" = []\n',
  );
  const code = (body: string) =>
    codeOf(() => parseConfig(settings(`[extensions."o/r"]\n${body}\n`)));

  it("has none by default", () => {
    expect(defaultConfig().extensions).toEqual({});
    expect(parseConfig(MINIMAL).extensions).toEqual({});
  });

  it("reads a valid table and writes it back", () => {
    const config = parseConfig(text);
    expect(config.extensions["alice/docker.devhub"]).toEqual({
      version: "v1.2.0",
      enabled: false,
      secrets: { token: "devhub://local/docker-hub-token" },
      hosts: { "build-box": ["clipboard.read"], "build-box/toolchain": [] },
    });
    expect(parseConfig(fileOf(config))).toEqual(config);
  });

  it("is enabled unless it says otherwise", () => {
    expect(
      parseConfig(settings('[extensions."o/r"]\nversion = "v1"\n')).extensions[
        "o/r"
      ]?.enabled,
    ).toBe(true);
  });

  it("says every retired key in Japanese: its keys, why, what to do", () => {
    // Latin words outside code spans are names, never an English phrase.
    const names = new Set([
      "DevHub",
      "VS",
      "Code",
      "Neovim",
      "Vim",
      "tmux",
      "SSH",
      "PATH",
      "Agent",
      "Issue",
      "ID",
      "TOML",
      "Project",
      "GitHub",
      "Orchestrator",
      "Claude",
      "Context",
      "GUI",
      "API",
      "Workflows",
      "Full",
      "Saving",
    ]);
    for (const pattern of Object.keys(REFUSED_KEYS)) {
      const said = retiredKeySentences(pattern);
      expect(said, pattern).toMatch(
        /^`[^`]+` (は使われなくなりました|の内容は別の場所に移りました)。[^。]+。.*このキーは削除してください。$/u,
      );
      const words =
        said.replace(/`[^`]*`/gu, "").match(/[A-Za-z][A-Za-z-]*/gu) ?? [];
      expect(
        words.filter((word) => !names.has(word)),
        pattern,
      ).toEqual([]);
    }
  });

  it("refuses page: a page is a pane, opened and closed as one", () => {
    const diagnostic = refusalOf(
      settings('[extensions."o/r"]\nversion = "v1"\npage = "on_demand"\n'),
    );
    expect(diagnostic).toMatchObject({
      code: "retired_key",
      path: 'extensions."o/r".page',
    });
    // Which key, why, what to do: a sentence each, once, in Japanese.
    expect(diagnostic?.hint).toBe(
      'extensions."o/r".page は使われなくなりました。拡張機能のページは、残したり隠したりするタブではなく、ペーンになりました。`show_page:<owner/repo>` でフォーカス中のペーンの右に開き、そのペーンと一緒に閉じます。このキーは削除してください。',
    );
  });

  it("says each error", () => {
    expect(code("")).toBe("missing_required_field");
    expect(code(VERSION)).toBe("invalid_type");
    expect(code('version = ""')).toBe("invalid_extension");
    expect(code('version = "v 1"')).toBe("invalid_extension");
    expect(code('version = "v1"\nenabled = "yes"')).toBe("invalid_type");
    expect(code('version = "v1"\nnope = 1')).toBe("unknown_key");
    // Moved to the settings tree, as a server's are.
    expect(code('version = "v1"\nsettings = { interval = 1 }')).toBe(
      "retired_key",
    );
    expect(code('version = "v1"\nsecrets = { t = 1 }')).toBe("invalid_type");
    expect(code('version = "v1"\nsecrets = { t = "Not A Name" }')).toBe(
      "invalid_secret_reference",
    );
    expect(code('version = "v1"\n[extensions."o/r".hosts]\nh = "x"')).toBe(
      "invalid_type",
    );
    // Keys and capability names, by `parseHostGrants`.
    expect(
      code('version = "v1"\n[extensions."o/r".hosts]\nlocal = ["secrets"]'),
    ).toBe("invalid_extension");
    expect(
      code('version = "v1"\n[extensions."o/r".hosts]\nh = ["clipboard"]'),
    ).toBe("invalid_extension");
    expect(code('version = "v1"\n[extensions."o/r".hosts]\n"h/x" = []')).toBe(
      "invalid_extension",
    );
    expect(
      codeOf(() =>
        parseConfig(settings('[extensions.norepo]\nversion = "v1"\n')),
      ),
    ).toBe("invalid_extension");
  });
});

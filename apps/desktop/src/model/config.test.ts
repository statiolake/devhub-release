import { anAgentProfileId } from "./ids.testKit.js";
import { aConfiguredAgentProfile } from "./configTables/agentProfiles.testKit.js";
import { aFilesystemSource } from "./configTables/workspaceSources.testKit.js";
import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  parseConfig,
  parseConfigText,
  withoutReservedProfile,
} from "./config.js";
import {
  fileOf,
  fullFileOf,
  codeOf,
  MINIMAL,
  EMPTY_FONT,
  refusalOf,
  pathOf,
  asSaid,
  settings,
  VERSION,
} from "./config.testKit.js";
import { readConfig } from "./configReading.js";
import { secretReferencesOf, secretUsesOf } from "./configSecrets.js";
import type { ConfiguredAgentProfile } from "./configTables/agentProfiles.js";
import { CONFIG_SCHEMA_VERSION } from "./configTables/index.js";
import {
  isSafeTmuxArgument,
  isValidSocketName,
} from "./configTables/runtimes.js";
import { configOntoDocument } from "./configWriting.js";
import {
  ORCHESTRATOR_LAUNCH_ID,
  reservedProfileProblem,
  presentationOf,
} from "./agentProfile.js";
import { isValidFontFamily, MAX_FONT_FAMILY_LENGTH } from "./fontFamily.js";

describe("parsing", () => {
  it("fills every section from defaults when only the version is present", () => {
    const config = parseConfig(MINIMAL);
    expect(config).toEqual(defaultConfig());
  });

  it("reads the API switch, off by default, and the weekly switch point, 100 by default", () => {
    expect(defaultConfig().claude.api_switch).toBe(false);
    expect(defaultConfig().claude.api_switch_weekly_percent).toBe(100);
    const config = parseConfig(
      settings("[claude]\napi_switch = true\napi_switch_weekly_percent = 80\n"),
    );
    expect(config.claude.api_switch).toBe(true);
    expect(config.claude.api_switch_weekly_percent).toBe(80);
    expect(fileOf(config)).toContain("api_switch_weekly_percent = 80");
    for (const bad of ["0", "101", "50.5"])
      expect(
        pathOf(() =>
          parseConfig(
            settings(`[claude]\napi_switch_weekly_percent = ${bad}\n`),
          ),
        ),
      ).toBe("claude.api_switch_weekly_percent");
    // The retired name is not read as the new one.
    expect(
      pathOf(() => parseConfig(settings("[claude]\napi_fallback = true\n"))),
    ).toBe("claude.api_fallback");
  });

  it("reads [claude] accounts (Claude profiles) and api_keys (secret references), empty by default", () => {
    expect(defaultConfig().claude.accounts).toEqual([]);
    expect(defaultConfig().claude.api_keys).toEqual([]);
    const profiles = `
[[agent_profiles]]
id = "claude-a"
display_name = "Claude A"
kind = "claude"
env = { CLAUDE_CONFIG_DIR = "/u/.claude" }

[[agent_profiles]]
id = "claude-b"
display_name = "Claude B"
kind = "claude"
env = { CLAUDE_CONFIG_DIR = "/u/.claude-b" }

[[agent_profiles]]
id = "codex"
display_name = "Codex"
kind = "codex"
`;
    const config = parseConfig(
      settings(
        `[claude]\naccounts = ["claude-a", "claude-b"]\napi_keys = ["devhub://work/anthropic-api-key", "op://Private/Anthropic/credential"]\n${profiles}`,
      ),
    );
    expect(config.claude.accounts).toEqual(["claude-a", "claude-b"]);
    expect(config.claude.api_keys).toEqual([
      "devhub://work/anthropic-api-key",
      "op://Private/Anthropic/credential",
    ]);
    const toml = fileOf(config);
    expect(toml).toContain('accounts = [ "claude-a", "claude-b" ]');
    expect(parseConfig(toml).claude).toEqual(config.claude);
    // Defaults are not written.
    expect(fileOf(defaultConfig())).not.toContain("accounts");
    for (const [bad, path] of [
      ['accounts = ["nobody"]', "claude.accounts"],
      ['accounts = ["codex"]', "claude.accounts"],
      ['accounts = ["claude-a", "claude-a"]', "claude.accounts"],
      ['accounts = "claude-a"', "claude.accounts"],
      ['api_keys = ["work"]', "claude.api_keys[0]"],
      ['api_keys = ["devhub://Work/k"]', "claude.api_keys[0]"],
      ['api_keys = ["devhub://w/a/b"]', "claude.api_keys[0]"],
      ['api_keys = ["op://Private"]', "claude.api_keys[0]"],
      ['api_keys = ["devhub://w/k", "devhub://w/k"]', "claude.api_keys"],
    ] as const)
      expect(
        pathOf(() => parseConfig(settings(`[claude]\n${bad}\n${profiles}`))),
      ).toBe(path);
  });

  it("refuses a label as an API key, saying to run migrate", () => {
    const said = refusalOf(settings('[claude]\napi_keys = ["work"]\n'));
    expect(said?.code).toBe("invalid_secret_reference");
    // The person's words name the window's command, not the CLI.
    expect(said?.hint).toContain(
      "コマンドラインの「シークレットを参照に移す」",
    );
    expect(said?.hint).not.toContain("devhub --tell");
  });

  it("refuses api_key_secret, api_key_env and a profile's secrets, each saying what to write and naming migrate", () => {
    for (const [text, key] of [
      [
        settings('[claude]\napi_key_secret = "anthropic-api-key"\n'),
        "api_key_secret",
      ],
      [settings('[claude]\napi_key_env = "DEVHUB_KEY"\n'), "api_key_env"],
      [
        settings(
          '[[agent_profiles]]\nid = "c"\ndisplay_name = "C"\nkind = "cursor"\nsecrets = { CURSOR_API_KEY = "cursor-api-key" }\n',
        ),
        "secrets",
      ],
      [
        settings('[orchestrator]\nsecrets = { GH_TOKEN = "github-token" }\n'),
        "orchestrator.secrets",
      ],
    ] as const) {
      const said = refusalOf(text);
      expect(said?.code).toBe("retired_key");
      expect(said?.path).toContain(key);
      expect(said?.hint).toMatch(/api_keys|secret_env/u);
      expect(said?.hint).toContain("devhub://local/<名前>");
    }
  });

  it("reads [[ssh.keys]], writes it back, and refuses an entry that is not one", () => {
    expect(defaultConfig().ssh).toEqual({ agent_access: [], keys: [] });
    const config = parseConfig(
      settings(
        '[[ssh.keys]]\nkey = "devhub://ssh/deploy"\nhosts = ["build.example.com"]\n\n[[ssh.keys]]\nfile = "~/.ssh/id_ed25519"\npassphrase = "op://Private/ssh-key/password"\n',
      ),
    );
    expect(config.ssh.keys).toEqual([
      { key: "devhub://ssh/deploy", hosts: ["build.example.com"] },
      {
        file: "~/.ssh/id_ed25519",
        passphrase: "op://Private/ssh-key/password",
      },
    ]);
    expect(parseConfig(fileOf(config)).ssh).toEqual(config.ssh);
    expect(fileOf(defaultConfig())).not.toContain("[[ssh.keys]]");
    for (const [entry, path, code] of [
      [
        'key = "devhub://ssh/a"\nfile = "~/.ssh/a"',
        "ssh.keys[0]",
        "invalid_ssh",
      ],
      ["hosts = []", "ssh.keys[0]", "invalid_ssh"],
      ['key = "deploy"', "ssh.keys[0].key", "invalid_secret_reference"],
      ['file = ".ssh/id"', "ssh.keys[0].file", "invalid_ssh"],
      [
        'file = "~/.ssh/id"\nhosts = ["a.example.com"]',
        "ssh.keys[0].hosts",
        "invalid_ssh",
      ],
      [
        'key = "devhub://ssh/a"\nhosts = ["alice@a.example.com"]',
        "ssh.keys[0].hosts[0]",
        "invalid_ssh",
      ],
      [
        'key = "devhub://ssh/a"\nhosts = []',
        "ssh.keys[0].hosts",
        "invalid_ssh",
      ],
    ] as const) {
      const text = settings(`[[ssh.keys]]\n${entry}\n`);
      expect(
        pathOf(() => parseConfig(text)),
        entry,
      ).toBe(path);
      expect(
        codeOf(() => parseConfig(text)),
        entry,
      ).toBe(code);
    }
    expect(
      codeOf(() =>
        parseConfig(
          settings('[[ssh.keys]]\nkey = "devhub://ssh/a"\nnope = 1\n'),
        ),
      ),
    ).toBe("unknown_key");
  });

  it("reads [ssh] agent_access beside the keys and writes it back", () => {
    expect(defaultConfig().ssh).toEqual({ agent_access: [], keys: [] });
    const config = parseConfig(
      settings(
        '[ssh]\nagent_access = ["ssh"]\n\n[[ssh.keys]]\nkey = "devhub://ssh/deploy"\n',
      ),
    );
    expect(config.ssh).toEqual({
      agent_access: ["ssh"],
      keys: [{ key: "devhub://ssh/deploy" }],
    });
    expect(parseConfig(fileOf(config)).ssh).toEqual(config.ssh);
    expect(fileOf(defaultConfig())).not.toMatch(/^\[ssh\]/mu);
    expect(
      codeOf(() =>
        parseConfig(settings('[ssh]\nagent_access = ["browser"]\n')),
      ),
    ).toBe("invalid_type");
  });

  it("refuses [ssh] agent, saying where the agent is written now", () => {
    const text = settings('[ssh]\nagent = "/run/user/1000/agent.sock"\n');
    expect(codeOf(() => parseConfig(text))).toBe("retired_key");
    expect(pathOf(() => parseConfig(text))).toBe("ssh.agent");
    try {
      parseConfig(text);
    } catch (failure: unknown) {
      expect((failure as Error).message).toContain("IdentityAgent");
      expect((failure as Error).message).toContain("~/.ssh/config");
    }
    // One place for each way in: no method or password key per host.
    expect(
      codeOf(() => parseConfig(settings('[ssh]\nmethod = "password"\n'))),
    ).toBe("unknown_key");
  });

  it("reads [secrets], writes it back, and refuses what is not a reference or a source", () => {
    expect(defaultConfig().secrets).toEqual({
      for_agents: [],
      remember_until_quit: [],
      agent_access: [],
    });
    const config = parseConfig(
      settings(
        '[secrets]\nfor_agents = ["devhub://local/github-token"]\nremember_until_quit = ["devhub://work", "op://Private"]\n',
      ),
    );
    expect(config.secrets).toEqual({
      for_agents: ["devhub://local/github-token"],
      remember_until_quit: ["devhub://work", "op://Private"],
      agent_access: [],
    });
    expect(parseConfig(fileOf(config)).secrets).toEqual(config.secrets);
    expect(fileOf(defaultConfig())).not.toContain("[secrets]");
    expect(
      pathOf(() =>
        parseConfig(settings('[secrets]\nfor_agents = ["github-token"]\n')),
      ),
    ).toBe("secrets.for_agents[0]");
    expect(
      codeOf(() =>
        parseConfig(
          settings('[secrets]\nremember_until_quit = ["devhub://work/k"]\n'),
        ),
      ),
    ).toBe("invalid_secret_reference");
    expect(codeOf(() => parseConfig(settings("[secrets]\nnope = 1\n")))).toBe(
      "unknown_key",
    );
  });

  it("reads [credentials] sources, writes it back only when changed, and refuses what is not a source", () => {
    expect(defaultConfig().credentials).toEqual({ sources: ["devhub://web"] });
    expect(fileOf(defaultConfig())).not.toContain("[credentials]");
    const config = parseConfig(
      settings(
        '[credentials]\nsources = ["devhub://web", "devhub://staging"]\n',
      ),
    );
    expect(config.credentials.sources).toEqual([
      "devhub://web",
      "devhub://staging",
    ]);
    expect(parseConfig(fileOf(config)).credentials).toEqual(config.credentials);
    expect(
      pathOf(() =>
        parseConfig(
          settings('[credentials]\nsources = ["devhub://web/admin"]\n'),
        ),
      ),
    ).toBe("credentials.sources[0]");
    expect(
      codeOf(() => parseConfig(settings("[credentials]\nnope = 1\n"))),
    ).toBe("unknown_key");
  });

  it("lists every reference the settings make, with each place that names it", () => {
    const config = parseConfig(
      [
        VERSION,
        "[claude]",
        'api_keys = ["devhub://work/anthropic-api-key"]',
        "[secrets]",
        'for_agents = ["devhub://local/github-token"]',
        "[orchestrator]",
        'secret_env = { GH_TOKEN = "devhub://local/github-token" }',
        "[[agent_profiles]]",
        'id = "c"',
        'display_name = "C"',
        'kind = "cursor"',
        'secret_env = { CURSOR_API_KEY = "op://Private/Cursor/credential" }',
        "",
      ].join("\n"),
    );
    expect(secretReferencesOf(config)).toEqual([
      {
        ref: "devhub://local/github-token",
        paths: ["orchestrator.secret_env.GH_TOKEN", "secrets.for_agents[0]"],
      },
      {
        ref: "devhub://work/anthropic-api-key",
        paths: ["claude.api_keys[0]"],
      },
      {
        ref: "op://Private/Cursor/credential",
        paths: ["agent_profiles[0].secret_env.CURSOR_API_KEY"],
      },
    ]);
  });

  it("says what each secret the settings name is for, in the file's order", () => {
    const config = parseConfig(
      [
        VERSION,
        "[claude]",
        'api_keys = ["devhub://work/a", "op://Private/Claude/key"]',
        "[[agent_profiles]]",
        'id = "c"',
        'display_name = "C"',
        'kind = "cursor"',
        'secret_env = { CURSOR_API_KEY = "devhub://work/a" }',
        "[[ssh.keys]]",
        'file = "~/.ssh/id_ed25519"',
        'passphrase = "devhub://ssh/pass"',
        "",
      ].join("\n"),
    );
    expect(secretUsesOf(config).map(({ ref, use }) => [ref, use])).toEqual([
      ["devhub://work/a", { kind: "claude-key", index: 0 }],
      ["op://Private/Claude/key", { kind: "claude-key", index: 1 }],
      [
        "devhub://ssh/pass",
        { kind: "ssh-passphrase", key: "~/.ssh/id_ed25519" },
      ],
      [
        "devhub://work/a",
        { kind: "profile", name: "C", variable: "CURSOR_API_KEY" },
      ],
    ]);
  });

  it("refuses a reference or a source of DevHub's own for passphrases, wherever one is named", () => {
    const own = "devhub://ssh-passphrases";
    for (const [text, path] of [
      [`[secrets]\nfor_agents = ["${own}/a"]`, "secrets.for_agents[0]"],
      [`[claude]\napi_keys = ["${own}/a"]`, "claude.api_keys[0]"],
      [
        `[secrets]\nremember_until_quit = ["${own}"]`,
        "secrets.remember_until_quit[0]",
      ],
      [`[credentials]\nsources = ["${own}"]`, "credentials.sources[0]"],
    ] as const)
      expect(pathOf(() => parseConfig(settings(`${text}\n`)))).toBe(path);
  });

  it("refuses neovim_terminal_overlay, a key of the removed Neovim editor", () => {
    expect(
      pathOf(() =>
        parseConfig(settings("[general]\nneovim_terminal_overlay = true\n")),
      ),
    ).toBe("general.neovim_terminal_overlay");
  });

  it("refuses the editor and the workbench keys, gone with VS Code, saying why", () => {
    for (const line of [
      'editor = "vscode"',
      'editor = "neovim"',
      "workbench_freeze = false",
      "workbench_discard_minutes = 0",
    ]) {
      const text = settings(`[general]\n${line}\n`);
      expect(refusalOf(text)).toEqual({
        code: "retired_key",
        path: `general.${line.split(" ")[0] ?? ""}`,
        hint: expect.stringMatching(
          /^general\.\w+ は使われなくなりました。.*VS Code はもう.*このキーは削除してください。$/u,
        ),
      });
    }
  });

  it("knows no awake cap, hibernation time or default view any more", () => {
    for (const key of [
      "workbench_awake_max = 2",
      "workbench_hibernate_minutes = 10",
      'default_view = "editor"',
    ]) {
      expect(codeOf(() => parseConfig(settings(`[general]\n${key}\n`)))).toBe(
        "unknown_key",
      );
    }
  });

  it("leaves a row at the font's own line box, because the multiplier lands above the text and not around it", () => {
    // Measured in Electron at 12px, dpr 2, SauceCodePro Nerd Font Mono: at 1.2
    // the cell was 36 device px with 13 of clearance above the capitals and 1
    // below the descenders. xterm spends the multiplier as half-leading around
    // the font's bounding box, and that box already holds all of its slack
    // above the ink.
    expect(parseConfig(MINIMAL).appearance.terminal_line_height).toBe(1);
    expect(defaultConfig().appearance.terminal_line_height).toBe(1);
  });

  it("reads terminal_font_thicken, off unless it is said, and keeps it", () => {
    expect(parseConfig(MINIMAL).appearance.terminal_font_thicken).toBe(false);
    expect(defaultConfig().appearance.terminal_font_thicken).toBe(false);
    const on = parseConfig(
      settings("[appearance]\nterminal_font_thicken = true\n"),
    );
    expect(on.appearance.terminal_font_thicken).toBe(true);
    expect(fileOf(on)).toContain("terminal_font_thicken = true");
    expect(parseConfig(fileOf(on))).toEqual(on);
    expect(
      codeOf(() =>
        parseConfig(settings('[appearance]\nterminal_font_thicken = "yes"\n')),
      ),
    ).toBe("invalid_type");
  });

  it("offers the four agents DevHub knows how to start", () => {
    expect(
      defaultConfig().agent_profiles.map((profile) => [
        profile.id,
        profile.kind,
        profile.command,
      ]),
    ).toEqual([
      ["codex", "codex", "codex"],
      ["claude", "claude", "claude"],
      // Its command is deliberately not the kind's name: `cursor` is the
      // editor.
      ["cursor", "cursor", "cursor-agent"],
      ["opencode", "opencode", "opencode"],
    ]);
  });

  it("reads a dated source, and defaults it to offering today before it exists", () => {
    const source = [
      VERSION,
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/workspace/daily/YYYY/MMDD"',
      "",
    ].join("\n");
    expect(parseConfig(source).workspace_sources).toEqual([
      {
        type: "date",
        id: "daily",
        path: "~/workspace/daily/YYYY/MMDD",
        create_if_missing: true,
      },
    ]);
    // And it survives being written back out.
    expect(parseConfig(fileOf(parseConfig(source)))).toEqual(
      parseConfig(source),
    );
  });

  it("refuses a dated source whose brackets do not close", () => {
    const source = [
      VERSION,
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/[YYYY"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_date_template");
  });

  it("refuses a dated source whose folder name would expand", () => {
    // The mistake that has no symptom: `summaries` contains `mm`, so the
    // picker would offer `~/Documents/su25aries/2026` and report it missing.
    const source = [
      VERSION,
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/Documents/summaries/YYYY"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("ambiguous_date_token");
    // The diagnostic has to be actionable on its own: which source, which
    // segment, which token, and what to write instead.
    expect(refusalOf(source)).toMatchObject({
      path: "workspace_sources[0].path",
      hint: "ソース「daily」のフォルダ名「summaries」には日付の mm が含まれています。文字のまま使うなら [summaries] と書いてください",
    });
  });

  it("takes a dated source that says which parts are text", () => {
    const dated = (path: string) =>
      [
        VERSION,
        "",
        "[[workspace_sources]]",
        'type = "date"',
        'id = "daily"',
        `path = "${path}"`,
        "",
      ].join("\n");
    for (const path of [
      "~/Documents/[summaries]/YYYY",
      "~/YYYY-MM-DD",
      "~/workspace/daily/YYYY/MMDD",
    ]) {
      expect(() => parseConfig(dated(path))).not.toThrow();
    }
    expect(codeOf(() => parseConfig(dated("~/logsYYYY")))).toBe(
      "ambiguous_date_token",
    );
  });

  it("ships one action per thing that can fire one", () => {
    // Defaults rather than a fixed set: the wording is the person's, and a file
    // that lists actions replaces this list entirely. What DevHub decides is
    // that these things can happen — assigning an Issue, and the Smart
    // Buttons an Agent's pane offers while work is under way.
    const actions = parseConfig(MINIMAL).agent_actions;
    expect(actions.map((action) => action.id)).toEqual([
      "issue_assignment",
      "commit_changes",
      "push_commits",
      "open_pull_request",
      "ready_draft_pull_request",
      "address_review_comments",
      "fix_ci",
      "send_ok",
    ]);
    for (const action of actions) {
      expect(action.display_name.length).toBeGreaterThan(0);
      expect(action.template.length).toBeGreaterThan(0);
    }
  });

  /**
   * The file adds to the actions DevHub ships rather than replacing them.
   *
   * This is the whole point of the shape. It used to be an array, and an array
   * is what a scope replaces whole — so every configuration that had ever saved
   * one action had thereby deleted every action added to DevHub afterwards, and
   * nobody had the commit, push or pull-request buttons.
   */
  it("adds the file's actions to the ones DevHub ships", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.issue.implement]",
      'display_name = "Work on it"',
      'template = "read {{ISSUE_URL}}"',
      "",
      "[agent_actions.issue.review]",
      'display_name = "Review it"',
      'template = "review {{ISSUE_URL}}"',
      "",
    ].join("\n");
    expect(
      parseConfig(source).agent_actions.map((action) => action.display_name),
    ).toEqual([
      "Issue に取り組む",
      "Work on it",
      "Review it",
      "変更をコミット",
      "コミットをプッシュ",
      "プルリクエストを作成",
      "ドラフト PR をレビュー可能にする",
      "レビューコメントに対応",
      "CI を直す",
      "OK",
    ]);
    expect(parseConfig(fileOf(parseConfig(source)))).toEqual(
      parseConfig(source),
    );
  });

  // The Smart Buttons say what they send, so a sheet asking a person to
  // approve the sentence on the button they just pressed is a second click,
  // not a safeguard. The Issue action's text is not on its button.
  it("sends the Smart Buttons without a review sheet", () => {
    const actions = defaultConfig().agent_actions;
    const confirms = Object.fromEntries(
      actions.map((action) => [action.id, action.confirm_before_send]),
    );
    expect(confirms).toEqual({
      issue_assignment: true,
      commit_changes: false,
      push_commits: false,
      open_pull_request: false,
      ready_draft_pull_request: false,
      address_review_comments: false,
      fix_ci: false,
      send_ok: false,
    });
  });

  // `start = "draft" | "send"` was DevHub's own key for a while, and DevHub
  // wrote it into every file it saved: an Issue action now always sends, so
  // the key is retired — it loads, is named, and the next save drops it.
  it("loads an Issue action's retired start, names it, and drops it on save", () => {
    const source = [
      `version = ${String(CONFIG_SCHEMA_VERSION)}`,
      "",
      "[agent_actions.issue.issue_assignment]",
      'display_name = "Work on the Issue"',
      'template = "このIssueを読み、実装をしてください。\\n{{ISSUE_URL}}\\n"',
      "confirm_before_send = true",
      'start = "draft"',
      "order = 0",
      "",
      "[agent_actions.issue.implement_now]",
      'display_name = "Implement it now"',
      'template = "{{ISSUE_URL}}"',
      'start = "send"',
      "",
    ].join("\n");
    expect(refusalOf(source)).toMatchObject({
      code: "retired_key",
      path: "agent_actions.issue.issue_assignment.start",
      hint: expect.stringContaining("confirm_before_send"),
    });
  });

  it("refuses a start on a Smart Button, which never had one", () => {
    const head = `version = ${String(CONFIG_SCHEMA_VERSION)}\n`;
    expect(
      codeOf(() =>
        parseConfig(
          `${head}[agent_actions.commit.commit_changes]\nstart = "draft"\n`,
        ),
      ),
    ).toBe("unknown_key");
  });

  // A file of an older version number is read as the current shape: what it
  // says is what it means, and nothing is re-read the way an older build read
  // it (`CONFIG_SCHEMA_VERSION`).
  it("reads an older version's stored true as written, and writes the current version", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.commit.commit_changes]",
      'display_name = "Commit the changes"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    const config = parseConfig(source);
    expect(
      config.agent_actions.find((one) => one.id === "commit_changes")
        ?.confirm_before_send,
    ).toBe(true);
    expect(config.version).toBe(CONFIG_SCHEMA_VERSION);
  });

  it("leaves a stored true alone once the file is in the new shape", () => {
    const source = [
      `version = ${String(CONFIG_SCHEMA_VERSION)}`,
      "",
      "[agent_actions.commit.commit_changes]",
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agent_actions.find(
        (one) => one.id === "commit_changes",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("leaves a stored true alone on a built-in somebody has reworded", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.commit.commit_changes]",
      'template = "commit it my way"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agent_actions.find(
        (one) => one.id === "commit_changes",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("leaves a stored true alone on an action somebody wrote", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "commit it in pieces"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agent_actions.find(
        (one) => one.id === "commit_in_pieces",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("keeps the Issue action's sheet, which is where the text is", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.issue.issue_assignment]",
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agent_actions.find(
        (one) => one.id === "issue_assignment",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("takes the file's word about an action DevHub ships", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.commit.commit_changes]",
      'template = "commit it"',
      "confirm_before_send = false",
      "",
    ].join("\n");
    const action = parseConfig(source).agent_actions.find(
      (one) => one.id === "commit_changes",
    );
    expect(action?.template).toBe("commit it");
    expect(action?.confirm_before_send).toBe(false);
    // The name it did not restate is still the one DevHub ships, rather than
    // an empty string that would validate as a nameless action.
    expect(action?.display_name).toBe("変更をコミット");
  });

  it("takes an action away only when the file says so", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.push.push_commits]",
      "enabled = false",
      "",
    ].join("\n");
    const actions = parseConfig(source).agent_actions;
    expect(actions.map((one) => one.id)).toContain("push_commits");
    expect(actions.find((one) => one.id === "push_commits")?.enabled).toBe(
      false,
    );
  });

  it("reads the Smart Button triggers, and whether each action is a button", () => {
    const source = [
      "version = 3",
      "",
      "[agent_actions.ci_failing.fix_ci]",
      "button = false",
      "",
      "[agent_actions.unresolved_review_comments.answer_reviewers]",
      'display_name = "Answer the reviewers"',
      'template = "{{PR_URL}} has {{UNRESOLVED}} open threads"',
      "",
    ].join("\n");
    const config = parseConfig(source);
    const byId = (id: string) =>
      config.agent_actions.find((one) => one.id === id);
    expect(byId("fix_ci")).toMatchObject({
      trigger: "ci_failing",
      button: false,
      confirm_before_send: false,
    });
    // Somebody's own action is a button unless it says otherwise, and is
    // reviewed unless it says otherwise, as every action somebody wrote is.
    expect(byId("answer_reviewers")).toMatchObject({
      trigger: "unresolved_review_comments",
      button: true,
      confirm_before_send: true,
    });
    // Every Smart Button DevHub ships is a button by default; the Issue flow
    // is not one.
    for (const action of defaultConfig().agent_actions) {
      expect(action.button).toBe(action.trigger !== "issue");
    }
    expect(parseConfig(fileOf(config))).toEqual(config);
  });

  it("refuses `button` on an Issue action, which is not a button", () => {
    const source = [
      "version = 3",
      "",
      "[agent_actions.issue.issue_assignment]",
      "button = true",
      "",
    ].join("\n");
    expect(pathOf(() => parseConfig(source))).toBe(
      "agent_actions.issue.issue_assignment.button",
    );
  });

  it("refuses a trigger DevHub has no rule for", () => {
    const source = [
      "version = 3",
      "",
      "[agent_actions.deploy.ship_it]",
      'display_name = "Ship it"',
      'template = "ship"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBeDefined();
    expect(pathOf(() => parseConfig(source))).toBe("agent_actions.deploy");
  });

  it("puts a second action under a trigger after the one DevHub ships", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "commit each change on its own"',
      "",
    ].join("\n");
    expect(
      parseConfig(source)
        .agent_actions.filter((one) => one.trigger === "commit")
        .map((one) => one.id),
    ).toEqual(["commit_changes", "commit_in_pieces"]);
  });

  it("moves an action DevHub ships to the trigger it is written under", () => {
    const config = parseConfig(
      "version = 4\n[agent_actions.commit.issue_assignment]\norder = 5\n",
    );
    expect(
      config.agent_actions
        .filter((one) => one.id === "issue_assignment")
        .map((one) => one.trigger),
    ).toEqual(["commit"]);
    expect(config.agent_actions).toHaveLength(
      defaultConfig().agent_actions.length,
    );
    expect(parseConfig(fileOf(config))).toEqual(config);
  });

  it("refuses an action DevHub ships written under two triggers", () => {
    expect(
      refusalOf(
        'version = 4\n[agent_actions.issue.issue_assignment]\ntemplate = "a"\n[agent_actions.commit.issue_assignment]\ntemplate = "b"\n',
      ),
    ).toMatchObject({
      code: "duplicate_identity",
      path: "agent_actions.commit.issue_assignment",
    });
  });

  it("orders a trigger's actions the way the file asks", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "one at a time"',
      "order = -1",
      "",
    ].join("\n");
    expect(
      parseConfig(source)
        .agent_actions.filter((one) => one.trigger === "commit")
        .map((one) => one.id),
    ).toEqual(["commit_in_pieces", "commit_changes"]);
  });

  // The old `[[agent_actions]]` array is not read any more: it is refused,
  // naming the key, rather than re-read into the table shape.
  it("refuses the old array shape of agent_actions, naming the key", () => {
    const source = [
      VERSION,
      "",
      "[[agent_actions]]",
      'id = "issue_assignment"',
      'display_name = "Work on the Issue"',
      'template = "mine, edited"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_type");
    expect(pathOf(() => parseConfig(source))).toBe("agent_actions");
  });

  it("refuses two actions with one identifier", () => {
    // The flow's answer names an action by its id; two of them would make the
    // answer ambiguous.
    const source = [
      VERSION,
      "",
      "[agent_actions.issue.same]",
      'display_name = "One"',
      'template = "a"',
      "",
      "[agent_actions.commit.same]",
      'display_name = "Two"',
      'template = "b"',
      "",
    ].join("\n");
    expect(refusalOf(source)).toMatchObject({
      code: "duplicate_identity",
      path: "agent_actions.commit.same",
      hint: "agent_actions.commit.same と agent_actions.issue.same の id が同じです。どちらかの id を変えてください。",
    });
  });

  it("leaves out the one action with something wrong in it, never the others", () => {
    const { config, problems } = readConfig(
      parseConfigText(
        [
          "version = 4",
          "[agent_actions.commit.commit_changes]",
          'template = "mine"',
          "[agent_actions.always.nameless]",
          'template = "x"',
          "[agent_actions.push.Shouted]",
          'display_name = "Shouted"',
          'template = "x"',
          "",
        ].join("\n"),
      ),
    );
    expect(
      problems
        .map(asSaid)
        .map(({ code, path }) => [code, path])
        .sort(),
    ).toEqual([
      ["invalid_id", "agent_actions.push.Shouted"],
      ["invalid_profile", "agent_actions.always.nameless.display_name"],
    ]);
    expect(
      config.agent_actions.find((one) => one.id === "commit_changes")?.template,
    ).toBe("mine");
  });

  it("says of a key an entry cannot do without that it is not there", () => {
    for (const [text, path] of [
      [
        '[[agent_profiles]]\ndisplay_name = "A"\nkind = "claude"',
        "agent_profiles[0].id",
      ],
      [
        '[[agent_profiles]]\nid = "a"\nkind = "claude"',
        "agent_profiles[0].display_name",
      ],
      [
        '[[agent_profiles]]\nid = "a"\ndisplay_name = "A"',
        "agent_profiles[0].kind",
      ],
      [
        '[[workspace_sources]]\nid = "a"\npath = "~/a"',
        "workspace_sources[0].type",
      ],
      [
        '[[workspace_sources]]\nid = "a"\ntype = "date"',
        "workspace_sources[0].path",
      ],
      [
        '[[workspace_sources]]\nid = "a"\ntype = "command"',
        "workspace_sources[0].command",
      ],
      ['[[keybindings]]\nkeys = "Y"\ncommand = ""', "keybindings[0].in"],
    ] as const)
      expect(refusalOf(`version = 4\n${text}\n`), path).toEqual({
        code: "missing_required_field",
        path,
      });
  });

  it("loads a file with a profile under the orchestrator's own id, and runs without that one profile", () => {
    // The orchestrator's sessions launch under it: the profile is set aside,
    // with what names it, and the rest of the file is in use.
    const config = parseConfig(
      [
        VERSION,
        "[appearance]",
        "terminal_font_size = 15",
        "[claude]",
        `accounts = ["${ORCHESTRATOR_LAUNCH_ID}", "claude-b"]`,
        "[orchestrator.purposes]",
        `quick_text = ["${ORCHESTRATOR_LAUNCH_ID}"]`,
        `gate_checker = ["${ORCHESTRATOR_LAUNCH_ID}", "claude-b"]`,
        "[[agent_profiles]]",
        `id = "${ORCHESTRATOR_LAUNCH_ID}"`,
        'display_name = "Mine"',
        'kind = "claude"',
        "[[agent_profiles]]",
        'id = "claude-b"',
        'display_name = "B"',
        'kind = "claude"',
        "",
      ].join("\n"),
    );
    expect(config.agent_profiles.map((one) => one.id)).toEqual([
      ORCHESTRATOR_LAUNCH_ID,
      "claude-b",
    ]);
    const running = withoutReservedProfile(config);
    expect(running.setAside?.profile.display_name).toBe("Mine");
    expect(running.setAside?.purposes).toEqual(["quick_text", "gate_checker"]);
    expect(running.setAside?.account).toBe(true);
    expect(
      reservedProfileProblem({
        displayName: "Mine",
        purposes: running.setAside!.purposes,
        account: running.setAside!.account,
      }),
    ).toContain(
      "プロファイル Mine は使われていません: 「devhub-orchestrator」は DevHub が Orchestrator 自身のセッションに付ける ID なので、エージェントプロファイルには使えません。 [orchestrator.purposes] (quick_text, gate_checker) と [claude] accounts からも除外します。 settings.toml で別の ID を付けてください。ほかの設定は有効です。",
    );
    expect(
      reservedProfileProblem({
        displayName: "Mine",
        purposes: [],
        account: false,
      }),
    ).not.toContain("からも除外します");
    expect(running.config.agent_profiles.map((one) => one.id)).toEqual([
      "claude-b",
    ]);
    expect(running.config.claude.accounts).toEqual(["claude-b"]);
    expect(running.config.orchestrator.purposes).toEqual({
      gate_checker: ["claude-b"],
    });
    expect(running.config.appearance.terminal_font_size).toBe(15);
    // Without one, the settings are the same object.
    const plain = parseConfig(MINIMAL);
    expect(withoutReservedProfile(plain)).toEqual({ config: plain });
  });

  it("refuses an action with no name to show", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.issue.nameless]",
      'display_name = "  "',
      'template = "a"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_profile");
  });

  it("refuses an unknown key rather than ignoring a typo", () => {
    expect(codeOf(() => parseConfig(settings("nonsense = true\n")))).toBe(
      "unknown_key",
    );
    expect(
      codeOf(() => parseConfig(settings("[general]\nnope = true\n"))),
    ).toBe("unknown_key");
    expect(
      codeOf(() => parseConfig(settings("[themes.Mine]\nnope = 1\n"))),
    ).toBe("unknown_key");
  });

  it("refuses a retired key by name, as an unknown one, saying why it went", () => {
    expect(
      refusalOf(settings('[appearance]\ncolor_scheme = "dark"\n')),
    ).toMatchObject({
      code: "retired_key",
      path: "appearance.color_scheme",
      hint: expect.stringMatching(
        /^appearance\.color_scheme は使われなくなりました。.+`appearance\.mode`.+このキーは削除してください。$/u,
      ),
    });
  });

  it("refuses runtimes.tmux: DevHub runs its own tmux, never a configured one", () => {
    expect(
      refusalOf(settings('[runtimes]\ntmux = "/opt/homebrew/bin/tmux"\n')),
    ).toMatchObject({ code: "retired_key", path: "runtimes.tmux" });
  });

  it("refuses a version it does not implement", () => {
    expect(
      codeOf(() =>
        parseConfig(`version = ${String(CONFIG_SCHEMA_VERSION + 1)}\n`),
      ),
    ).toBe("unsupported_version");
  });

  it("reports a syntax error as a parse diagnostic", () => {
    expect(codeOf(() => parseConfig("version = \n"))).toBe("parse");
  });

  it("rejects a runtime that is neither a path nor a bare command name", () => {
    expect(
      codeOf(() => parseConfig(settings('[terminal]\nshell = "bin/zsh"\n'))),
    ).toBe("invalid_runtime");
    expect(
      parseConfig(settings('[terminal]\nshell = "~/bin/zsh"\n')).terminal.shell,
    ).toBe("~/bin/zsh");
    // None named: a terminal runs the login shell.
    expect(
      parseConfig(settings('[terminal]\nshell = ""\n')).terminal.shell,
    ).toBe("");
    expect(defaultConfig().terminal.shell).toBe("");
  });

  it("allows only the two tmux arguments that cannot change targeting", () => {
    expect(isSafeTmuxArgument("-u")).toBe(true);
    expect(isSafeTmuxArgument("-2")).toBe(true);
    expect(isSafeTmuxArgument("-L")).toBe(false);
    expect(
      codeOf(() =>
        parseConfig(settings('[runtimes]\ntmux_args = ["-L", "other"]\n')),
      ),
    ).toBe("forbidden_tmux_argument");
  });

  it("validates the socket name character set", () => {
    expect(isValidSocketName("devhub")).toBe(true);
    expect(isValidSocketName("dev/hub")).toBe(false);
    expect(isValidSocketName("")).toBe(false);
  });

  it("rejects appearance values outside the supported range", () => {
    expect(
      codeOf(() =>
        parseConfig(settings("[appearance]\nterminal_font_size = 40\n")),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() => parseConfig(settings('[appearance]\nmode = "midnight"\n'))),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig(settings('[appearance]\ntitle_bar = "floating"\n')),
      ),
    ).toBe("invalid_appearance");
  });

  describe("appearance.title_bar", () => {
    it("is a system title bar unless the file says otherwise", () => {
      expect(defaultConfig().appearance.title_bar).toBe("shown");
      expect(parseConfig(MINIMAL).appearance.title_bar).toBe("shown");
    });

    it("is read, kept and written back", () => {
      const config = parseConfig(
        settings('[appearance]\ntitle_bar = "hidden"\n'),
      );
      expect(config.appearance.title_bar).toBe("hidden");
      expect(fileOf(config)).toContain('title_bar = "hidden"');
    });
  });

  describe("appearance.sidebar_density", () => {
    it("is refused, saying every row has one height, and costs nothing else", () => {
      const source = settings(
        '[appearance]\nsidebar_density = "comfortable"\ntitle_bar = "hidden"\n',
      );
      const said = {
        code: "retired_key",
        path: "appearance.sidebar_density",
        hint: "appearance.sidebar_density は使われなくなりました。サイドバーの行の高さはほかのリストと同じ一つだけで、密度は選べません。このキーは削除してください。",
      };
      expect(refusalOf(source)).toMatchObject(said);
      const reading = readConfig(parseConfigText(source));
      expect(reading.problems.map(asSaid)).toEqual([
        expect.objectContaining(said),
      ]);
      expect(reading.config).toEqual(
        parseConfig(settings('[appearance]\ntitle_bar = "hidden"\n')),
      );
      expect(fileOf(reading.config)).not.toContain("sidebar_density");
    });
  });

  describe("browser.mode", () => {
    it("is refused, saying what each of its words is in agent_access", () => {
      for (const mode of ["full", "secret", "off"])
        expect(
          refusalOf(settings(`[browser]\nmode = "${mode}"\n`)),
        ).toMatchObject({
          code: "retired_key",
          path: "browser.mode",
          hint: expect.stringContaining("`[browser] agent_access`"),
        });
      const reading = readConfig(
        parseConfigText(settings('[browser]\nmode = "full"\n')),
      );
      expect(reading.config).toEqual(parseConfig(MINIMAL));
    });
  });

  describe("general.workbench", () => {
    it("is refused, saying there is no VS Code any more", () => {
      expect(
        refusalOf(settings('[general]\nworkbench = "terminal"\n')),
      ).toMatchObject({
        code: "retired_key",
        path: "general.workbench",
        hint: expect.stringContaining("VS Code はもうありません"),
      });
    });
  });

  describe("terminal.tmux_control_mode", () => {
    it("is refused, on or off: control mode is the only terminal", () => {
      for (const value of ["true", "false"])
        expect(
          refusalOf(settings(`[terminal]\ntmux_control_mode = ${value}\n`)),
        ).toMatchObject({
          code: "retired_key",
          path: "terminal.tmux_control_mode",
          hint: expect.stringContaining(
            "いつも tmux のコントロールクライアント",
          ),
        });
    });
  });

  describe("terminal.history_lines", () => {
    it("is 10,000 unless the file says otherwise, and takes whole lines up to 50,000", () => {
      expect(parseConfig(MINIMAL).terminal.history_lines).toBe(10_000);
      const of = (value: string) =>
        parseConfig(settings(`[terminal]\nhistory_lines = ${value}\n`)).terminal
          .history_lines;
      expect(of("0")).toBe(0);
      expect(of("50_000")).toBe(50_000);
      for (const refused of ["50_001", "-1", "1.5", '"all"'])
        expect(() => of(refused), refused).toThrow();
    });
  });

  describe("terminal.remote_clipboard_read", () => {
    it("is on unless the file says otherwise, and is written back", () => {
      expect(defaultConfig().terminal.remote_clipboard_read).toBe(true);
      expect(parseConfig(MINIMAL).terminal.remote_clipboard_read).toBe(true);
      const off = parseConfig(
        settings("[terminal]\nremote_clipboard_read = false\n"),
      );
      expect(off.terminal.remote_clipboard_read).toBe(false);
      expect(fileOf(off)).toContain("remote_clipboard_read = false");
      expect(
        codeOf(() =>
          parseConfig(settings('[terminal]\nremote_clipboard_read = "no"\n')),
        ),
      ).toBe("invalid_type");
    });
  });

  describe("terminal.agent_access", () => {
    it("is reading and typing unless the file says otherwise, and is written back", () => {
      expect(defaultConfig().terminal.agent_access).toEqual(["read", "type"]);
      expect(parseConfig(MINIMAL).terminal.agent_access).toEqual([
        "read",
        "type",
      ]);
      const full = parseConfig(
        settings('[terminal]\nagent_access = ["run", "type", "read", "run"]\n'),
      );
      expect(full.terminal.agent_access).toEqual(["read", "type", "run"]);
      expect(fileOf(full)).toContain(
        'agent_access = [ "read", "type", "run" ]',
      );
      expect(parseConfig(fileOf(full)).terminal).toEqual(full.terminal);
      expect(
        parseConfig(settings("[terminal]\nagent_access = []\n")).terminal
          .agent_access,
      ).toEqual([]);
    });

    it("refuses the level it was before, and a grant that is not a terminal's, by the key's name", () => {
      for (const value of [
        '"text"',
        '"off"',
        '"full"',
        '["private"]',
        '["all"]',
      ])
        expect(
          pathOf(() =>
            parseConfig(settings(`[terminal]\nagent_access = ${value}\n`)),
          ),
          value,
        ).toBe("terminal.agent_access");
      expect(
        codeOf(() =>
          parseConfig(settings('[terminal]\nagent_access = "text"\n')),
        ),
      ).toBe("invalid_type");
    });
  });

  describe("terminal.mac_option_is_meta", () => {
    it("is off unless the file says otherwise", () => {
      expect(defaultConfig().terminal.mac_option_is_meta).toBe(false);
      expect(parseConfig(MINIMAL).terminal.mac_option_is_meta).toBe(false);
    });

    it("reads, keeps and writes back true, false and left", () => {
      for (const [written, read] of [
        ["true", true],
        ["false", false],
        ['"left"', "left"],
      ] as const) {
        const source = settings(
          `[terminal]\nmac_option_is_meta = ${written}\n`,
        );
        const config = parseConfig(source);
        expect(config.terminal.mac_option_is_meta).toBe(read);
        expect(configOntoDocument(source, config)).toContain(
          `mac_option_is_meta = ${written}`,
        );
        expect(parseConfig(fileOf(config)).terminal.mac_option_is_meta).toBe(
          read,
        );
      }
    });

    it("refuses anything else, naming the key", () => {
      const text = settings('[terminal]\nmac_option_is_meta = "right"\n');
      expect(codeOf(() => parseConfig(text))).toBe(
        "invalid_mac_option_is_meta",
      );
      expect(pathOf(() => parseConfig(text))).toBe(
        "terminal.mac_option_is_meta",
      );
      expect(
        codeOf(() =>
          parseConfig(settings("[terminal]\nmac_option_is_meta = 1\n")),
        ),
      ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig(settings("[terminal]\noption = true\n"))),
      ).toBe("unknown_key");
    });
  });

  describe("[voice]", () => {
    it("is off, with small, unless the file says otherwise", () => {
      expect(defaultConfig().voice).toEqual({ enabled: false, model: "small" });
      expect(parseConfig(MINIMAL).voice).toEqual({
        enabled: false,
        model: "small",
      });
    });

    it("reads, keeps and writes back whether it is on and the model", () => {
      const config = parseConfig(
        settings('[voice]\nenabled = true\nmodel = "large-v3-turbo"\n'),
      );
      expect(config.voice).toEqual({ enabled: true, model: "large-v3-turbo" });
      const written = fileOf(config);
      expect(written).toContain("enabled = true");
      expect(written).toContain('model = "large-v3-turbo"');
      expect(parseConfig(written).voice).toEqual(config.voice);
    });

    it("[web] is off and names no address by default, and round-trips", () => {
      expect(parseConfig(MINIMAL).web).toEqual({
        enabled: false,
        port: 8787,
      });
      expect(parseConfig(fileOf(parseConfig(MINIMAL))).web).not.toHaveProperty(
        "host",
      );
      const config = parseConfig(
        settings('[web]\nenabled = true\nhost = "100.64.0.1"\nport = 9000\n'),
      );
      expect(config.web).toEqual({
        enabled: true,
        host: "100.64.0.1",
        port: 9000,
      });
      expect(parseConfig(fileOf(config)).web).toEqual(config.web);
    });

    it("[web] host is a loopback or a Tailscale address, and nothing wider", () => {
      const host = (value: string) =>
        settings(`[web]\nenabled = true\nhost = ${value}\nport = 9000\n`);
      for (const value of [
        "127.0.0.1",
        "::1",
        "100.64.0.1",
        "fd7a:115c:a1e0::5",
      ])
        expect(parseConfig(host(`"${value}"`)).web.host).toBe(value);
      for (const value of [
        '"0.0.0.0"',
        '"::"',
        '"192.168.1.20"',
        '"203.0.113.7"',
        '"box.example.com"',
        '""',
        "8787",
      ]) {
        expect(
          codeOf(() => parseConfig(host(value))),
          value,
        ).toBe("invalid_web_host");
        expect(
          pathOf(() => parseConfig(host(value))),
          value,
        ).toBe("web.host");
        // Read entry by entry: the page stays on, on the loopback alone, and
        // the problem says so with what to do.
        const { config, problems } = readConfig(parseConfigText(host(value)));
        expect(config.web, value).toEqual({
          enabled: true,
          host: "127.0.0.1",
          port: 9000,
        });
        expect(problems, value).toHaveLength(1);
        for (const said of [
          "100.64.0.0/10",
          "fd7a:115c:a1e0::/48",
          "host の行を消して",
          "ループバック）だけで待ち受けます",
        ])
          expect(problems[0]?.hint, value).toContain(said);
      }
    });

    it("[web] refuses a port out of range and an unknown key", () => {
      const text = settings("[web]\nport = 70000\n");
      expect(pathOf(() => parseConfig(text))).toBe("web.port");
      expect(codeOf(() => parseConfig(settings('[web]\ntoken = "x"\n')))).toBe(
        "unknown_key",
      );
    });

    it("refuses a model DevHub does not know, and an unknown key", () => {
      const text = settings('[voice]\nmodel = "tiny"\n');
      expect(codeOf(() => parseConfig(text))).toBe("invalid_voice_model");
      expect(pathOf(() => parseConfig(text))).toBe("voice.model");
      expect(
        codeOf(() => parseConfig(settings("[voice]\nenabled = 1\n"))),
      ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig(settings("[voice]\nauto = true\n"))),
      ).toBe("unknown_key");
    });
  });

  it("scrolls an Agent pane three lines a notch until told otherwise", () => {
    // One at a time is what xterm.js gives on its own, and it is far heavier
    // than every other terminal on the machine.
    expect(defaultConfig().appearance.terminal_scroll_sensitivity).toBe(3);
    const parsed = parseConfig(
      settings("[appearance]\nterminal_scroll_sensitivity = 5.5\n"),
    );
    expect(parsed.appearance.terminal_scroll_sensitivity).toBe(5.5);
    expect(configOntoDocument(MINIMAL, parsed)).toContain(
      "terminal_scroll_sensitivity = 5.5",
    );
    for (const value of ["0", "-2", "1000"]) {
      expect(
        codeOf(() =>
          parseConfig(
            settings(`[appearance]\nterminal_scroll_sensitivity = ${value}\n`),
          ),
        ),
      ).toBe("invalid_appearance");
    }
  });

  it("carries the three appearances, and defaults to following the OS", () => {
    expect(defaultConfig().appearance.mode).toBe("auto");
    const says = (mode: string) => settings(`[appearance]\nmode = "${mode}"\n`);
    for (const [mode, before] of [
      ["auto", "dark"],
      ["light", "auto"],
      ["dark", "light"],
    ] as const) {
      const parsed = parseConfig(says(mode));
      expect(parsed.appearance.mode).toBe(mode);
      // A save has to state it, or choosing Light would last until the next
      // one; the default too, where the file says another.
      expect(configOntoDocument(says(before), parsed)).toContain(
        `mode = "${mode}"`,
      );
      // A file that leaves it out says what is not the default, and no more.
      const left = configOntoDocument(MINIMAL, parsed);
      if (mode === "auto") expect(left).not.toContain("mode");
      else expect(left).toContain(`mode = "${mode}"`);
    }
  });

  it("keeps the retired colour scheme retired, now that a mode exists", () => {
    // The two are not the same setting: `color_scheme` asked what colour DevHub
    // should paint itself, which the workbench theme answers, and `mode` asks
    // which appearance the process runs in. An old file must not have its dead
    // key quietly revived as the new one.
    const text = settings('[appearance]\ncolor_scheme = "dark"\n');
    // The refusal points at the setting that replaced it, so the person is
    // not left to guess which of the two DevHub meant.
    expect(refusalOf(text)?.hint).toContain("appearance.mode");
  });

  it("takes any font family CSS would take", () => {
    // The four spellings a person actually types: a bare name, a name with a
    // space, a fallback list, and a quoted name. None of them is DevHub's
    // business to second-guess — CSS resolves the name, and falls back when it
    // cannot.
    for (const family of [
      "Menlo",
      "SF Mono",
      "JetBrains Mono, Menlo, monospace",
      '"Fira Code"',
      "ui-monospace",
    ]) {
      expect(isValidFontFamily(family)).toBe(true);
      const document = settings(
        `[appearance]\nterminal_font_family = ${JSON.stringify(family)}\n`,
      );
      expect(parseConfig(document).appearance.terminal_font_family).toBe(
        family,
      );
    }
  });

  it("names the font family itself when it is the value that is wrong", () => {
    // Not "appearance": the diagnostic is what the Settings window turns into
    // a sentence, so it has to carry which key was refused.
    expect(codeOf(() => parseConfig(EMPTY_FONT))).toBe("invalid_font_family");
    expect(pathOf(() => parseConfig(EMPTY_FONT))).toBe(
      "appearance.terminal_font_family",
    );
    expect(isValidFontFamily("")).toBe(false);
    expect(isValidFontFamily("   ")).toBe(false);
    expect(isValidFontFamily("Men\u0000lo")).toBe(false);
    expect(isValidFontFamily("M".repeat(MAX_FONT_FAMILY_LENGTH + 1))).toBe(
      false,
    );
    expect(isValidFontFamily("M".repeat(MAX_FONT_FAMILY_LENGTH))).toBe(true);
  });

  it("rejects a duplicate identity in either array", () => {
    const sources = [
      VERSION,
      "[[workspace_sources]]",
      'type = "command"',
      'id = "one"',
      'command = ["a"]',
      "[[workspace_sources]]",
      'type = "command"',
      'id = "one"',
      'command = ["b"]',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(sources))).toBe("duplicate_identity");
  });

  it("rejects a filesystem source that mixes directory and git kinds", () => {
    const source = [
      VERSION,
      "[[workspace_sources]]",
      'type = "filesystem"',
      'id = "mixed"',
      'path = "~/dev"',
      'kinds = ["directory", "git_repository"]',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_workspace_kind");
  });

  it("rejects an environment key that is not an environment name", () => {
    const profile = [
      VERSION,
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      "[agent_profiles.env]",
      '"not a name" = "x"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(profile))).toBe("invalid_environment_key");
  });

  describe("a profile's secrets", () => {
    const profile = (...lines: string[]) =>
      [
        VERSION,
        "[[agent_profiles]]",
        'id = "cursor"',
        'display_name = "Cursor"',
        'kind = "cursor"',
        ...lines,
        "",
      ].join("\n");

    it("are each variable's secret reference, and come back as written", () => {
      const config = parseConfig(
        profile(
          'secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }',
          'env = { CURSOR_MODE = "x" }',
        ),
      );
      const [cursor] = config.agent_profiles;
      expect(cursor?.secret_env).toEqual({
        CURSOR_API_KEY: "devhub://local/cursor-api-key",
      });
      expect(parseConfig(fileOf(config))).toEqual(config);
      // None: not written, so a profile without stays as it was.
      const none = parseConfig(profile());
      expect(none.agent_profiles[0]).not.toHaveProperty("secret_env");
      expect(fileOf(none)).not.toContain("secret_env");
    });

    it("take a 1Password reference as written", () => {
      const config = parseConfig(
        profile(
          'secret_env = { CURSOR_API_KEY = "op://Private/Cursor Key/section/credential" }',
        ),
      );
      expect(config.agent_profiles[0]?.secret_env).toEqual({
        CURSOR_API_KEY: "op://Private/Cursor Key/section/credential",
      });
    });

    it("refuse what is not a reference, and a variable that is in env too", () => {
      for (const bad of [
        "cursor-api-key",
        "Not A Name",
        "devhub://local",
        "op://v/i",
      ])
        expect(
          codeOf(() =>
            parseConfig(profile(`secret_env = { CURSOR_API_KEY = "${bad}" }`)),
          ),
        ).toBe("invalid_secret_reference");
      expect(
        codeOf(() =>
          parseConfig(
            profile(
              'secret_env = { CURSOR_CREDENTIAL = "devhub://local/cursor-api-key" }',
              'env = { CURSOR_CREDENTIAL = "x" }',
            ),
          ),
        ),
      ).toBe("invalid_profile_secret");
      expect(
        codeOf(() =>
          parseConfig(
            profile('secret_env = { "not a name" = "devhub://local/k" }'),
          ),
        ),
      ).toBe("invalid_environment_key");
      expect(
        codeOf(() =>
          parseConfig(profile("secret_env = { CURSOR_API_KEY = 1 }")),
        ),
      ).toBe("invalid_type");
    });

    it("take a devhub:// text in env as the text it is", () => {
      const config = parseConfig(
        profile(
          'env = { CURSOR_MODE = "devhub://local/not-a-reference-here" }',
        ),
      );
      expect(config.agent_profiles[0]?.env).toEqual({
        CURSOR_MODE: "devhub://local/not-a-reference-here",
      });
    });

    it.each([
      "CURSOR_API_KEY",
      "GH_TOKEN",
      "token",
      "MY_SECRET",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_ACCESS_KEY",
      "DB_PASSWORD",
      "PRIVATE_KEY",
      "OPENAI_KEY",
      "OPENAI_APIKEY",
      "PRIMARY_KEY",
      "ROUTING_KEY",
      "AWS_BEARER_TOKEN_BEDROCK",
      "GITHUB_PAT",
      "AZURE_CREDENTIALS",
      "DB_CREDENTIAL",
    ])(
      "load a profile with a key under %s in plain env, and refuse to write one",
      (name) => {
        const config = parseConfig(profile(`env = { ${name} = "sk-x" }`));
        // Loaded: the rest of the file works; the profile is refused at its
        // start (`plaintextSecretsProblem`).
        expect(config.agent_profiles[0]?.env).toEqual({ [name]: "sk-x" });
        expect(codeOf(() => fileOf(config))).toBe("plaintext_secret");
      },
    );

    it.each(["--api-key", "--token"])(
      "load a profile that gives a key as %s, and refuse to write one",
      (flag) => {
        const config = parseConfig(profile(`args = ["${flag}=sk-x"]`));
        expect(config.agent_profiles[0]?.args).toEqual([`${flag}=sk-x`]);
        expect(codeOf(() => fileOf(config))).toBe("plaintext_secret");
        const apart = parseConfig(profile(`args = ["${flag}", "sk-x"]`));
        expect(codeOf(() => fileOf(apart))).toBe("plaintext_secret");
      },
    );

    it("write an empty value under a key's name: it takes away an inherited one", () => {
      const config = parseConfig(profile('env = { OPENAI_API_KEY = "" }'));
      expect(parseConfig(fileOf(config)).agent_profiles[0]?.env).toEqual({
        OPENAI_API_KEY: "",
      });
    });

    it.each([
      "TOKENIZERS_PARALLELISM",
      "SECRETS_DIR",
      "API_KEY_FILE",
      "PAD_TOKEN",
      "EOS_TOKEN",
      "MAX_TOKEN",
      "NEXT_TOKEN",
      "PAGE_TOKEN",
      "SORT_KEY",
      "PUBLIC_KEY",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "CACHE_KEY",
      "PARTITION_KEY",
      "IDEMPOTENCY_KEY",
      "NO_SECRET",
      "MAX_TOKENS",
      "KEYBOARD",
    ])("write %s in env: it is not named like a key", (name) => {
      const config = parseConfig(profile(`env = { ${name} = "x" }`));
      expect(parseConfig(fileOf(config)).agent_profiles[0]?.env).toEqual({
        [name]: "x",
      });
    });
  });
});

describe("round trip", () => {
  it("re-parses to the same config, with every key said and with none", () => {
    const config = defaultConfig();
    expect(parseConfig(fullFileOf(config))).toEqual(config);
    expect(fileOf(config)).toBe(`version = ${String(CONFIG_SCHEMA_VERSION)}\n`);
  });

  it("empties a collection and fills it again, re-parsing each time", () => {
    // Sources of its own rather than the defaults': the subject is the round
    // trip through an emptied collection, and the default list is empty on
    // purpose, so borrowing it would leave nothing to empty.
    const full = fullFileOf({
      ...defaultConfig(),
      workspace_sources: [
        aFilesystemSource({
          id: "dev",
          path: "~/dev",
          min_depth: 1,
          max_depth: 2,
          kinds: ["git_repository"],
        }),
        {
          type: "date",
          id: "daily",
          path: "~/daily/YYYY/MMDD",
          create_if_missing: true,
        },
      ],
    });
    const config = parseConfig(full);
    expect(config.workspace_sources.length).toBeGreaterThan(0);

    const emptied = configOntoDocument(full, {
      ...config,
      workspace_sources: [],
    });
    expect(emptied).not.toContain("[[workspace_sources]]");
    expect(parseConfig(emptied).workspace_sources).toEqual([]);
    // Emptying one collection leaves the other alone.
    expect(parseConfig(emptied).agent_profiles).toEqual(config.agent_profiles);

    const refilled = configOntoDocument(emptied, {
      ...parseConfig(emptied),
      workspace_sources: config.workspace_sources,
    });
    expect(parseConfig(refilled)).toEqual(config);
  });

  /**
   * The one place `kind` and `command` are not interchangeable.
   *
   * Codex and Claude are run by a program with the kind's own name, so the
   * defaulting rule reads as "the command is the kind" and nothing notices.
   * Cursor breaks that: `cursor-agent` is the Agent, and `cursor` is the
   * editor's launcher, which exists and starts successfully. Getting this
   * wrong would not raise "command not found" — it would open an editor in a
   * pane DevHub was watching for an Agent's screen.
   */
  it("defaults a cursor profile to cursor-agent, not cursor", () => {
    const source = [
      VERSION,
      "",
      "[[agent_profiles]]",
      'id = "cursor"',
      'display_name = "Cursor"',
      'kind = "cursor"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const parsed = parseConfig(source);
    expect(parsed.agent_profiles[0]?.kind).toBe("cursor");
    expect(parsed.agent_profiles[0]?.command).toBe("cursor-agent");
  });

  /** A command written down wins over the kind's default, as for any kind. */
  it("lets a cursor profile name its own command", () => {
    const source = [
      VERSION,
      "",
      "[[agent_profiles]]",
      'id = "cursor"',
      'display_name = "Cursor"',
      'kind = "cursor"',
      'command = "/opt/example/cursor-agent"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    expect(parseConfig(source).agent_profiles[0]?.command).toBe(
      "/opt/example/cursor-agent",
    );
  });

  /**
   * The user's existing config says `kind = "custom"` for Cursor. Adding the
   * `cursor` kind must not make that file stop parsing: `custom` stays a real
   * member, and a profile that names a command keeps working untouched.
   */
  it("still accepts a cursor profile left on the custom kind", () => {
    const source = [
      VERSION,
      "",
      "[[agent_profiles]]",
      'id = "cursor"',
      'display_name = "Cursor"',
      'kind = "custom"',
      'command = "cursor-agent"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const parsed = parseConfig(source);
    expect(parsed.agent_profiles[0]?.kind).toBe("custom");
    expect(parsed.agent_profiles[0]?.command).toBe("cursor-agent");
  });

  // Nothing chooses a terminal or a GUI.
  describe("a profile's presentation", () => {
    const profile = (kind: string) =>
      [
        `version = ${String(CONFIG_SCHEMA_VERSION)}`,
        "",
        "[[agent_profiles]]",
        'id = "agent"',
        'display_name = "Agent"',
        `kind = "${kind}"`,
        ...(kind === "custom" || kind === "acp"
          ? ['command = "my-agent"']
          : []),
        "",
      ].join("\n");
    const effective = (source: string) =>
      presentationOf(parseConfig(source).agent_profiles[0]!.kind);

    it.each(["claude", "codex", "cursor", "opencode", "acp"])(
      "is a GUI for a %s profile, with nothing in the file",
      (kind) => {
        expect(effective(profile(kind))).toBe("gui");
      },
    );

    it("is a terminal for a custom profile, whose command DevHub cannot read", () => {
      expect(effective(profile("custom"))).toBe("tui");
    });

    it("reads the Antigravity declaration docs/agent-gui.md gives, as written", () => {
      // The lines added to a settings file, which names its version.
      const source = [
        `version = ${String(CONFIG_SCHEMA_VERSION)}`,
        "",
        "[[agent_profiles]]",
        'id = "antigravity"',
        'display_name = "Antigravity"',
        'kind = "acp"',
        'command = "agy"',
        'args = ["acp"]',
        "",
      ].join("\n");
      const config = parseConfig(source);
      expect(config.agent_profiles).toHaveLength(1);
      expect(config.agent_profiles[0]).toMatchObject({
        id: "antigravity",
        kind: "acp",
        command: "agy",
        args: ["acp"],
      });
      expect(presentationOf(config.agent_profiles[0]!.kind)).toBe("gui");
    });

    it("refuses an ACP agent's profile with no command: there is no default one", () => {
      const source = profile("acp").replace('command = "my-agent"\n', "");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agent_profiles[0].command",
      );
    });

    it("refuses a profile's presentation as a retired key, saying to delete it", () => {
      const source = profile("claude").replace(
        'kind = "claude"',
        'kind = "claude"\npresentation = "gui"',
      );
      expect(codeOf(() => parseConfig(source))).toBe("retired_key");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agent_profiles[0].presentation",
      );
      expect(refusalOf(source)?.hint).toBe(
        "agent_profiles[0].presentation は使われなくなりました。エージェントは、種類が GUI を持つかぎり GUI で起動します（`custom` だけがターミナルです）。プロファイルごとに表示を選ぶ設定はありません。このキーは削除してください。",
      );
    });

    it("refuses [agents] default_presentation as a retired key, saying to delete it", () => {
      const source = `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\ndefault_presentation = "gui"\n`;
      expect(codeOf(() => parseConfig(source))).toBe("retired_key");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agents.default_presentation",
      );
      expect(refusalOf(source)?.hint).toBe(
        "agents.default_presentation は使われなくなりました。エージェントは、種類が GUI を持つかぎり GUI で起動します（`custom` だけがターミナルです）。既定の表示を選ぶ設定はありません。このキーは削除してください。",
      );
    });

    it("writes no presentation back", () => {
      const source = profile("codex");
      const saved = configOntoDocument(source, parseConfig(source));
      expect(saved).not.toMatch(/presentation/u);
    });
  });

  it("switches a profile to a custom runtime and still re-parses", () => {
    // A profile block written with its `env` as a sub-table heading, which is
    // how the shipped defaults are saved.
    const source = [
      VERSION,
      "",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
      "[[agent_profiles]]",
      'id = "claude"',
      'display_name = "Claude"',
      'kind = "claude"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const saved = configOntoDocument(source, {
      ...config,
      agent_profiles: config.agent_profiles.map((profile) =>
        profile.id === "claude"
          ? { ...profile, kind: "custom" as const, command: "my-agent" }
          : profile,
      ),
    });
    const reparsed = parseConfig(saved);
    expect(reparsed.agent_profiles.map((profile) => profile.kind)).toEqual([
      "codex",
      "custom",
    ]);
    expect(reparsed.agent_profiles[1].command).toBe("my-agent");
  });

  /**
   * A hand-written file spells a profile without `[agent_profiles.env]` — it
   * has no variables, so why write the heading? One that gets variables has
   * its table inside the block it belongs to, spelled the way TOML spells
   * "this element's": `[agent_profiles.env]` directly under its own
   * `[[agent_profiles]]`. `[agent_profiles.0.env]` would be a key named `0`,
   * and the next read would refuse the whole file.
   */
  it("saves every field of hand-written profiles that have no env table", () => {
    const source = [
      VERSION,
      "",
      "# mine",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      "",
      "[[agent_profiles]]",
      'id = "claude"',
      'display_name = "Claude"',
      'kind = "claude"',
      "",
      "[scratch]",
      'daily = "~/work/YYYYMMDD"',
      "",
    ].join("\n");
    const config = parseConfig(source);
    const edited: ConfiguredAgentProfile[] = [
      {
        id: anAgentProfileId("codex"),
        display_name: "Codex, edited",
        kind: "claude" as const,
        command: "/opt/example/claude",
        args: ["--verbose", "--model", "example"],
        env: { EXAMPLE_VALUE: "dummy", OTHER: "2" },
      },
      aConfiguredAgentProfile({
        id: anAgentProfileId("claude"),
        display_name: "Claude",
        kind: "custom" as const,
        command: "my-agent",
        env: { ONLY_THE_SECOND: "yes" },
      }),
    ];
    const saved = configOntoDocument(source, {
      ...config,
      agent_profiles: edited,
    });
    expect(saved).not.toMatch(/agent_profiles\.\d/u);
    const reparsed = parseConfig(saved);
    expect(reparsed.agent_profiles).toEqual(edited);
    expect(reparsed.scratch.daily).toBe("~/work/YYYYMMDD");
    expect(saved).toContain("# mine");
    // Saving what was just read changes nothing.
    expect(configOntoDocument(saved, reparsed)).toBe(saved);
  });

  it("touches only the entry that changed, in lists with and without an id", () => {
    const entries = [
      "# where I work",
      "[[workspace_sources]]",
      'type = "filesystem" # the big one',
      'id = "src"',
      'path = "~/src"',
      "",
      "# the first profile",
      "[[agent_profiles]]",
      'display_name = "Claude" # name first',
      'id = "claude"',
      'kind = "claude"',
      "",
      "# my own key",
      "[[keybindings]]",
      'command = "next_agent" # comment on the line',
      'keys = "<D-q><D-2>"',
      'in = "global"',
      "",
      "# only there",
      "[[ssh.keys]]",
      'hosts = ["build.example.com"] # the build machine',
      'key = "devhub://ssh/deploy"',
      "",
      "[[ssh.keys]]",
      'file = "~/.ssh/id_work"',
      "",
    ].join("\n");
    const source = settings(`\n[general]\nnotice_seconds = 8\n\n${entries}`);
    const config = parseConfig(source);
    const other = configOntoDocument(source, {
      ...config,
      general: { ...config.general, notice_seconds: 9 },
    });
    expect(other).toContain("notice_seconds = 9");
    expect(other).toContain(entries);

    const one = configOntoDocument(source, {
      ...config,
      ssh: {
        ...config.ssh,
        keys: [config.ssh.keys[0], { file: "~/.ssh/id_other" }],
      },
    });
    expect(one).toContain(entries.replace("id_work", "id_other"));
  });

  it("saves a document it did not change back byte for byte", () => {
    const full = fullFileOf(defaultConfig());
    expect(configOntoDocument(full, parseConfig(full))).toBe(full);
  });

  it("writes the key that changed, keeps one set back to its default, and leaves out what the person left out", () => {
    const source = [
      `version = ${String(CONFIG_SCHEMA_VERSION)}`,
      "",
      "[general]",
      "notice_seconds = 9 # long",
      "",
      "[[agent_profiles]]",
      'id = "claude"',
      'display_name = "Claude"',
      'kind = "claude"',
      "",
    ].join("\n");
    const config = parseConfig(source);
    const { notice_seconds } = defaultConfig().general;
    expect(
      configOntoDocument(source, {
        ...config,
        general: { ...config.general, notice_seconds },
      }),
    ).toBe(source.replace("= 9", `= ${String(notice_seconds)}`));
    expect(
      configOntoDocument(source, {
        ...config,
        agent_profiles: [{ ...config.agent_profiles[0], hidden: true }],
      }),
    ).toBe(`${source.trimEnd()}\nhidden = true\n`);
    expect(
      configOntoDocument(source, {
        ...config,
        voice: { ...config.voice, enabled: true },
      }),
    ).toBe(`${source}\n[voice]\nenabled = true\n`);
  });

  it("changes a key where it stands, whether it is written with dots, between braces or under a heading", () => {
    const source = [
      `version = ${String(CONFIG_SCHEMA_VERSION)}`,
      'agents.claude.model = "opus" # mine',
      'agents.codex.model = "o3" # theirs',
      "",
      "[orchestrator]",
      "auto_off = { enabled = true, from = '21:00' } # at night",
      "",
      "[[keybindings]]",
      'in = ["normal"] # there only',
      'keys = "gx"',
      'command = "next_agent"',
      "",
    ].join("\n");
    const config = parseConfig(source);
    const [binding] = config.keybindings;
    expect(
      configOntoDocument(source, {
        ...config,
        agents: {
          ...config.agents,
          claude: { ...config.agents.claude, model: "sonnet", effort: "high" },
        },
        orchestrator: {
          ...config.orchestrator,
          auto_off: { ...config.orchestrator.auto_off, enabled: false },
        },
        keybindings: [{ ...binding, in: ["visual"] }],
      }),
    ).toBe(
      source
        .replace(
          '"opus" # mine\n',
          '"sonnet" # mine\nagents.claude.effort = "high"\n',
        )
        .replace("enabled = true", "enabled = false")
        .replace('"normal"', '"visual"'),
    );
  });

  it("writes a file of an older version forward at its first save", () => {
    const source = settings("\n[general]\nnotice_seconds = 9\n");
    const config = parseConfig(source);
    expect(configOntoDocument(source, config)).toBe(
      source.replace("= 1", `= ${String(CONFIG_SCHEMA_VERSION)}`),
    );
  });

  it("empties every collection at once and still re-parses", () => {
    const full = fullFileOf(defaultConfig());
    const emptied = configOntoDocument(full, {
      ...parseConfig(full),
      workspace_sources: [],
      agent_profiles: [],
    });
    const reparsed = parseConfig(emptied);
    expect(reparsed.workspace_sources).toEqual([]);
    expect(reparsed.agent_profiles).toEqual([]);
  });

  /**
   * The save is a projection of the model, not an accretion onto the file.
   *
   * An action lives under a heading named after its id, and a heading is not a
   * key-value pair — so a heading nobody claims used to be left exactly where
   * it was while the model's version was written beside it. Renaming an id
   * produced two actions out of one, and the extra one came back on the next
   * read as an entry nobody had ever written.
   */
  it("removes the table of an action that is no longer in the model", () => {
    const source = [
      VERSION,
      "",
      "# why this one exists",
      "[agent_actions.issue.mine]",
      'display_name = "Mine"',
      'template = "do it"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 1",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      agent_actions: config.agent_actions.map((action) =>
        action.id === "mine" ? { ...action, id: "renamed" } : action,
      ),
    });
    expect(
      parseConfig(written).agent_actions.map((action) => action.id),
    ).toEqual(
      config.agent_actions.map((action) =>
        action.id === "mine" ? "renamed" : action.id,
      ),
    );
    expect(written).not.toContain("[agent_actions.issue.mine]");
    // The comment was about that table and goes with it, the way a removed
    // key's trailing comment does.
    expect(written).not.toContain("# why this one exists");
  });

  it("keeps the rest of the file when a stale action's table goes", () => {
    const source = [
      "# my configuration",
      VERSION,
      "",
      "[appearance]",
      "# I like it large",
      "terminal_font_size = 19",
      "",
      "[agent_actions.issue.gone]",
      'display_name = "Gone"',
      'template = "x"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 9",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      agent_actions: config.agent_actions.filter(
        (action) => action.id !== "gone",
      ),
    });
    expect(written).toContain("# my configuration");
    expect(written).toContain("# I like it large");
    expect(written).toContain("terminal_font_size = 19");
    expect(written).not.toContain("[agent_actions.issue.gone]");
    expect(parseConfig(written).appearance.terminal_font_size).toBe(19);
  });

  /**
   * Ids DevHub generates are UUIDs now, but an id is opaque either way: a file
   * that spells one as a slug somebody typed is a file that keeps spelling it
   * that way, because nothing reads meaning out of it any more.
   */
  it("round trips a file whose action ids are hand-written slugs", () => {
    const source = [
      VERSION,
      "",
      "[agent_actions.issue.implement]",
      'display_name = "Work on it"',
      'template = "implement {{ISSUE_URL}}"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 0",
      "",
      "[agent_actions.issue.review]",
      'display_name = "Review it"',
      'template = "review {{ISSUE_URL}}"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 1",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const written = configOntoDocument(source, config);
    expect(parseConfig(written).agent_actions).toEqual(config.agent_actions);
    expect(written).toContain("[agent_actions.issue.implement]");
    expect(written).toContain("[agent_actions.issue.review]");
  });
});

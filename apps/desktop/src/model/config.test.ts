import { lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  ConfigError,
  type Config,
  type ConfigPaths,
  type ConfiguredAgentProfile,
  ConfigStore,
  configOntoDocument,
  configToToml,
  maskConfig,
  defaultConfig,
  isSafeTmuxArgument,
  isValidSocketName,
  parseConfig,
  parseConfigText,
  readConfig,
  withoutReservedProfile,
  customThemesOf,
  themeSelectionOf,
  type ValidationCode,
  profilePresentation,
  REFUSED_KEYS,
  retiredKeySentences,
  secretReferencesOf,
} from "./config.js";
import {
  ORCHESTRATOR_LAUNCH_ID,
  PLAINTEXT_KEPT,
  reservedProfileProblem,
} from "./domain.js";
import { isValidFontFamily, MAX_FONT_FAMILY_LENGTH } from "./fontFamily.js";
import { makeScratchDir, removeScratchDir } from "./testScratch.js";

function codeOf(run: () => unknown): ValidationCode | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ConfigError ? error.code : undefined;
  }
  return undefined;
}

const MINIMAL = "version = 1\n";
const EMPTY_FONT = 'version = 1\n[appearance]\nterminal_font_family = ""\n';

/** What a refusal says: its code, the key, and where it moved or why it went. */
function refusalOf(text: string): ConfigError["diagnostic"] | undefined {
  try {
    parseConfig(text);
  } catch (error) {
    return error instanceof ConfigError ? error.diagnostic : undefined;
  }
  return undefined;
}

function pathOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ConfigError ? error.diagnostic.path : undefined;
  }
  return undefined;
}

describe("parsing", () => {
  it("fills every section from defaults when only the version is present", () => {
    const config = parseConfig(MINIMAL);
    expect(config).toEqual(defaultConfig());
  });

  it("reads the API switch, off by default, and the weekly switch point, 100 by default", () => {
    expect(defaultConfig().claude.api_switch).toBe(false);
    expect(defaultConfig().claude.api_switch_weekly_percent).toBe(100);
    const config = parseConfig(
      "version = 1\n[claude]\napi_switch = true\napi_switch_weekly_percent = 80\n",
    );
    expect(config.claude.api_switch).toBe(true);
    expect(config.claude.api_switch_weekly_percent).toBe(80);
    expect(configToToml(config)).toContain("api_switch_weekly_percent = 80");
    for (const bad of ["0", "101", "50.5"])
      expect(
        pathOf(() =>
          parseConfig(
            `version = 1\n[claude]\napi_switch_weekly_percent = ${bad}\n`,
          ),
        ),
      ).toBe("claude.api_switch_weekly_percent");
    // The retired name is not read as the new one.
    expect(
      pathOf(() => parseConfig("version = 1\n[claude]\napi_fallback = true\n")),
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
      `version = 1\n[claude]\naccounts = ["claude-a", "claude-b"]\napi_keys = ["devhub://work/anthropic-api-key", "op://Private/Anthropic/credential"]\n${profiles}`,
    );
    expect(config.claude.accounts).toEqual(["claude-a", "claude-b"]);
    expect(config.claude.api_keys).toEqual([
      "devhub://work/anthropic-api-key",
      "op://Private/Anthropic/credential",
    ]);
    const toml = configToToml(config);
    expect(toml).toContain('accounts = [ "claude-a", "claude-b" ]');
    expect(parseConfig(toml).claude).toEqual(config.claude);
    // Defaults are not written.
    expect(configToToml(defaultConfig())).not.toContain("accounts");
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
        pathOf(() => parseConfig(`version = 1\n[claude]\n${bad}\n${profiles}`)),
      ).toBe(path);
  });

  it("refuses a label as an API key, saying to run migrate", () => {
    const said = refusalOf('version = 1\n[claude]\napi_keys = ["work"]\n');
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
        'version = 1\n[claude]\napi_key_secret = "anthropic-api-key"\n',
        "api_key_secret",
      ],
      ['version = 1\n[claude]\napi_key_env = "DEVHUB_KEY"\n', "api_key_env"],
      [
        'version = 1\n[[agent_profiles]]\nid = "c"\ndisplay_name = "C"\nkind = "cursor"\nsecrets = { CURSOR_API_KEY = "cursor-api-key" }\n',
        "secrets",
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
    expect(defaultConfig().ssh).toEqual({ keys: [] });
    const config = parseConfig(
      'version = 1\n[[ssh.keys]]\nkey = "devhub://ssh/deploy"\nhosts = ["build.example.com"]\n\n[[ssh.keys]]\nfile = "~/.ssh/id_ed25519"\npassphrase = "op://Private/ssh-key/password"\n',
    );
    expect(config.ssh.keys).toEqual([
      { key: "devhub://ssh/deploy", hosts: ["build.example.com"] },
      {
        file: "~/.ssh/id_ed25519",
        passphrase: "op://Private/ssh-key/password",
      },
    ]);
    expect(parseConfig(configToToml(config)).ssh).toEqual(config.ssh);
    expect(configToToml(defaultConfig())).not.toContain("[[ssh.keys]]");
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
      const text = `version = 1\n[[ssh.keys]]\n${entry}\n`;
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
          'version = 1\n[[ssh.keys]]\nkey = "devhub://ssh/a"\nnope = 1\n',
        ),
      ),
    ).toBe("unknown_key");
  });

  it("reads [ssh] agent beside the keys, writes it back, and refuses what is not a socket's path", () => {
    expect(defaultConfig().ssh.agent).toBeUndefined();
    const socket =
      "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock";
    const config = parseConfig(
      `version = 1\n[ssh]\nagent = ${JSON.stringify(socket)}\n`,
    );
    expect(config.ssh).toEqual({ agent: socket, keys: [] });
    expect(parseConfig(configToToml(config)).ssh).toEqual(config.ssh);
    const both = parseConfig(
      `version = 1\n[ssh]\nagent = "/run/user/1000/agent.sock"\n\n[[ssh.keys]]\nkey = "devhub://ssh/deploy"\n`,
    );
    expect(both.ssh).toEqual({
      agent: "/run/user/1000/agent.sock",
      keys: [{ key: "devhub://ssh/deploy" }],
    });
    expect(parseConfig(configToToml(both)).ssh).toEqual(both.ssh);
    expect(configToToml(defaultConfig())).not.toMatch(/^\[ssh\]/mu);
    for (const value of ['"agent.sock"', '"$SSH_AUTH_SOCK"', '"~"', '""']) {
      const text = `version = 1\n[ssh]\nagent = ${value}\n`;
      expect(
        pathOf(() => parseConfig(text)),
        value,
      ).toBe("ssh.agent");
      expect(
        codeOf(() => parseConfig(text)),
        value,
      ).toBe("invalid_ssh");
    }
    expect(codeOf(() => parseConfig("version = 1\n[ssh]\nagent = 1\n"))).toBe(
      "invalid_type",
    );
    // One place for each way in: no method or password key per host.
    expect(
      codeOf(() => parseConfig('version = 1\n[ssh]\nmethod = "password"\n')),
    ).toBe("unknown_key");
  });

  it("reads [secrets], writes it back, and refuses what is not a reference or a source", () => {
    expect(defaultConfig().secrets).toEqual({
      for_agents: [],
      remember_until_quit: [],
      agent_access: [],
    });
    const config = parseConfig(
      'version = 1\n[secrets]\nfor_agents = ["devhub://local/github-token"]\nremember_until_quit = ["devhub://work", "op://Private"]\n',
    );
    expect(config.secrets).toEqual({
      for_agents: ["devhub://local/github-token"],
      remember_until_quit: ["devhub://work", "op://Private"],
      agent_access: [],
    });
    expect(parseConfig(configToToml(config)).secrets).toEqual(config.secrets);
    expect(configToToml(defaultConfig())).not.toContain("[secrets]");
    expect(
      pathOf(() =>
        parseConfig('version = 1\n[secrets]\nfor_agents = ["github-token"]\n'),
      ),
    ).toBe("secrets.for_agents[0]");
    expect(
      codeOf(() =>
        parseConfig(
          'version = 1\n[secrets]\nremember_until_quit = ["devhub://work/k"]\n',
        ),
      ),
    ).toBe("invalid_secret_reference");
    expect(
      codeOf(() => parseConfig("version = 1\n[secrets]\nnope = 1\n")),
    ).toBe("unknown_key");
  });

  it("reads [credentials] sources, writes it back only when changed, and refuses what is not a source", () => {
    expect(defaultConfig().credentials).toEqual({ sources: ["devhub://web"] });
    expect(configToToml(defaultConfig())).not.toContain("[credentials]");
    const config = parseConfig(
      'version = 1\n[credentials]\nsources = ["devhub://web", "devhub://staging"]\n',
    );
    expect(config.credentials.sources).toEqual([
      "devhub://web",
      "devhub://staging",
    ]);
    expect(parseConfig(configToToml(config)).credentials).toEqual(
      config.credentials,
    );
    expect(
      pathOf(() =>
        parseConfig(
          'version = 1\n[credentials]\nsources = ["devhub://web/admin"]\n',
        ),
      ),
    ).toBe("credentials.sources[0]");
    expect(
      codeOf(() => parseConfig("version = 1\n[credentials]\nnope = 1\n")),
    ).toBe("unknown_key");
  });

  it("lists every reference the settings make, with each place that names it", () => {
    const config = parseConfig(
      [
        "version = 1",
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
        ref: "devhub://work/anthropic-api-key",
        paths: ["claude.api_keys[0]"],
      },
      {
        ref: "op://Private/Cursor/credential",
        paths: ["agent_profiles[0].secret_env.CURSOR_API_KEY"],
      },
      {
        ref: "devhub://local/github-token",
        paths: ["orchestrator.secret_env.GH_TOKEN", "secrets.for_agents[0]"],
      },
    ]);
  });

  it("refuses neovim_terminal_overlay, a key of the removed Neovim editor", () => {
    expect(
      pathOf(() =>
        parseConfig("version = 1\n[general]\nneovim_terminal_overlay = true\n"),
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
      const text = `version = 1\n[general]\n${line}\n`;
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
      expect(
        codeOf(() => parseConfig(`version = 1\n[general]\n${key}\n`)),
      ).toBe("unknown_key");
    }
  });

  it("leaves a row at the font's own line box, because the multiplier lands above the text and not around it", () => {
    // Measured in Electron at 12px, dpr 2, SauceCodePro Nerd Font Mono: at 1.2
    // the cell was 36 device px with 13 of clearance above the capitals and 1
    // below the descenders. xterm spends the multiplier as half-leading around
    // the font's bounding box, and that box already holds all of its slack
    // above the ink.
    expect(parseConfig(MINIMAL).appearance.terminalLineHeight).toBe(1);
    expect(defaultConfig().appearance.terminalLineHeight).toBe(1);
  });

  it("reads terminal_font_thicken, off unless it is said, and keeps it", () => {
    expect(parseConfig(MINIMAL).appearance.terminalFontThicken).toBe(false);
    expect(defaultConfig().appearance.terminalFontThicken).toBe(false);
    const on = parseConfig(
      "version = 1\n[appearance]\nterminal_font_thicken = true\n",
    );
    expect(on.appearance.terminalFontThicken).toBe(true);
    expect(configToToml(on)).toContain("terminal_font_thicken = true");
    expect(parseConfig(configToToml(on))).toEqual(on);
    expect(
      codeOf(() =>
        parseConfig(
          'version = 1\n[appearance]\nterminal_font_thicken = "yes"\n',
        ),
      ),
    ).toBe("invalid_type");
  });

  it("offers the four agents DevHub knows how to start", () => {
    expect(
      defaultConfig().agentProfiles.map((profile) => [
        profile.id,
        profile.kind,
        profile.command,
      ]),
    ).toEqual([
      ["codex", "codex", "codex"],
      ["claude", "claude", "claude"],
      // A screen manifest now, so a kind of its own — and a command that is
      // deliberately not the kind's name, because `cursor` is the editor.
      ["cursor", "cursor", "cursor-agent"],
      ["opencode", "opencode", "opencode"],
    ]);
  });

  it("reads a dated source, and defaults it to offering today before it exists", () => {
    const source = [
      "version = 1",
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/workspace/daily/YYYY/MMDD"',
      "",
    ].join("\n");
    expect(parseConfig(source).workspaceSources).toEqual([
      {
        type: "date",
        id: "daily",
        path: "~/workspace/daily/YYYY/MMDD",
        create_if_missing: true,
      },
    ]);
    // And it survives being written back out.
    expect(parseConfig(configToToml(parseConfig(source)))).toEqual(
      parseConfig(source),
    );
  });

  it("refuses a dated source whose brackets do not close", () => {
    const source = [
      "version = 1",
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
      "version = 1",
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
    const where = pathOf(() => parseConfig(source)) ?? "";
    expect(where).toContain('source "daily"');
    expect(where).toContain('the segment "summaries"');
    expect(where).toContain("date token mm");
    expect(where).toContain("[summaries]");
  });

  it("takes a dated source that says which parts are text", () => {
    const dated = (path: string) =>
      [
        "version = 1",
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
    const actions = parseConfig(MINIMAL).agentActions;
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
      "version = 1",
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
      parseConfig(source).agentActions.map((action) => action.display_name),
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
    expect(parseConfig(configToToml(parseConfig(source)))).toEqual(
      parseConfig(source),
    );
  });

  // The Smart Buttons say what they send, so a sheet asking a person to
  // approve the sentence on the button they just pressed is a second click,
  // not a safeguard. The Issue action's text is not on its button.
  it("sends the Smart Buttons without a review sheet", () => {
    const actions = defaultConfig().agentActions;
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
      "version = 1",
      "",
      "[agent_actions.commit.commit_changes]",
      'display_name = "Commit the changes"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    const config = parseConfig(source);
    expect(
      config.agentActions.find((one) => one.id === "commit_changes")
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
      parseConfig(source).agentActions.find(
        (one) => one.id === "commit_changes",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("leaves a stored true alone on a built-in somebody has reworded", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_changes]",
      'template = "commit it my way"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "commit_changes",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("leaves a stored true alone on an action somebody wrote", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "commit it in pieces"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "commit_in_pieces",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("keeps the Issue action's sheet, which is where the text is", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.issue.issue_assignment]",
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "issue_assignment",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("takes the file's word about an action DevHub ships", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_changes]",
      'template = "commit it"',
      "confirm_before_send = false",
      "",
    ].join("\n");
    const action = parseConfig(source).agentActions.find(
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
      "version = 1",
      "",
      "[agent_actions.push.push_commits]",
      "enabled = false",
      "",
    ].join("\n");
    const actions = parseConfig(source).agentActions;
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
      config.agentActions.find((one) => one.id === id);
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
    for (const action of defaultConfig().agentActions) {
      expect(action.button).toBe(action.trigger !== "issue");
    }
    expect(parseConfig(configToToml(config))).toEqual(config);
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
      "version = 1",
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "commit each change on its own"',
      "",
    ].join("\n");
    expect(
      parseConfig(source)
        .agentActions.filter((one) => one.trigger === "commit")
        .map((one) => one.id),
    ).toEqual(["commit_changes", "commit_in_pieces"]);
  });

  it("orders a trigger's actions the way the file asks", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "one at a time"',
      "order = -1",
      "",
    ].join("\n");
    expect(
      parseConfig(source)
        .agentActions.filter((one) => one.trigger === "commit")
        .map((one) => one.id),
    ).toEqual(["commit_in_pieces", "commit_changes"]);
  });

  // The old `[[agent_actions]]` array is not read any more: it is refused,
  // naming the key, rather than re-read into the table shape.
  it("refuses the old array shape of agent_actions, naming the key", () => {
    const source = [
      "version = 1",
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
      "version = 1",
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
    expect(codeOf(() => parseConfig(source))).toBe("duplicate_identity");
  });

  it("loads a file with a profile under the orchestrator's own id, and runs without that one profile", () => {
    // The orchestrator's sessions launch under it: the profile is set aside,
    // with what names it, and the rest of the file is in use.
    const config = parseConfig(
      [
        "version = 1",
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
    expect(config.agentProfiles.map((one) => one.id)).toEqual([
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
      "プロファイル Mine は使われていません: 「devhub-orchestrator」は DevHub が Orchestrator 自身のセッションに付ける ID なので、エージェントプロファイルには使えません。 [orchestrator.purposes] (quick_text, gate_checker) and [claude] accounts からも除外します。 settings.toml で別の ID を付けてください。ほかの設定は有効です。",
    );
    expect(
      reservedProfileProblem({
        displayName: "Mine",
        purposes: [],
        account: false,
      }),
    ).not.toContain("takes it out");
    expect(running.config.agentProfiles.map((one) => one.id)).toEqual([
      "claude-b",
    ]);
    expect(running.config.claude.accounts).toEqual(["claude-b"]);
    expect(running.config.orchestrator.purposes).toEqual({
      gate_checker: ["claude-b"],
    });
    expect(running.config.appearance.terminalFontSize).toBe(15);
    // Without one, the settings are the same object.
    const plain = parseConfig("version = 1\n");
    expect(withoutReservedProfile(plain)).toEqual({ config: plain });
  });

  it("refuses an action with no name to show", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.issue.nameless]",
      'display_name = "  "',
      'template = "a"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_profile");
  });

  it("refuses an unknown key rather than ignoring a typo", () => {
    expect(codeOf(() => parseConfig("version = 1\nnonsense = true\n"))).toBe(
      "unknown_key",
    );
    expect(
      codeOf(() => parseConfig("version = 1\n[general]\nnope = true\n")),
    ).toBe("unknown_key");
    expect(
      codeOf(() => parseConfig("version = 1\n[themes.Mine]\nnope = 1\n")),
    ).toBe("unknown_key");
  });

  it("refuses a retired key by name, as an unknown one, saying why it went", () => {
    expect(
      refusalOf('version = 1\n[appearance]\ncolor_scheme = "dark"\n'),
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
      refusalOf('version = 1\n[runtimes]\ntmux = "/opt/homebrew/bin/tmux"\n'),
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
      codeOf(() => parseConfig('version = 1\n[runtimes]\nshell = "bin/zsh"\n')),
    ).toBe("invalid_runtime");
    expect(
      parseConfig('version = 1\n[runtimes]\nshell = "~/bin/zsh"\n').runtimes
        .shell,
    ).toBe("~/bin/zsh");
  });

  it("allows only the two tmux arguments that cannot change targeting", () => {
    expect(isSafeTmuxArgument("-u")).toBe(true);
    expect(isSafeTmuxArgument("-2")).toBe(true);
    expect(isSafeTmuxArgument("-L")).toBe(false);
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[runtimes]\ntmux_args = ["-L", "other"]\n'),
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
        parseConfig("version = 1\n[appearance]\nterminal_font_size = 40\n"),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[appearance]\nsidebar_density = "roomy"\n'),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[appearance]\nmode = "midnight"\n'),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[appearance]\ntitle_bar = "floating"\n'),
      ),
    ).toBe("invalid_appearance");
  });

  describe("appearance.title_bar", () => {
    it("is a system title bar unless the file says otherwise", () => {
      expect(defaultConfig().appearance.titleBar).toBe("shown");
      expect(parseConfig("version = 1\n").appearance.titleBar).toBe("shown");
    });

    it("is read, kept and written back", () => {
      const config = parseConfig(
        'version = 1\n[appearance]\ntitle_bar = "hidden"\n',
      );
      expect(config.appearance.titleBar).toBe("hidden");
      expect(configToToml(config)).toContain('title_bar = "hidden"');
    });
  });

  describe("general.workbench", () => {
    it("is refused, saying there is no VS Code any more", () => {
      expect(
        refusalOf('version = 1\n[general]\nworkbench = "terminal"\n'),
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
          refusalOf(`version = 1\n[terminal]\ntmux_control_mode = ${value}\n`),
        ).toMatchObject({
          code: "retired_key",
          path: "terminal.tmux_control_mode",
          hint: expect.stringContaining("常に tmux のコントロールクライアント"),
        });
    });
  });

  describe("terminal.remote_clipboard_read", () => {
    it("is on unless the file says otherwise, and is written back", () => {
      expect(defaultConfig().terminal.remoteClipboardRead).toBe(true);
      expect(parseConfig(MINIMAL).terminal.remoteClipboardRead).toBe(true);
      const off = parseConfig(
        "version = 1\n[terminal]\nremote_clipboard_read = false\n",
      );
      expect(off.terminal.remoteClipboardRead).toBe(false);
      expect(configToToml(off)).toContain("remote_clipboard_read = false");
      expect(
        codeOf(() =>
          parseConfig(
            'version = 1\n[terminal]\nremote_clipboard_read = "no"\n',
          ),
        ),
      ).toBe("invalid_type");
    });
  });

  describe("terminal.agent_access", () => {
    it("is Text only unless the file says otherwise, and is written back", () => {
      expect(defaultConfig().terminal.agentAccess).toBe("text");
      expect(parseConfig(MINIMAL).terminal.agentAccess).toBe("text");
      const full = parseConfig(
        'version = 1\n[terminal]\nagent_access = "full"\n',
      );
      expect(full.terminal.agentAccess).toBe("full");
      expect(configToToml(full)).toContain('agent_access = "full"');
      expect(parseConfig(configToToml(full)).terminal.agentAccess).toBe("full");
      expect(
        codeOf(() =>
          parseConfig('version = 1\n[terminal]\nagent_access = "run"\n'),
        ),
      ).toBe("invalid_type");
    });
  });

  describe("[editor] settings", () => {
    it("are empty unless the file says otherwise, and are written back", () => {
      expect(defaultConfig().editor.settings).toEqual({});
      expect(parseConfig(MINIMAL).editor.settings).toEqual({});
      const set = parseConfig(
        'version = 1\n[editor]\ntab_width = 2\nignore_case = true\nquote_escape = "\\\\"\n',
      );
      expect(set.editor.settings).toEqual({
        "editor.tab_width": 2,
        "editor.ignore_case": true,
        "editor.quote_escape": "\\",
      });
      expect(parseConfig(configToToml(set)).editor.settings).toEqual(
        set.editor.settings,
      );
    });

    it("read a namespace's keys from its table, either way TOML writes it, and write them back", () => {
      const set = parseConfig(
        'version = 1\n[editor]\ncompletion.auto = true\n[editor.diagnostics]\nvirtual_text = "current_line"\nsigns = false\n',
      );
      expect(set.editor.settings).toEqual({
        "editor.completion.auto": true,
        "editor.diagnostics.virtual_text": "current_line",
        "editor.diagnostics.signs": false,
      });
      const written = configToToml(set);
      expect(written).toContain("[editor.diagnostics]");
      expect(parseConfig(written).editor.settings).toEqual(set.editor.settings);
    });

    it("refuses a value the setting's schema refuses, a fact of the buffer, and an unknown key", () => {
      for (const bad of [
        "tab_width = 2.5",
        "tab_width = 0",
        "tab_width = [1]",
        'wrap = "yes"',
        "completion.auto = 1",
        'diagnostics.virtual_text = "currentline"',
        // The flag string a namespace was: a table now.
        'diagnostics = "underline,signs"',
      ])
        expect(
          codeOf(() => parseConfig(`version = 1\n[editor]\n${bad}\n`)),
          bad,
        ).toBe("invalid_type");
      for (const bad of [
        "nope = 1",
        'language = "rust"',
        "ts = 2",
        "autocomplete = true",
        'complete_options = "popup"',
        "completion.nope = true",
      ])
        expect(
          codeOf(() => parseConfig(`version = 1\n[editor]\n${bad}\n`)),
          bad,
        ).toBe("unknown_key");
      expect(
        codeOf(() => parseConfig("version = 1\n[editor.options]\nts = 2\n")),
      ).toBe("unknown_key");
    });
  });

  describe("[language.<id>.editor]", () => {
    it("reads a language's values of the settings that admit the language scope, and writes them back", () => {
      const set = parseConfig(
        "version = 1\n[editor]\ntab_width = 4\n[language.go.editor]\ntab_width = 8\ninsert_spaces = false\n[language.gitcommit.editor]\ntext_width = 72\n",
      );
      expect(set.editor.settings).toEqual({ "editor.tab_width": 4 });
      expect(set.editor.languages).toEqual({
        go: { "editor.tab_width": 8, "editor.insert_spaces": false },
        gitcommit: { "editor.text_width": 72 },
      });
      const written = configToToml(set);
      expect(written).toContain("[language.gitcommit.editor]");
      expect(parseConfig(written).editor.languages).toEqual(
        set.editor.languages,
      );
      expect(defaultConfig().editor.languages).toEqual({});
    });

    it("refuses a setting with no language scope, an unknown key, a bad value, and a section that is not the Editor's", () => {
      const code = (text: string) =>
        codeOf(() => parseConfig(`version = 1\n${text}\n`));
      // Global or window only: no language value.
      expect(code("[language.go.editor]\nignore_case = true")).toBe(
        "unknown_key",
      );
      expect(code("[language.go.editor]\nwrap = false")).toBe("unknown_key");
      expect(code("[language.go.editor]\nnope = 1")).toBe("unknown_key");
      expect(code("[language.go.editor]\ntab_width = 0")).toBe("invalid_type");
      expect(code("[language.go.terminal]\nx = 1")).toBe("unknown_key");
      expect(code('[language]\ngo = "x"')).toBe("invalid_type");
    });
  });

  describe("editor.language_servers", () => {
    const server =
      'version = 1\n[editor.language_servers.rust-analyzer]\ncommand = ["rust-analyzer"]\nlanguages = ["rust"]\nroot_markers = ["Cargo.toml", ".git"]\ninit_options_section = "rust-analyzer"\n';
    const code = (text: string) => codeOf(() => parseConfig(text));
    const pathOf = (text: string): string | undefined => {
      try {
        parseConfig(text);
      } catch (error) {
        return error instanceof ConfigError ? error.diagnostic.path : undefined;
      }
      return undefined;
    };

    it("has none by default", () => {
      expect(defaultConfig().editor.languageServers).toEqual({});
      expect(parseConfig(MINIMAL).editor.languageServers).toEqual({});
    });

    it("reads a valid table and writes it back", () => {
      const config = parseConfig(server);
      expect(config.editor.languageServers["rust-analyzer"]).toEqual({
        command: ["rust-analyzer"],
        languages: ["rust"],
        rootMarkers: ["Cargo.toml", ".git"],
        rootRequired: false,
        disable: [],
        initOptionsSection: "rust-analyzer",
        personOnly: [],
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
    });

    it("defaults root_markers", () => {
      const config = parseConfig(
        'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls", "serve"]\nlanguages = ["go"]\n',
      );
      expect(config.editor.languageServers["gopls"]).toEqual({
        command: ["gopls", "serve"],
        languages: ["go"],
        rootMarkers: [],
        rootRequired: false,
        disable: [],
        personOnly: [],
      });
    });

    it("refuses init_options, which are a section of editor-settings.toml (decision 24)", () => {
      let error: unknown;
      try {
        parseConfig(
          'version = 1\n[editor.language_servers.csharp_ls]\ncommand = ["csharp-ls"]\nlanguages = ["csharp"]\ninit_options = { AutomaticWorkspaceInit = true }\n',
        );
      } catch (caught) {
        error = caught;
      }
      expect((error as ConfigError).diagnostic).toMatchObject({
        code: "retired_key",
        path: "editor.language_servers.csharp_ls.init_options",
      });
      expect((error as ConfigError).message).toMatch(
        /`init_options_section = "csharp_ls"` と、そちらの `\[csharp_ls\]` テーブル/u,
      );
    });

    it("reads person_only, writes it back, and refuses a key with an empty part", () => {
      const source =
        'version = 1\n[editor.language_servers.rust_analyzer]\npackage = "rust-analyzer"\nlanguages = ["rust"]\nperson_only = ["rust-analyzer.check.overrideCommand", "rust-analyzer.cargo.extraEnv"]\n';
      const config = parseConfig(source);
      expect(
        config.editor.languageServers["rust_analyzer"]?.personOnly,
      ).toEqual([
        "rust-analyzer.check.overrideCommand",
        "rust-analyzer.cargo.extraEnv",
      ]);
      const saved = configToToml(config);
      expect(parseConfig(saved).editor.languageServers).toEqual(
        config.editor.languageServers,
      );
      expect(
        parseConfig(configOntoDocument(source, config)).editor.languageServers,
      ).toEqual(config.editor.languageServers);
      // None: written as none.
      expect(
        configToToml(
          parseConfig(
            'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\n',
          ),
        ),
      ).not.toContain("person_only");
      expect(
        refusalOf(
          'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\nperson_only = ["gopls..env"]\n',
        ),
      ).toMatchObject({
        code: "invalid_language_server",
        path: "editor.language_servers.gopls.person_only",
      });
    });

    it("refuses every empty table a past DevHub wrote, at once, naming each to delete", () => {
      // What `configDocument` of a past DevHub wrote for every server and
      // extension, empty or not.
      const diagnostic = refusalOf(
        [
          "version = 1",
          "[editor.language_servers.gopls]",
          'command = ["gopls"]',
          'languages = ["go"]',
          "[editor.language_servers.gopls.init_options]",
          '[editor.language_servers."ts.ls"]',
          'command = ["typescript-language-server", "--stdio"]',
          'languages = ["typescript"]',
          '[editor.language_servers."ts.ls".init_options]',
          '[extensions."o/r.x"]',
          'version = "v1"',
          '[extensions."o/r.x".settings]',
          "",
        ].join("\n"),
      );
      expect(diagnostic).toMatchObject({
        code: "retired_key",
        path: "editor.language_servers.gopls.init_options",
      });
      // Each kind's keys once, then its sentences once; a name with a dot
      // is one part of its path.
      expect(diagnostic?.hint).toContain(
        '[editor.language_servers.gopls.init_options]、[editor.language_servers."ts.ls".init_options] の内容は別の場所に移りました。サーバーの `initializationOptions` は',
      );
      expect(diagnostic?.hint?.split("initializationOptions")).toHaveLength(2);
      expect(diagnostic?.hint).toContain('`init_options_section = "gopls"`');
      expect(diagnostic?.hint).toContain(
        '[extensions."o/r.x".settings] の内容は別の場所に移りました。拡張機能の設定は',
      );
      expect(diagnostic?.hint).toMatch(
        /これらのキーは削除してください。.*このキーは削除してください。$/u,
      );
    });

    it("refuses several kinds of retired key at once, each kind said once", () => {
      const diagnostic = refusalOf(
        [
          "version = 1",
          "[orchestrator]",
          'profile = "claude"',
          "[editor.language_servers.gopls]",
          'command = ["gopls"]',
          'languages = ["go"]',
          "[editor.language_servers.gopls.init_options]",
          "",
        ].join("\n"),
      );
      expect(diagnostic).toMatchObject({
        code: "retired_key",
        path: "orchestrator.profile",
      });
      expect(diagnostic?.hint).toMatch(
        /^orchestrator\.profile は使われなくなりました。Orchestrator は常に Claude Code で動きます。.*このキーは削除してください。\[editor\.language_servers\.gopls\.init_options\] の内容は別の場所に移りました。.*このキーは削除してください。$/u,
      );
    });

    it("refuses a moved key of a name with a dot in it, saying where it went", () => {
      expect(
        refusalOf(
          'version = 1\n[editor.language_servers."ts.ls"]\ncommand = ["x"]\nlanguages = ["typescript"]\ninit_options = { a = 1 }\n',
        ),
      ).toMatchObject({
        code: "retired_key",
        path: 'editor.language_servers."ts.ls".init_options',
        hint: expect.stringContaining('`init_options_section = "ts.ls"`'),
      });
      expect(
        refusalOf(
          'version = 1\n[extensions."o/r.x"]\nversion = "v1"\nsettings = { a = 1 }\n',
        ),
      ).toMatchObject({
        code: "retired_key",
        path: 'extensions."o/r.x".settings',
        hint: expect.stringContaining("拡張機能の設定は"),
      });
    });

    it("refuses settings, which are in editor-settings.toml (decision 24)", () => {
      let error: unknown;
      try {
        parseConfig(
          'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\n[editor.language_servers.gopls.settings.gopls]\nstaticcheck = true\n',
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).diagnostic).toMatchObject({
        code: "retired_key",
        path: "editor.language_servers.gopls.settings",
      });
      expect((error as ConfigError).message).toMatch(
        /サーバーの設定は、このファイルの隣の `editor-settings\.toml` に/u,
      );
    });

    it("reads glob root markers, root_required and disable, and writes them back", () => {
      const config = parseConfig(
        'version = 1\n[editor.language_servers.denols]\ncommand = ["deno", "lsp"]\nlanguages = ["typescript"]\nroot_markers = ["deno.json", "*.csproj", "{a,b}.sln"]\nroot_required = true\ndisable = ["semanticTokens", "inlayHint", "codeLens", "documentHighlight"]\n',
      );
      expect(config.editor.languageServers["denols"]).toMatchObject({
        rootMarkers: ["deno.json", "*.csproj", "{a,b}.sln"],
        rootRequired: true,
        disable: [
          "semanticTokens",
          "inlayHint",
          "codeLens",
          "documentHighlight",
        ],
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
    });

    it("refuses a glob with a slash, root_required without markers, and an unknown or repeated feature", () => {
      const head =
        'version = 1\n[editor.language_servers.ls]\ncommand = ["x"]\nlanguages = ["a"]\n';
      expect(code(`${head}root_markers = ["src/*.csproj"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(pathOf(`${head}root_markers = ["src/*.csproj"]\n`)).toBe(
        "editor.language_servers.ls.root_markers",
      );
      // a plain marker may still name a path
      expect(code(`${head}root_markers = [".vim/"]\n`)).toBeUndefined();
      expect(code(`${head}root_required = true\n`)).toBe(
        "invalid_language_server",
      );
      expect(pathOf(`${head}root_required = true\n`)).toBe(
        "editor.language_servers.ls.root_required",
      );
      expect(code(`${head}root_required = "yes"\n`)).toBe("invalid_type");
      expect(code(`${head}disable = ["semanticToken"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(pathOf(`${head}disable = ["semanticToken"]\n`)).toBe(
        "editor.language_servers.ls.disable",
      );
      expect(code(`${head}disable = ["hover", "hover"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}disable = "hover"\n`)).toBe("invalid_type");
    });

    it("takes a mason-registry package, with or without a command", () => {
      const config = parseConfig(
        'version = 1\n[editor.language_servers.lua]\npackage = "lua-language-server"\nversion = "3.19.2"\nlanguages = ["lua"]\n',
      );
      expect(config.editor.languageServers["lua"]).toMatchObject({
        command: [],
        package: "lua-language-server",
        version: "3.19.2",
      });
      const head =
        'version = 1\n[editor.language_servers.ls]\nlanguages = ["a"]\n';
      expect(code(`${head}version = "1"\ncommand = ["x"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}package = "a b"\n`)).toBe("invalid_language_server");
      expect(code(`${head}package = 1\n`)).toBe("invalid_type");
    });

    it("says each error with its field", () => {
      const head = "version = 1\n[editor.language_servers.ls]\n";
      expect(code(`${head}languages = ["a"]\n`)).toBe("missing_required_field");
      expect(pathOf(`${head}languages = ["a"]\n`)).toBe(
        "editor.language_servers.ls.command",
      );
      expect(code(`${head}command = ["x"]\n`)).toBe("missing_required_field");
      expect(code(`${head}command = "x"\nlanguages = ["a"]\n`)).toBe(
        "invalid_type",
      );
      expect(code(`${head}command = []\nlanguages = ["a"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}command = [""]\nlanguages = ["a"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}command = ["x"]\nlanguages = []\n`)).toBe(
        "invalid_language_server",
      );
      expect(
        code(`${head}command = ["x"]\nlanguages = ["a"]\nnope = 1\n`),
      ).toBe("unknown_key");
      expect(
        code(`${head}command = ["x"]\nlanguages = ["a"]\nsettings = 1\n`),
      ).toBe("retired_key");
      expect(
        code(
          'version = 1\n[editor.language_servers."a b"]\ncommand = ["x"]\nlanguages = ["a"]\n',
        ),
      ).toBe("invalid_language_server");
    });
  });

  describe("extensions", () => {
    const text =
      'version = 1\n[extensions."statiolake/docker.devhub"]\nversion = "v1.2.0"\nenabled = false\nsecrets = { token = "devhub://local/docker-hub-token" }\n[extensions."statiolake/docker.devhub".hosts]\n"build-box" = ["clipboard.read"]\n"build-box/toolchain" = []\n';
    const code = (body: string) =>
      codeOf(() => parseConfig(`version = 1\n[extensions."o/r"]\n${body}\n`));

    it("has none by default", () => {
      expect(defaultConfig().extensions).toEqual({});
      expect(parseConfig(MINIMAL).extensions).toEqual({});
    });

    it("reads a valid table and writes it back", () => {
      const config = parseConfig(text);
      expect(config.extensions["statiolake/docker.devhub"]).toEqual({
        version: "v1.2.0",
        enabled: false,
        secrets: { token: "devhub://local/docker-hub-token" },
        hosts: { "build-box": ["clipboard.read"], "build-box/toolchain": [] },
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
    });

    it("is enabled unless it says otherwise", () => {
      expect(
        parseConfig('version = 1\n[extensions."o/r"]\nversion = "v1"\n')
          .extensions["o/r"]?.enabled,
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
        'version = 1\n[extensions."o/r"]\nversion = "v1"\npage = "on_demand"\n',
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
      expect(code("version = 1")).toBe("invalid_type");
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
          parseConfig('version = 1\n[extensions.norepo]\nversion = "v1"\n'),
        ),
      ).toBe("invalid_extension");
    });
  });

  describe("terminal.mac_option_is_meta", () => {
    it("is off unless the file says otherwise", () => {
      expect(defaultConfig().terminal.macOptionIsMeta).toBe(false);
      expect(parseConfig(MINIMAL).terminal.macOptionIsMeta).toBe(false);
    });

    it("reads, keeps and writes back true, false and left", () => {
      for (const [written, read] of [
        ["true", true],
        ["false", false],
        ['"left"', "left"],
      ] as const) {
        const config = parseConfig(
          `version = 1\n[terminal]\nmac_option_is_meta = ${written}\n`,
        );
        expect(config.terminal.macOptionIsMeta).toBe(read);
        expect(configToToml(config)).toContain(
          `mac_option_is_meta = ${written}`,
        );
        expect(parseConfig(configToToml(config)).terminal.macOptionIsMeta).toBe(
          read,
        );
      }
    });

    it("refuses anything else, naming the key", () => {
      const text = 'version = 1\n[terminal]\nmac_option_is_meta = "right"\n';
      expect(codeOf(() => parseConfig(text))).toBe(
        "invalid_mac_option_is_meta",
      );
      expect(pathOf(() => parseConfig(text))).toBe(
        "terminal.mac_option_is_meta",
      );
      expect(
        codeOf(() =>
          parseConfig("version = 1\n[terminal]\nmac_option_is_meta = 1\n"),
        ),
      ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig("version = 1\n[terminal]\noption = true\n")),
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
        'version = 1\n[voice]\nenabled = true\nmodel = "large-v3-turbo"\n',
      );
      expect(config.voice).toEqual({ enabled: true, model: "large-v3-turbo" });
      const written = configToToml(config);
      expect(written).toContain("enabled = true");
      expect(written).toContain('model = "large-v3-turbo"');
      expect(parseConfig(written).voice).toEqual(config.voice);
    });

    it("[web] is off on the loopback by default, and round-trips", () => {
      expect(parseConfig("version = 1\n").web).toEqual({
        enabled: false,
        host: "127.0.0.1",
        port: 8787,
      });
      const config = parseConfig(
        'version = 1\n[web]\nenabled = true\nhost = "100.64.0.1"\nport = 9000\n',
      );
      expect(config.web).toEqual({
        enabled: true,
        host: "100.64.0.1",
        port: 9000,
      });
      expect(parseConfig(configToToml(config)).web).toEqual(config.web);
    });

    it("[web] refuses a port out of range and an unknown key", () => {
      const text = "version = 1\n[web]\nport = 70000\n";
      expect(pathOf(() => parseConfig(text))).toBe("web.port");
      expect(
        codeOf(() => parseConfig('version = 1\n[web]\ntoken = "x"\n')),
      ).toBe("unknown_key");
    });

    it("refuses a model DevHub does not know, and an unknown key", () => {
      const text = 'version = 1\n[voice]\nmodel = "tiny"\n';
      expect(codeOf(() => parseConfig(text))).toBe("invalid_voice_model");
      expect(pathOf(() => parseConfig(text))).toBe("voice.model");
      expect(
        codeOf(() => parseConfig("version = 1\n[voice]\nenabled = 1\n")),
      ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig("version = 1\n[voice]\nauto = true\n")),
      ).toBe("unknown_key");
    });
  });

  it("scrolls an Agent pane three lines a notch until told otherwise", () => {
    // One at a time is what xterm.js gives on its own, and it is far heavier
    // than every other terminal on the machine.
    expect(defaultConfig().appearance.terminalScrollSensitivity).toBe(3);
    const parsed = parseConfig(
      "version = 1\n[appearance]\nterminal_scroll_sensitivity = 5.5\n",
    );
    expect(parsed.appearance.terminalScrollSensitivity).toBe(5.5);
    expect(configOntoDocument("version = 1\n", parsed)).toContain(
      "terminal_scroll_sensitivity = 5.5",
    );
    for (const value of ["0", "-2", "1000"]) {
      expect(
        codeOf(() =>
          parseConfig(
            `version = 1\n[appearance]\nterminal_scroll_sensitivity = ${value}\n`,
          ),
        ),
      ).toBe("invalid_appearance");
    }
  });

  it("carries the three appearances, and defaults to following the OS", () => {
    expect(defaultConfig().appearance.mode).toBe("auto");
    for (const mode of ["auto", "light", "dark"]) {
      const parsed = parseConfig(
        `version = 1\n[appearance]\nmode = "${mode}"\n`,
      );
      expect(parsed.appearance.mode).toBe(mode);
      // A save has to state it, or choosing Light would last until the next one.
      expect(configOntoDocument("version = 1\n", parsed)).toContain(
        `mode = "${mode}"`,
      );
    }
  });

  it("keeps the retired colour scheme retired, now that a mode exists", () => {
    // The two are not the same setting: `color_scheme` asked what colour DevHub
    // should paint itself, which the workbench theme answers, and `mode` asks
    // which appearance the process runs in. An old file must not have its dead
    // key quietly revived as the new one.
    const text = 'version = 1\n[appearance]\ncolor_scheme = "dark"\n';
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
      const document = `version = 1\n[appearance]\nterminal_font_family = ${JSON.stringify(family)}\n`;
      expect(parseConfig(document).appearance.terminalFontFamily).toBe(family);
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
      "version = 1",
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
      "version = 1",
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
      "version = 1",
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
        "version = 1",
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
      const [cursor] = config.agentProfiles;
      expect(cursor?.secret_env).toEqual({
        CURSOR_API_KEY: "devhub://local/cursor-api-key",
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
      // None: not written, so a profile without stays as it was.
      const none = parseConfig(profile());
      expect(none.agentProfiles[0]).not.toHaveProperty("secret_env");
      expect(configToToml(none)).not.toContain("secret_env");
    });

    it("take a 1Password reference as written", () => {
      const config = parseConfig(
        profile(
          'secret_env = { CURSOR_API_KEY = "op://Private/Cursor Key/section/credential" }',
        ),
      );
      expect(config.agentProfiles[0]?.secret_env).toEqual({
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
      expect(config.agentProfiles[0]?.env).toEqual({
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
        expect(config.agentProfiles[0]?.env).toEqual({ [name]: "sk-x" });
        expect(codeOf(() => configToToml(config))).toBe("plaintext_secret");
      },
    );

    it.each(["--api-key", "--token"])(
      "load a profile that gives a key as %s, and refuse to write one",
      (flag) => {
        const config = parseConfig(profile(`args = ["${flag}=sk-x"]`));
        expect(config.agentProfiles[0]?.args).toEqual([`${flag}=sk-x`]);
        expect(codeOf(() => configToToml(config))).toBe("plaintext_secret");
        const apart = parseConfig(profile(`args = ["${flag}", "sk-x"]`));
        expect(codeOf(() => configToToml(apart))).toBe("plaintext_secret");
      },
    );

    it("write an empty value under a key's name: it takes away an inherited one", () => {
      const config = parseConfig(profile('env = { OPENAI_API_KEY = "" }'));
      expect(parseConfig(configToToml(config)).agentProfiles[0]?.env).toEqual({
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
      expect(parseConfig(configToToml(config)).agentProfiles[0]?.env).toEqual({
        [name]: "x",
      });
    });
  });
});

describe("round trip", () => {
  it("re-parses to the same config", () => {
    const config = defaultConfig();
    expect(parseConfig(configToToml(config))).toEqual(config);
  });

  it("empties a collection and fills it again, re-parsing each time", () => {
    // Sources of its own rather than the defaults': the subject is the round
    // trip through an emptied collection, and the default list is empty on
    // purpose, so borrowing it would leave nothing to empty.
    const full = configToToml({
      ...defaultConfig(),
      workspaceSources: [
        {
          type: "filesystem",
          id: "dev",
          path: "~/dev",
          min_depth: 1,
          max_depth: 2,
          kinds: ["git_repository"],
          include_hidden: false,
          exclude_names: [],
        },
        {
          type: "date",
          id: "daily",
          path: "~/daily/YYYY/MMDD",
          create_if_missing: true,
        },
      ],
    });
    const config = parseConfig(full);
    expect(config.workspaceSources.length).toBeGreaterThan(0);

    const emptied = configOntoDocument(full, {
      ...config,
      workspaceSources: [],
    });
    expect(emptied).not.toContain("[[workspace_sources]]");
    expect(parseConfig(emptied).workspaceSources).toEqual([]);
    // Emptying one collection leaves the other alone.
    expect(parseConfig(emptied).agentProfiles).toEqual(config.agentProfiles);

    const refilled = configOntoDocument(emptied, {
      ...parseConfig(emptied),
      workspaceSources: config.workspaceSources,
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
      "version = 1",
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
    expect(parsed.agentProfiles[0]?.kind).toBe("cursor");
    expect(parsed.agentProfiles[0]?.command).toBe("cursor-agent");
  });

  /** A command written down wins over the kind's default, as for any kind. */
  it("lets a cursor profile name its own command", () => {
    const source = [
      "version = 1",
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
    expect(parseConfig(source).agentProfiles[0]?.command).toBe(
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
      "version = 1",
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
    expect(parsed.agentProfiles[0]?.kind).toBe("custom");
    expect(parsed.agentProfiles[0]?.command).toBe("cursor-agent");
  });

  // statiolake/project-items#337: nothing chooses a terminal or a GUI.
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
      profilePresentation(parseConfig(source).agentProfiles[0]!);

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
      expect(config.agentProfiles).toHaveLength(1);
      expect(config.agentProfiles[0]).toMatchObject({
        id: "antigravity",
        kind: "acp",
        command: "agy",
        args: ["acp"],
      });
      expect(profilePresentation(config.agentProfiles[0]!)).toBe("gui");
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
        "agent_profiles.0.presentation",
      );
      expect(refusalOf(source)?.hint).toBe(
        "agent_profiles.0.presentation は使われなくなりました。エージェントは、種類が GUI を持つかぎり GUI で起動します (`custom` だけがターミナルです)。プロファイルごとに表示を選ぶ設定はありません。このキーは削除してください。",
      );
    });

    it("refuses [agents] default_presentation as a retired key, saying to delete it", () => {
      const source = `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\ndefault_presentation = "gui"\n`;
      expect(codeOf(() => parseConfig(source))).toBe("retired_key");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agents.default_presentation",
      );
      expect(refusalOf(source)?.hint).toBe(
        "agents.default_presentation は使われなくなりました。エージェントは、種類が GUI を持つかぎり GUI で起動します (`custom` だけがターミナルです)。既定の表示を選ぶ設定はありません。このキーは削除してください。",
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
      "version = 1",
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
      agentProfiles: config.agentProfiles.map((profile) =>
        profile.id === "claude"
          ? { ...profile, kind: "custom" as const, command: "my-agent" }
          : profile,
      ),
    });
    const reparsed = parseConfig(saved);
    expect(reparsed.agentProfiles.map((profile) => profile.kind)).toEqual([
      "codex",
      "custom",
    ]);
    expect(reparsed.agentProfiles[1].command).toBe("my-agent");
  });

  /**
   * A hand-written file spells a profile without `[agent_profiles.env]` — it
   * has no variables, so why write the heading? A save gives every profile an
   * `env` table, and that table has to land inside the block it belongs to,
   * spelled the way TOML spells "this element's": `[agent_profiles.env]`
   * directly under its own `[[agent_profiles]]`. It used to be written at the
   * end of the file as `[agent_profiles.0.env]`, which is a key named `0`, and
   * the next read refused the whole file.
   */
  it("saves every field of hand-written profiles that have no env table", () => {
    const source = [
      "version = 1",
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
        id: "codex",
        display_name: "Codex, edited",
        kind: "claude" as const,
        command: "/opt/example/claude",
        args: ["--verbose", "--model", "example"],
        env: { EXAMPLE_VALUE: "dummy", OTHER: "2" },
      },
      {
        id: "claude",
        display_name: "Claude",
        kind: "custom" as const,
        command: "my-agent",
        args: [],
        env: { ONLY_THE_SECOND: "yes" },
      },
    ];
    const saved = configOntoDocument(source, {
      ...config,
      agentProfiles: edited,
    });
    expect(saved).not.toMatch(/agent_profiles\.\d/u);
    const reparsed = parseConfig(saved);
    expect(reparsed.agentProfiles).toEqual(edited);
    expect(reparsed.scratch.daily).toBe("~/work/YYYYMMDD");
    expect(saved).toContain("# mine");
    // Saving what was just read changes nothing.
    expect(configOntoDocument(saved, reparsed)).toBe(saved);
  });

  it("saves a document it did not change back byte for byte", () => {
    const full = configToToml(defaultConfig());
    expect(configOntoDocument(full, parseConfig(full))).toBe(full);
  });

  it("empties every collection at once and still re-parses", () => {
    const full = configToToml(defaultConfig());
    const emptied = configOntoDocument(full, {
      ...parseConfig(full),
      workspaceSources: [],
      agentProfiles: [],
    });
    const reparsed = parseConfig(emptied);
    expect(reparsed.workspaceSources).toEqual([]);
    expect(reparsed.agentProfiles).toEqual([]);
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
      "version = 1",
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
      agentActions: config.agentActions.map((action) =>
        action.id === "mine" ? { ...action, id: "renamed" } : action,
      ),
    });
    expect(
      parseConfig(written).agentActions.map((action) => action.id),
    ).toEqual(
      config.agentActions.map((action) =>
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
      "version = 1",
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
      agentActions: config.agentActions.filter(
        (action) => action.id !== "gone",
      ),
    });
    expect(written).toContain("# my configuration");
    expect(written).toContain("# I like it large");
    expect(written).toContain("terminal_font_size = 19");
    expect(written).not.toContain("[agent_actions.issue.gone]");
    expect(parseConfig(written).appearance.terminalFontSize).toBe(19);
  });

  /**
   * Ids DevHub generates are UUIDs now, but an id is opaque either way: a file
   * that spells one as a slug somebody typed is a file that keeps spelling it
   * that way, because nothing reads meaning out of it any more.
   */
  it("round trips a file whose action ids are hand-written slugs", () => {
    const source = [
      "version = 1",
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
    expect(parseConfig(written).agentActions).toEqual(config.agentActions);
    expect(written).toContain("[agent_actions.issue.implement]");
    expect(written).toContain("[agent_actions.issue.review]");
  });
});

describe("store", () => {
  let directory: string;
  let path: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config");
    path = join(directory, "settings.toml");
    paths = { file: path };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("writes the defaults when there is no file yet", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(loaded.config).toEqual(defaultConfig());
    expect(parseConfig(await readFile(path, "utf8"))).toEqual(defaultConfig());
  });

  it("reports an unchanged file without re-adopting it", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    const outcome = await store.reload();
    expect(outcome.kind).toBe("unchanged");
  });

  it("adopts an external edit and reports it applied", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    await writeFile(
      path,
      "version = 1\n[appearance]\nterminal_font_size = 15\n",
    );
    const outcome = await store.reload();
    expect(outcome.kind).toBe("applied");
    if (outcome.kind !== "applied") return;
    expect(outcome.loaded.config.appearance.terminalFontSize).toBe(15);
  });

  describe("a key the file gives as plain text, through the Settings window", () => {
    const FILE = [
      "version = 1",
      "[orchestrator]",
      'env = { GH_TOKEN = "ghp-orchestrator" }',
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      'args = ["--api-key", "sk-arg", "-m", "o3"]',
      'env = { OPENAI_API_KEY = "sk-env" }',
      "",
    ].join("\n");
    const VALUES = ["ghp-orchestrator", "sk-arg", "sk-env"];

    async function loadedMasked() {
      await writeFile(path, FILE);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const shown = maskConfig(loaded.config);
      for (const value of VALUES)
        expect(JSON.stringify(shown)).not.toContain(value);
      return { store, loaded, shown };
    }

    it("is kept as written when the page sends its mark back", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const saved = await store.save(loaded.revision, {
        ...shown,
        appearance: { ...shown.appearance, terminalFontSize: 15 },
      });
      expect(saved.config.appearance.terminalFontSize).toBe(15);
      expect(saved.config.agentProfiles[0]?.env).toEqual({
        OPENAI_API_KEY: "sk-env",
      });
      expect(saved.config.agentProfiles[0]?.args).toEqual([
        "--api-key",
        "sk-arg",
        "-m",
        "o3",
      ]);
      expect(saved.config.orchestrator.env).toEqual({
        GH_TOKEN: "ghp-orchestrator",
      });
      const text = await readFile(path, "utf8");
      expect(text).not.toContain(PLAINTEXT_KEPT);
      for (const value of VALUES) expect(text).toContain(value);
    });

    it("is refused when the page puts a value in place of the mark, in env, in args or in the orchestrator's env", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const profile = shown.agentProfiles[0]!;
      const attempts: Config[] = [
        {
          ...shown,
          agentProfiles: [
            { ...profile, env: { OPENAI_API_KEY: "sk-typed-in" } },
          ],
        },
        {
          ...shown,
          agentProfiles: [
            { ...profile, args: ["--api-key", "sk-typed-in", "-m", "o3"] },
          ],
        },
        {
          ...shown,
          orchestrator: { ...shown.orchestrator, env: { GH_TOKEN: "ghp-new" } },
        },
        {
          ...shown,
          orchestrator: {
            ...shown.orchestrator,
            env: { GH_TOKEN: PLAINTEXT_KEPT, OTHER_TOKEN: "x" },
          },
        },
      ];
      for (const changed of attempts)
        await expect(
          store.save(loaded.revision, changed),
        ).rejects.toMatchObject({ code: "plaintext_secret" });
    });

    it("is refused when the mark has no key of the file to come back to, under any name", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const profile = shown.agentProfiles[0]!;
      const attempts: Config[] = [
        // Renamed: the file has no OPENAI_KEY.
        {
          ...shown,
          agentProfiles: [{ ...profile, env: { OPENAI_KEY: PLAINTEXT_KEPT } }],
        },
        // Under a name that is no key's: never written down.
        {
          ...shown,
          agentProfiles: [{ ...profile, env: { NOTE: PLAINTEXT_KEPT } }],
        },
        // Another profile: the file has no key of its.
        {
          ...shown,
          agentProfiles: [{ ...profile, id: "codex-2" }],
        },
        // The flag moved to one the file does not give.
        {
          ...shown,
          agentProfiles: [
            { ...profile, args: ["--token", PLAINTEXT_KEPT, "-m", "o3"] },
          ],
        },
      ];
      for (const changed of attempts)
        await expect(
          store.save(loaded.revision, changed),
        ).rejects.toMatchObject({ code: "plaintext_secret" });
      expect(await readFile(path, "utf8")).toBe(FILE);
    });

    it("is refused when an argument keeps its flag and changes its value", async () => {
      const { store, loaded } = await loadedMasked();
      const profile = loaded.config.agentProfiles[0]!;
      await expect(
        store.save(loaded.revision, {
          ...loaded.config,
          agentProfiles: [
            { ...profile, args: ["--api-key=sk-other", "-m", "o3"] },
          ],
        }),
      ).rejects.toMatchObject({ code: "plaintext_secret" });
      // The same flag and value, spelt joined: the same key, kept.
      const saved = await store.save(loaded.revision, {
        ...loaded.config,
        agentProfiles: [{ ...profile, args: ["--api-key=sk-arg", "-m", "o3"] }],
      });
      expect(saved.config.agentProfiles[0]?.args[0]).toBe("--api-key=sk-arg");
    });
  });

  describe("a profile under the orchestrator's own id", () => {
    const MINE = [
      "version = 1",
      "[[agent_profiles]]",
      `id = "${ORCHESTRATOR_LAUNCH_ID}"`,
      'display_name = "Mine"',
      'kind = "codex"',
      "",
    ].join("\n");

    it("is refused when a save would add it", async () => {
      await writeFile(path, "version = 1\n");
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const [made] = parseConfig(MINE).agentProfiles;
      await expect(
        store.save(loaded.revision, {
          ...loaded.config,
          agentProfiles: [made!],
        }),
      ).rejects.toMatchObject({
        code: "reserved_profile_id",
        diagnostic: { path: "agent_profiles[0].id" },
      });
      expect(await readFile(path, "utf8")).toBe("version = 1\n");
    });

    it("the file already has does not stop a save of anything else, nor its rename", async () => {
      await writeFile(path, MINE);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const saved = await store.save(loaded.revision, {
        ...loaded.config,
        appearance: { ...loaded.config.appearance, terminalFontSize: 15 },
      });
      expect(saved.config.appearance.terminalFontSize).toBe(15);
      expect(saved.config.agentProfiles[0]?.id).toBe(ORCHESTRATOR_LAUNCH_ID);
      const renamed = await store.save(saved.revision, {
        ...saved.config,
        agentProfiles: [{ ...saved.config.agentProfiles[0]!, id: "mine" }],
      });
      expect(renamed.config.agentProfiles[0]?.id).toBe("mine");
    });
  });

  describe("the mark, between profiles and within one", () => {
    const TWO = [
      "version = 1",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      'args = ["--token", "tk-1", "-x", "--token=tk-2"]',
      'env = { OPENAI_API_KEY = "sk-codex" }',
      "[[agent_profiles]]",
      'id = "codex-2"',
      'display_name = "Codex two"',
      'kind = "codex"',
      'env = { OPENAI_API_KEY = "sk-codex-2", OPENAI_BASE_URL = "https://b.test" }',
      "[[agent_profiles]]",
      'id = "plain"',
      'display_name = "Plain"',
      'kind = "codex"',
      "",
    ].join("\n");

    async function shownTwo() {
      await writeFile(path, TWO);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      return { store, loaded, shown: maskConfig(loaded.config) };
    }

    it("is refused copied to a profile of the file that has no key under that name", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      await expect(
        store.save(loaded.revision, {
          ...shown,
          agentProfiles: [
            codex!,
            two!,
            { ...plain!, env: { OPENAI_API_KEY: PLAINTEXT_KEPT } },
          ],
        }),
      ).rejects.toMatchObject({
        code: "plaintext_secret",
        diagnostic: { path: "agent_profiles[2].env.OPENAI_API_KEY" },
      });
      expect(await readFile(path, "utf8")).toBe(TWO);
    });

    it("comes back as the file's value of the id it is under: ids swapped move no key between them", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      const saved = await store.save(loaded.revision, {
        ...shown,
        agentProfiles: [
          { ...two!, id: "codex", args: [] },
          { ...codex!, id: "codex-2", args: [] },
          plain!,
        ],
      });
      const byId = new Map(
        saved.config.agentProfiles.map((profile) => [profile.id, profile.env]),
      );
      expect(byId.get("codex")?.["OPENAI_API_KEY"]).toBe("sk-codex");
      expect(byId.get("codex-2")?.["OPENAI_API_KEY"]).toBe("sk-codex-2");
    });

    it("of a flag given twice comes back in the file's order, wherever the other arguments go", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      expect(codex!.args).toEqual([
        "--token",
        PLAINTEXT_KEPT,
        "-x",
        `--token=${PLAINTEXT_KEPT}`,
      ]);
      const saved = await store.save(loaded.revision, {
        ...shown,
        agentProfiles: [
          {
            ...codex!,
            args: [
              "-x",
              "--token",
              PLAINTEXT_KEPT,
              `--token=${PLAINTEXT_KEPT}`,
            ],
          },
          two!,
          plain!,
        ],
      });
      expect(saved.config.agentProfiles[0]?.args).toEqual([
        "-x",
        "--token",
        "tk-1",
        "--token=tk-2",
      ]);
    });

    it("is the mark only whole: a value with its words inside, under no key's name, is a value", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      const saved = await store.save(loaded.revision, {
        ...shown,
        agentProfiles: [
          codex!,
          two!,
          { ...plain!, env: { NOTE: `see ${PLAINTEXT_KEPT} below` } },
        ],
      });
      expect(saved.config.agentProfiles[2]?.env).toEqual({
        NOTE: `see ${PLAINTEXT_KEPT} below`,
      });
    });

    it("given by the file itself as a value is said as that, and nothing is saved until the file says otherwise", async () => {
      const file = [
        "version = 1",
        "[[agent_profiles]]",
        'id = "codex"',
        'display_name = "Codex"',
        'kind = "codex"',
        `env = { NOTE = "${PLAINTEXT_KEPT}" }`,
        "",
      ].join("\n");
      await writeFile(path, file);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const shown = maskConfig(loaded.config);
      await expect(
        store.save(loaded.revision, {
          ...shown,
          appearance: { ...shown.appearance, terminalFontSize: 15 },
        }),
      ).rejects.toMatchObject({
        code: "plaintext_mark_in_file",
        diagnostic: { path: "agent_profiles[0].env.NOTE" },
      });
      expect(await readFile(path, "utf8")).toBe(file);
    });
  });

  it("saves other settings over a profile the file already gives a key in plain text, and adds no new one", async () => {
    await writeFile(
      path,
      [
        "version = 1",
        "[[agent_profiles]]",
        'id = "codex"',
        'display_name = "Codex"',
        'kind = "codex"',
        'env = { OPENAI_API_KEY = "sk-old" }',
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const resized = {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminalFontSize: 15 },
    };
    const saved = await store.save(loaded.revision, resized);
    expect(saved.config.appearance.terminalFontSize).toBe(15);
    expect(saved.config.agentProfiles[0]?.env).toEqual({
      OPENAI_API_KEY: "sk-old",
    });
    const changed = {
      ...saved.config,
      agentProfiles: saved.config.agentProfiles.map((each) => ({
        ...each,
        env: { OPENAI_API_KEY: "sk-new" },
      })),
    };
    await expect(store.save(saved.revision, changed)).rejects.toMatchObject({
      code: "plaintext_secret",
    });
    const added = {
      ...saved.config,
      agentProfiles: saved.config.agentProfiles.map((each) => ({
        ...each,
        env: { ...each.env, GH_TOKEN: "ghp-x" },
      })),
    };
    await expect(store.save(saved.revision, added)).rejects.toMatchObject({
      code: "plaintext_secret",
    });
  });

  it("keeps the last good config and records the diagnostic when the file does not parse", async () => {
    const store = new ConfigStore(paths);
    const good = await store.load();
    await writeFile(path, "version = 1\n[general\n");
    await expect(store.reload()).rejects.toBeInstanceOf(ConfigError);
    expect(store.current()).toEqual(good);
    expect(store.lastDiagnostic()?.code).toBe("parse");
    // Where the parser found the heading still open: the end of the file.
    expect(store.lastDiagnostic()?.location).toEqual({ line: 3, column: 0 });
    // Never written over.
    expect(await readFile(path, "utf8")).toBe("version = 1\n[general\n");
  });

  /**
   * A broken file on the *first* read used to leave the diagnostic empty, so
   * the Settings window had nothing to show and the person was told only that
   * DevHub was unconfigured.
   */
  it("records the diagnostic when the file is already broken at load", async () => {
    await writeFile(path, "version = 1\n[general\n");
    const store = new ConfigStore(paths);
    await expect(store.load()).rejects.toBeInstanceOf(ConfigError);
    expect(store.lastDiagnostic()?.code).toBe("parse");
    expect(await readFile(path, "utf8")).toBe("version = 1\n[general\n");
  });

  it("adopts an edit with an unknown key without it, the problem kept with that revision", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    const text =
      "version = 1\nnonsense = true\n[appearance]\nterminal_font_size = 15\n";
    await writeFile(path, text);
    const outcome = await store.reload();
    expect(outcome.kind).toBe("applied");
    if (outcome.kind !== "applied") return;
    expect(outcome.loaded.config.appearance.terminalFontSize).toBe(15);
    expect(outcome.loaded.problems).toEqual([
      { code: "unknown_key", path: "nonsense" },
    ]);
    expect(store.lastDiagnostic()).toBeUndefined();
    // The watcher's next read: the same bytes, the problem still theirs.
    expect((await store.reload()).kind).toBe("unchanged");
    expect(store.current()?.problems).toHaveLength(1);
  });

  it("refuses every write while entries of the file are left out, naming the first, and leaves the file as written", async () => {
    const text =
      'version = 1\nnonsense = true\n[voice]\nmodel = "huge"\n[appearance]\nterminal_font_size = 15\n';
    await writeFile(path, text);
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(loaded.problems.map((one) => one.path)).toEqual([
      "nonsense",
      "voice.model",
    ]);
    const failure = await store
      .save(loaded.revision, {
        ...loaded.config,
        appearance: { ...loaded.config.appearance, terminalFontSize: 16 },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(ConfigError);
    expect((failure as ConfigError).diagnostic).toMatchObject({
      code: "unknown_key",
      path: "nonsense",
    });
    expect((failure as ConfigError).diagnostic.hint).toContain(
      "書くとその項目が消えます",
    );
    await expect(
      store.resetScope(loaded.revision, ["appearance"]),
    ).rejects.toBeInstanceOf(ConfigError);
    expect(() => store.checkWritable()).toThrow(ConfigError);
    expect(await readFile(path, "utf8")).toBe(text);
  });

  it("writes no defaults through a link whose target is not there", async () => {
    await symlink(join(directory, "unmounted", "settings.toml"), path);
    const store = new ConfigStore(paths);
    await expect(store.load()).rejects.toBeInstanceOf(ConfigError);
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    // Once the target is there, it is read as it is.
    await mkdir(join(directory, "unmounted"));
    await writeFile(
      join(directory, "unmounted", "settings.toml"),
      "version = 1\n[appearance]\nterminal_font_size = 15\n",
    );
    expect((await store.load()).config.appearance.terminalFontSize).toBe(15);
  });

  it("refuses a save over a file that changed underneath it", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await writeFile(
      path,
      "version = 1\n[appearance]\nterminal_font_size = 15\n",
    );
    const failure = await store.save(loaded.revision, loaded.config).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ConfigError);
    expect((failure as ConfigError).code).toBe("conflict");
  });

  it("saves over the revision it was given and returns the new one", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const next = {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminalFontSize: 16 },
    };
    const saved = await store.save(loaded.revision, next);
    expect(saved.config.appearance.terminalFontSize).toBe(16);
    // The revision names the file's bytes, so reading it fresh agrees.
    expect(saved.revision).toBe((await new ConfigStore(paths).load()).revision);
  });

  it("resets a section back to the defaults", async () => {
    await writeFile(
      path,
      ["version = 1", "", "[appearance]", "terminal_font_size = 19", ""].join(
        "\n",
      ),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const reset = await store.resetScope(loaded.revision, ["appearance"]);
    expect(reset.config.appearance).toEqual(defaultConfig().appearance);
    // The default is spelled out in the file, not left as an absence: the file
    // states the whole configuration, and what has gone is the 19.
    expect(await readFile(path, "utf8")).not.toContain("= 19");
  });

  it("leaves the sections a reset does not name alone", async () => {
    await writeFile(
      path,
      [
        "version = 1",
        "",
        "[appearance]",
        "terminal_font_size = 19",
        "",
        "[runtimes]",
        'shell = "/bin/bash"',
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const reset = await store.resetScope(loaded.revision, ["appearance"]);
    expect(reset.config.appearance).toEqual(defaultConfig().appearance);
    expect(reset.config.runtimes.shell).toBe("/bin/bash");
  });
});

describe("saving over a hand-written file", () => {
  let directory: string;
  let path: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config-roundtrip");
    path = join(directory, "settings.toml");
    paths = { file: path };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("keeps the comments, grouping and order the person wrote", async () => {
    const handWritten = [
      "# My DevHub config. Do not reformat.",
      "version = 1",
      "",
      "# Small on this display.",
      "[appearance]",
      "terminal_font_size = 13",
      'terminal_font_family = "SF Mono"',
      "",
      "[runtimes]",
      'shell = "/bin/zsh"   # not fish, on purpose',
      "",
    ].join("\n");
    await writeFile(path, handWritten, { mode: 0o600 });

    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await store.save(loaded.revision, {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminalFontSize: 15 },
    });

    const saved = await readFile(path, "utf8");
    expect(saved).toContain("# My DevHub config. Do not reformat.");
    expect(saved).toContain("# Small on this display.");
    expect(saved).toContain("# not fish, on purpose");
    expect(saved).toContain("terminal_font_size = 15");
    expect(saved).toContain('terminal_font_family = "SF Mono"');

    // Every line the person wrote is still there, in the order they wrote it,
    // byte for byte apart from the one value that changed.
    const lines = saved.split("\n");
    const written = handWritten
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) =>
        line.replace("terminal_font_size = 13", "terminal_font_size = 15"),
      )
      // The version is the other line a save is allowed to change: a file of
      // an older version number is read as the current shape and written
      // forward as the current version.
      .map((line) =>
        line === "version = 1"
          ? `version = ${String(CONFIG_SCHEMA_VERSION)}`
          : line,
      );
    const positions = written.map((line) => lines.indexOf(line));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));

    // A section the file left implicit is written out, because a save states
    // the whole config — the same as the Rust's document merge. What it never
    // does is rewrite what was already there.
    expect(saved).toContain('theme = "light:DevHub Light,dark:DevHub Dark"');
    expect(parseConfig(saved).appearance.terminalFontSize).toBe(15);
  });

  it("saves every font family spelling and keeps the comments around it", async () => {
    const handWritten = [
      "# My DevHub config. Do not reformat.",
      "version = 1",
      "",
      "[appearance]",
      'terminal_font_family = "ui-monospace"',
      "",
    ].join("\n");

    for (const family of [
      "SF Mono",
      "Menlo",
      "JetBrains Mono, Menlo, monospace",
      '"Fira Code"',
    ]) {
      await writeFile(path, handWritten, { mode: 0o600 });
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const saved = await store.save(loaded.revision, {
        ...loaded.config,
        appearance: {
          ...loaded.config.appearance,
          terminalFontFamily: family,
        },
      });

      expect(saved.config.appearance.terminalFontFamily).toBe(family);
      const text = await readFile(path, "utf8");
      expect(text).toContain("# My DevHub config. Do not reformat.");
      // Read back through the parser rather than matched as text: a quoted
      // name only survives if the escaping and the parsing agree.
      expect(parseConfig(text).appearance.terminalFontFamily).toBe(family);
    }
  });
});

describe("the keyboard, as the file spells it", () => {
  it("has no bindings of the person's by default", () => {
    // The person's entries over DevHub's defaults, not the whole table: a
    // file that stated every binding would delete whatever DevHub adds next.
    expect(defaultConfig().keybindings).toEqual([]);
    expect(configToToml(defaultConfig())).not.toContain("keybindings");
  });

  it("reads [[keybindings]] entries: keys, in (one place or a list), command, args", () => {
    const config = parseConfig(`
version = 1

[[keybindings]]
keys = "<D-q>N"
in = "global"
command = "previous_workspace"

[[keybindings]]
keys = ">"
in = ["visual"]
command = "keys"
args = [">gv"]

[[keybindings]]
keys = "<D-q>g"
in = "global"
command = ""
`);
    // Stored exactly as the file spells it.
    expect(config.keybindings).toEqual([
      {
        keys: "<D-q>N",
        in: ["global"],
        command: "previous_workspace",
        args: [],
      },
      { keys: ">", in: ["visual"], command: "keys", args: [">gv"] },
      { keys: "<D-q>g", in: ["global"], command: "", args: [] },
    ]);
  });

  it("survives a round trip through the document", () => {
    const config = parseConfig(`
version = 1

[[keybindings]]
keys = "Y"
in = ["normal", "visual"]
command = "user:copyPath"
args = ["line"]
`);
    expect(parseConfig(configToToml(config)).keybindings).toEqual(
      config.keybindings,
    );
  });

  it("keeps the file the person wrote when only a binding changed", () => {
    const source = `# mine
version = 1

[[keybindings]]
keys = "<D-q><D-j>"
in = "global"
command = "next_tab"
`;
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      keybindings: [{ ...config.keybindings[0], command: "previous_tab" }],
    });
    expect(written).toContain("# mine");
    expect(written).toContain("previous_tab");
  });

  it("says where show_review went: the Review extension's page command", () => {
    expect(
      refusalOf(
        `version = 1\n[[keybindings]]\nkeys = "<D-q><D-r>"\nin = "global"\ncommand = "show_review"\n`,
      ),
    ).toMatchObject({
      code: "unknown_command",
      hint: expect.stringMatching(
        /show_review went with DevHub's own レビュー tab: .*show_page:statiolake\/review-relay/u,
      ) as unknown,
    });
  });

  it("says where the Review tab's texts went: the extension's settings", () => {
    for (const name of [
      "review_comment",
      "review_submitted",
      "review_question",
    ]) {
      expect(
        refusalOf(`version = 1\n[orchestrator.texts]\n${name} = "x"\n`),
      ).toMatchObject({
        code: "invalid_orchestrator_text",
        path: `orchestrator.texts.${name}`,
        hint: expect.stringMatching(
          new RegExp(
            `^${name} は Review 拡張機能の設定になりました \\(statiolake/review-relay\\): editor-settings.toml に \\[review\\] ${name}`,
            "u",
          ),
        ) as unknown,
      });
    }
  });

  const entry = (keys: string, place: string, command: string) =>
    `version = 1\n[[keybindings]]\nkeys = ${JSON.stringify(keys)}\nin = ${JSON.stringify(place)}\ncommand = ${JSON.stringify(command)}\n`;

  it("refuses a command id nobody has, naming it", () => {
    expect(refusalOf(entry("<D-q>g", "global", "teleport"))).toMatchObject({
      code: "unknown_command",
      path: "keybindings[0].command",
      hint: expect.stringContaining("teleport is no command") as unknown,
    });
  });

  it("refuses a key that is not one, and a place that is not one", () => {
    expect(refusalOf(entry("<D-q><Ecs>", "global", "next_tab"))).toMatchObject({
      code: "invalid_keybinding",
      path: "keybindings[0].keys",
    });
    expect(refusalOf(entry("<D-q>g", "everywhere", "next_tab"))).toMatchObject({
      code: "invalid_keybinding",
      path: "keybindings[0].in",
    });
  });

  it("refuses an Editor command bound outside the Editor's modes", () => {
    expect(
      refusalOf(entry("<D-q>g", "global", "action:diagnosticFloat")),
    ).toMatchObject({ code: "invalid_keybinding", path: "keybindings[0].in" });
  });

  it("refuses two of the person's own on the same keys in one place: a key does one thing", () => {
    expect(
      codeOf(() =>
        parseConfig(
          `version = 1\n[[keybindings]]\nkeys = "<D-q><lt>"\nin = "global"\ncommand = "previous_tab"\n[[keybindings]]\nkeys = "<D-q><lt>"\nin = "global"\ncommand = "next_tab"\n`,
        ),
      ),
    ).toBe("duplicate_identity");
  });

  it("refuses a binding that is a prefix of another, so one could never run", () => {
    expect(refusalOf(entry("<D-q>", "global", "next_tab"))).toMatchObject({
      code: "invalid_keybinding",
      hint: expect.stringContaining("prefix") as unknown,
    });
  });

  it("refuses a value of the wrong type", () => {
    expect(
      codeOf(() =>
        parseConfig(
          `version = 1\n[[keybindings]]\nkeys = 3\nin = "global"\ncommand = "next_tab"\n`,
        ),
      ),
    ).toBe("invalid_type");
  });

  it("refuses an unknown key in an entry, like everywhere else", () => {
    expect(
      codeOf(() =>
        parseConfig(
          `version = 1\n[[keybindings]]\nkeys = "<D-q>g"\nin = "global"\ncommand = "next_tab"\nwhen = "x"\n`,
        ),
      ),
    ).toBe("unknown_key");
  });

  it("refuses the old [keybindings] prefix and chords, saying how to write them now", () => {
    for (const text of [
      `version = 1\n[keybindings]\nprefix = "Cmd+q"\n`,
      `version = 1\n[keybindings.chords]\ng = "next_tab"\n`,
    ]) {
      expect(refusalOf(text)?.hint, text).toMatch(/\[\[keybindings\]\]/u);
    }
  });
});

/** A person adds bindings by hand to the file DevHub wrote. */
describe("bindings appended by hand", () => {
  let directory: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config-keybindings");
    paths = { file: join(directory, "settings.toml") };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("are taken from the end of the file DevHub just wrote", async () => {
    const store = new ConfigStore(paths);
    const first = await store.load();
    await store.save(first.revision, defaultConfig());
    const written = await readFile(paths.file, "utf8");
    await writeFile(
      paths.file,
      `${written}\n[[keybindings]]\nkeys = "<D-q>N"\nin = "global"\ncommand = "previous_workspace"\n`,
    );
    const reloaded = await new ConfigStore(paths).load();
    expect(reloaded.config.keybindings).toEqual([
      {
        keys: "<D-q>N",
        in: ["global"],
        command: "previous_workspace",
        args: [],
      },
    ]);
  });
});

describe("where new projects go, as [projects] directory says", () => {
  const projectsSetting = (line: string): string =>
    ["version = 1", "", "[projects]", line, ""].join("\n");

  it("is unset when the file does not mention it", () => {
    expect(parseConfig(MINIMAL).projects).toEqual({ directory: undefined });
    // And an unset value writes no table back, so the file stays as it was.
    expect(configToToml(defaultConfig())).not.toContain("[projects]");
  });

  it("reads an absolute path, ~/ and ~ as written, and writes them back", () => {
    for (const directory of ["/srv/code", "~/dev/new", "~"]) {
      const config = parseConfig(projectsSetting(`directory = "${directory}"`));
      expect(config.projects).toEqual({ directory });
      expect(parseConfig(configToToml(config))).toEqual(config);
    }
  });

  it("takes no date tokens: a token-looking folder is a folder name", () => {
    expect(
      parseConfig(projectsSetting('directory = "~/dev/YYYY"')).projects,
    ).toEqual({ directory: "~/dev/YYYY" });
  });

  it("refuses an empty or relative value, naming the key", () => {
    for (const directory of ["", "dev/new", "./dev", "~user/dev"]) {
      const source = projectsSetting(`directory = "${directory}"`);
      expect(
        codeOf(() => parseConfig(source)),
        directory,
      ).toBe("invalid_project_directory");
      expect(
        pathOf(() => parseConfig(source)),
        directory,
      ).toBe("projects.directory");
    }
  });

  it("refuses a value that is not a string, and a key it does not know", () => {
    expect(codeOf(() => parseConfig(projectsSetting("directory = 3")))).toBe(
      "invalid_type",
    );
    expect(
      codeOf(() => parseConfig(projectsSetting('clone_into = "~/dev"'))),
    ).toBe("unknown_key");
  });

  it("drops the table when a save unsets it", () => {
    const written = projectsSetting('directory = "~/dev/new"');
    const unset = configOntoDocument(written, {
      ...parseConfig(written),
      projects: { directory: undefined },
    });
    expect(unset).not.toContain("directory");
    expect(parseConfig(unset).projects).toEqual({ directory: undefined });
  });
});

describe("the colour theme, as [appearance] theme and [themes.*] say", () => {
  const version = `version = ${String(CONFIG_SCHEMA_VERSION)}`;
  const palette = Array.from(
    { length: 16 },
    (_, i) => `"#${(i * 16).toString(16).padStart(2, "0").repeat(3)}"`,
  ).join(", ");

  it("is DevHub's own pair when the file says nothing", () => {
    const config = parseConfig(`${version}\n`);
    expect(config.appearance.theme).toBe("light:DevHub Light,dark:DevHub Dark");
    expect(themeSelectionOf(config)).toEqual({
      light: "DevHub Light",
      dark: "DevHub Dark",
    });
    expect(config.themes).toEqual([]);
  });

  it("reads one name, or a light/dark pair, and writes it back as written", () => {
    const one = parseConfig(`${version}\n[appearance]\ntheme = "Nord"\n`);
    expect(themeSelectionOf(one)).toEqual({ light: "Nord", dark: "Nord" });
    const pair = parseConfig(
      `${version}\n[appearance]\ntheme = "dark: Catppuccin Mocha , light:Catppuccin Latte"\n`,
    );
    expect(themeSelectionOf(pair)).toEqual({
      light: "Catppuccin Latte",
      dark: "Catppuccin Mocha",
    });
    expect(configToToml(pair)).toContain(
      'theme = "dark: Catppuccin Mocha , light:Catppuccin Latte"',
    );
  });

  it("refuses a theme value it cannot read, at its key", () => {
    for (const value of [
      "",
      "light:Nord",
      "light:A,light:B",
      "light:A,dusk:B",
    ]) {
      const source = `${version}\n[appearance]\ntheme = "${value}"\n`;
      expect(codeOf(() => parseConfig(source))).toBe("invalid_theme");
      expect(pathOf(() => parseConfig(source))).toBe("appearance.theme");
    }
  });

  it("reads a custom theme, fills what it leaves out where it is used, and writes back only what it said", () => {
    const source = [
      version,
      "[appearance]",
      'theme = "Mine"',
      "",
      '[themes."Mine"]',
      'background = "#101010"',
      'foreground = "#EEE"',
      `palette = [${palette}]`,
      "",
    ].join("\n");
    const config = parseConfig(source);
    expect(config.themes).toEqual([
      {
        name: "Mine",
        background: "#101010",
        foreground: "#EEE",
        palette: expect.any(Array) as unknown,
      },
    ]);
    const [mine] = customThemesOf(config);
    expect(mine?.foreground).toBe("#eeeeee");
    expect(mine?.cursor).toBe("#eeeeee");
    expect(mine?.cursorText).toBe("#101010");
    expect(mine?.selectionBackground).toMatch(/^#[0-9a-f]{6}$/);
    const saved = configToToml(config);
    expect(saved).toContain("[themes.Mine]");
    expect(saved).not.toContain("cursor_text");
    expect(parseConfig(saved).themes).toEqual(config.themes);
    const over = configOntoDocument(source, config);
    expect(over).toContain(
      '[themes."Mine"]\nbackground = "#101010"\nforeground = "#EEE"',
    );
    expect(parseConfig(over).themes).toEqual(config.themes);
  });

  it("refuses a custom theme's retired Neovim colorscheme and plugin, by name", () => {
    const source = [
      version,
      '[themes."Min Dark"]',
      'background = "#1f1f1f"',
      'foreground = "#bbbbbb"',
      `palette = [${palette}]`,
      'neovim_colorscheme = "min-dark"',
      'neovim_plugin = "statiolake/min-theme.nvim"',
      "",
    ].join("\n");
    // Both at once, so one edit clears them.
    expect(refusalOf(source)).toMatchObject({
      code: "retired_key",
      path: 'themes."Min Dark".neovim_colorscheme',
      hint: expect.stringMatching(
        /^themes\."Min Dark"\.neovim_colorscheme は使われなくなりました。DevHub はもう Neovim を描かないので.*このキーは削除してください。themes\."Min Dark"\.neovim_plugin は使われなくなりました。/u,
      ),
    });
  });

  it("refuses a custom theme's bad field by its path", () => {
    const theme = (lines: string[]) =>
      [version, '[themes."Mine"]', ...lines, ""].join("\n");
    const cases: [string[], string, string][] = [
      [
        [`foreground = "#fff"`, `palette = [${palette}]`],
        "missing_required_field",
        "themes.Mine.background",
      ],
      [
        [
          `background = "black"`,
          `foreground = "#fff"`,
          `palette = [${palette}]`,
        ],
        "invalid_theme",
        "themes.Mine.background",
      ],
      [
        [`background = "#000"`, `foreground = "#fff"`, `palette = ["#000"]`],
        "invalid_theme",
        "themes.Mine.palette",
      ],
      [
        [
          `background = "#000"`,
          `foreground = "#fff"`,
          `palette = [${palette.replace('"#000000"', '"red"')}]`,
        ],
        "invalid_theme",
        "themes.Mine.palette[0]",
      ],
      [
        [
          `background = "#000"`,
          `foreground = "#fff"`,
          `palette = [${palette}]`,
          `bold = "#fff"`,
        ],
        "unknown_key",
        "themes.Mine.bold",
      ],
    ];
    for (const [lines, code, path] of cases) {
      expect(codeOf(() => parseConfig(theme(lines)))).toBe(code);
      expect(pathOf(() => parseConfig(theme(lines)))).toBe(path);
    }
  });

  it("refuses a file that still names the VS Code theme keys, saying what replaced them", () => {
    for (const line of [
      'theme_dark = "Dark 2026"',
      'theme_light = "Light 2026"',
      'terminal_theme = "vscode"',
    ])
      expect(refusalOf(`${version}\n[appearance]\n${line}\n`)).toMatchObject({
        code: "retired_key",
        path: `appearance.${line.split(" ")[0] ?? ""}`,
        hint: expect.stringContaining("[themes.<name>]"),
      });
  });
});

describe("the model, effort and mode new sessions start on, as [agents.claude] and [agents.codex] say", () => {
  const source = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n${lines}\n`;

  it("names a concrete model and effort for each CLI when the file does not say", () => {
    const { agents } = parseConfig(source(""));
    for (const cli of ["claude", "codex"] as const) {
      expect(agents[cli].model).not.toBe("");
      expect(agents[cli].effort).not.toBe("");
      // Both CLIs start in their Auto mode unless told otherwise.
      expect(agents[cli].mode).toBe("auto");
    }
  });

  it("reads each key, the other keeping its default, and writes them back as read", () => {
    const text = source(
      '[agents.claude]\neffort = "max"\n[agents.codex]\nmodel = "gpt-x"',
    );
    const config = parseConfig(text);
    expect(config.agents.claude).toEqual({
      model: defaultConfig().agents.claude.model,
      effort: "max",
      mode: "auto",
    });
    expect(config.agents.codex.model).toBe("gpt-x");
    const saved = configOntoDocument(text, {
      ...config,
      agents: {
        ...config.agents,
        claude: { model: "haiku", effort: "low", mode: "acceptEdits" },
        codex: { ...config.agents.codex, mode: "read-only" },
      },
    });
    expect(parseConfig(saved).agents.claude).toEqual({
      model: "haiku",
      effort: "low",
      mode: "acceptEdits",
    });
    expect(parseConfig(saved).agents.codex.mode).toBe("read-only");
    expect(parseConfig(saved).agents.codex.model).toBe("gpt-x");
  });

  it("refuses an effort Claude does not take and a model that is not one word, naming the key", () => {
    const effort = source('[agents.claude]\neffort = "ultra"');
    expect(codeOf(() => parseConfig(effort))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(effort))).toBe("agents.claude.effort");
    const model = source('[agents.codex]\nmodel = "two words"');
    expect(codeOf(() => parseConfig(model))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(model))).toBe("agents.codex.model");
  });

  it("refuses a mode the CLI does not have, naming the key", () => {
    // Codex's modes are its own: Claude's names are not among them.
    const codex = source('[agents.codex]\nmode = "acceptEdits"');
    expect(codeOf(() => parseConfig(codex))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(codex))).toBe("agents.codex.mode");
    const claude = source('[agents.claude]\nmode = "full-access"');
    expect(pathOf(() => parseConfig(claude))).toBe("agents.claude.mode");
  });

  it("refuses a key it does not know", () => {
    const text = source('[agents.claude]\nmodle = "opus"');
    expect(codeOf(() => parseConfig(text))).toBe("unknown_key");
    expect(pathOf(() => parseConfig(text))).toBe("agents.claude.modle");
  });
});

describe("going on after a usage limit, as [agents] says", () => {
  const withAgents = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\n${lines}\n`;

  it("is on, with 続けて, when the file does not say", () => {
    const { agents } = parseConfig(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n`,
    );
    expect(agents.resume_after_limit).toBe(true);
    expect(agents.resume_after_limit_message).toBe("続けて");
    expect(defaultConfig().agents.resume_after_limit_message).toBe("続けて");
  });

  it("auto-compacts by default, also for a file without the keys, and keeps an explicit false", () => {
    const bare = parseConfig(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\n`,
    ).agents;
    expect(bare.auto_compact_before_cache_expiry).toBe(true);
    expect(bare.auto_compact_min_tokens).toBe(100_000);
    expect(bare.auto_compact_lead_seconds).toBe(60);
    const off = parseConfig(
      withAgents(
        "auto_compact_before_cache_expiry = false\nauto_compact_min_tokens = 5000",
      ),
    ).agents;
    expect(off.auto_compact_before_cache_expiry).toBe(false);
    expect(off.auto_compact_min_tokens).toBe(5000);
  });

  it("reads both keys, and writes them back as read", () => {
    const source = withAgents(
      'resume_after_limit = false\nresume_after_limit_message = "Please go on"',
    );
    const config = parseConfig(source);
    expect(config.agents.resume_after_limit).toBe(false);
    expect(config.agents.resume_after_limit_message).toBe("Please go on");
    const saved = configOntoDocument(source, {
      ...config,
      agents: {
        ...config.agents,
        resume_after_limit_message: "続けてください",
      },
    });
    expect(parseConfig(saved).agents).toEqual({
      ...config.agents,
      resume_after_limit_message: "続けてください",
    });
  });

  it("refuses an empty message, naming the key", () => {
    for (const message of ['""', '"   "', '"a\\u0000b"']) {
      const source = withAgents(`resume_after_limit_message = ${message}`);
      expect(codeOf(() => parseConfig(source))).toBe("invalid_resume_message");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agents.resume_after_limit_message",
      );
    }
  });

  it("refuses a switch that is not true or false", () => {
    const source = withAgents('resume_after_limit = "yes"');
    expect(codeOf(() => parseConfig(source))).toBe("invalid_type");
    expect(pathOf(() => parseConfig(source))).toBe("agents.resume_after_limit");
  });
});

describe("[secrets] agent_access", () => {
  it("defaults to no grant: an Agent may not ask to hand secrets to programs until the person says", () => {
    expect(parseConfig(MINIMAL).secrets.agent_access).toEqual([]);
  });

  it("reads and writes the grants beside the browser's, each once", () => {
    const config = parseConfig(
      'version = 1\n[secrets]\nagent_access = ["secrets_for_programs", "secrets_for_programs"]\n',
    );
    expect(config.secrets.agent_access).toEqual(["secrets_for_programs"]);
    expect(configToToml(config)).toContain(
      'agent_access = [ "secrets_for_programs" ]',
    );
    expect(parseConfig(configToToml(config)).secrets).toEqual(config.secrets);
  });

  it("refuses a browser grant there, and one it does not know", () => {
    for (const grant of ["private", "fill_logins", "all"])
      expect(
        pathOf(() =>
          parseConfig(`version = 1\n[secrets]\nagent_access = ["${grant}"]\n`),
        ),
      ).toBe("secrets.agent_access");
    expect(
      codeOf(() =>
        parseConfig("version = 1\n[secrets]\nagent_access = true\n"),
      ),
    ).toBe("invalid_type");
  });
});

describe("[browser]", () => {
  it("defaults to no grant: Agents get nothing until the person says", () => {
    expect(parseConfig(MINIMAL).browser).toEqual({ agentAccess: [] });
  });

  it("reads and writes the grants, in their own order, each once", () => {
    const config = parseConfig(
      'version = 1\n[browser]\nagent_access = ["send_files", "private", "private"]\n',
    );
    expect(config.browser).toEqual({ agentAccess: ["private", "send_files"] });
    expect(configToToml(config)).toContain(
      'agent_access = [ "private", "send_files" ]',
    );
  });

  it("refuses a grant it does not know, and the old mode", () => {
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[browser]\nagent_access = ["all"]\n'),
      ),
    ).toBe("invalid_type");
    expect(
      codeOf(() => parseConfig('version = 1\n[browser]\nmode = "full"\n')),
    ).not.toBe(undefined);
  });
});

/**
 * A file read entry by entry (#393): an entry DevHub cannot use costs that
 * entry, said with its key and why; every other entry applies.
 */
describe("readConfig", () => {
  function read(text: string) {
    return readConfig(parseConfigText(text));
  }

  it("takes every other key beside an unknown one, a wrong type and a bad value", () => {
    const { config, problems } = read(
      [
        "version = 1",
        "colour = 1",
        "[general]",
        'notify_sound = "yes"',
        "notify_on_idle = false",
        "[appearance]",
        "terminal_font_size = 99",
        "terminal_line_height = 1.5",
        "[runtimes]",
        'git = "/opt/tools/git"',
        "",
      ].join("\n"),
    );
    expect(problems).toEqual([
      { code: "unknown_key", path: "colour" },
      { code: "invalid_type", path: "general.notify_sound" },
      { code: "invalid_appearance", path: "appearance.terminal_font_size" },
    ]);
    expect(config.general.notify_on_idle).toBe(false);
    expect(config.general.notify_sound).toBe(
      defaultConfig().general.notify_sound,
    );
    expect(config.appearance.terminalLineHeight).toBe(1.5);
    expect(config.appearance.terminalFontSize).toBe(
      defaultConfig().appearance.terminalFontSize,
    );
    expect(config.runtimes.git).toBe("/opt/tools/git");
  });

  it("never checks the machine: a program not on PATH and a key file not there are kept as written", () => {
    const { config, problems } = read(
      [
        "version = 1",
        "[runtimes]",
        'shell = "/nowhere/bin/zsh"',
        'git = "a-git-on-no-path"',
        "[[ssh.keys]]",
        'file = "~/.ssh/not-there"',
        "",
      ].join("\n"),
    );
    expect(problems).toEqual([]);
    expect(config.runtimes.shell).toBe("/nowhere/bin/zsh");
    expect(config.runtimes.git).toBe("a-git-on-no-path");
    expect(config.ssh.keys).toEqual([{ file: "~/.ssh/not-there" }]);
  });

  it("leaves a list out whole for a bad value in it, said at the value", () => {
    const { config, problems } = read(
      'version = 1\n[runtimes]\ntmux_args = ["-u", "-x"]\ntmux_socket_name = "mine"\n',
    );
    expect(problems).toEqual([
      {
        code: "forbidden_tmux_argument",
        path: "runtimes.tmux_args[1]",
        entry: "runtimes.tmux_args",
      },
    ]);
    expect(config.runtimes.tmux_args).toEqual([]);
    expect(config.runtimes.tmux_socket_name).toBe("mine");
  });

  it("holds the secrets settings to the same rule: each bad entry left out, the rest in", () => {
    const { config, problems } = read(
      [
        "version = 1",
        "[secrets]",
        'for_agents = ["github-token"]',
        'remember_until_quit = ["devhub://work"]',
        "[[ssh.keys]]",
        'key = "not a reference"',
        "[[ssh.keys]]",
        'key = "devhub://ssh/deploy"',
        'hosts = ["build.example.com"]',
        "[orchestrator]",
        'secret_env = { "1BAD" = "devhub://local/x" }',
        "[[agent_profiles]]",
        'id = "codex"',
        'display_name = "Codex"',
        'kind = "codex"',
        'secret_env = { OPENAI_API_KEY = "plain" }',
        "[[agent_profiles]]",
        'id = "other"',
        'display_name = "Other"',
        'kind = "codex"',
        'secret_env = { OPENAI_API_KEY = "devhub://local/openai" }',
        "",
      ].join("\n"),
    );
    expect(problems.map(({ path, entry }) => entry ?? path)).toEqual(
      expect.arrayContaining([
        "secrets.for_agents",
        "ssh.keys[0]",
        "orchestrator.secret_env",
        "agent_profiles[0]",
      ]),
    );
    expect(problems).toHaveLength(4);
    expect(config.secrets.for_agents).toEqual([]);
    expect(config.secrets.remember_until_quit).toEqual(["devhub://work"]);
    expect(config.ssh.keys).toEqual([
      { key: "devhub://ssh/deploy", hosts: ["build.example.com"] },
    ]);
    expect(config.agentProfiles.map((one) => one.id)).toEqual(["other"]);
    expect(config.agentProfiles[0]?.secret_env).toEqual({
      OPENAI_API_KEY: "devhub://local/openai",
    });
  });

  it("finds a key with a dot in its name", () => {
    const { config, problems } = read(
      'version = 1\n[extensions."me/tool.js"]\nversion = "v 1"\n[extensions."me/other"]\nversion = "v1"\n',
    );
    // `version` cannot be done without: the extension is left out whole,
    // said once, at the key that was wrong.
    expect(problems).toEqual([
      {
        code: "invalid_extension",
        path: "extensions.me/tool.js.version",
        entry: "extensions.me/tool.js",
      },
    ]);
    expect(Object.keys(config.extensions)).toEqual(["me/other"]);
  });

  it("refuses the whole file only for what is no entry's: a schema version it does not know", () => {
    expect(() =>
      read("version = 99\n[general]\nnotify_sound = false\n"),
    ).toThrow(ConfigError);
    expect(() => read("[general]\nnotify_sound = false\n")).toThrow(
      ConfigError,
    );
  });
});

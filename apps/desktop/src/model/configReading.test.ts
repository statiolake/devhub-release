import { describe, expect, it } from "vitest";
import {
  type Config,
  defaultConfig,
  parseConfig,
  parseConfigText,
} from "./config.js";
import {
  asSaid,
  pathOf,
  VERSION,
  MINIMAL,
  settings,
} from "./config.testKit.js";
import { ConfigError } from "./configError.js";
import { closedConfig, closedConfigSaid } from "./configPermissions.js";
import { checkSettingsText, readConfig } from "./configReading.js";
import { CONFIG_SCHEMA_VERSION } from "./configTables/index.js";

/**
 * A file read entry by entry: an entry DevHub cannot use costs that
 * entry, said with its key and why; every other entry applies.
 */
describe("readConfig", () => {
  function read(text: string) {
    const { config, problems } = readConfig(parseConfigText(text));
    return { config, problems: problems.map(asSaid) };
  }

  it("takes every other key beside an unknown one, a wrong type and a bad value", () => {
    const { config, problems } = read(
      [
        VERSION,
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
      { code: "unknown_key", path: "colour", deletes: ["colour"] },
      {
        code: "invalid_type",
        path: "general.notify_sound",
        hint: "書けるのは true か false です。",
        deletes: ["general.notify_sound"],
        now: "true",
      },
      {
        code: "invalid_appearance",
        path: "appearance.terminal_font_size",
        hint: "書けるのは 9 から 24 までの数値です。",
        deletes: ["appearance.terminal_font_size"],
        now: String(defaultConfig().appearance.terminal_font_size),
      },
    ]);
    expect(config.general.notify_on_idle).toBe(false);
    expect(config.general.notify_sound).toBe(
      defaultConfig().general.notify_sound,
    );
    expect(config.appearance.terminal_line_height).toBe(1.5);
    expect(config.appearance.terminal_font_size).toBe(
      defaultConfig().appearance.terminal_font_size,
    );
    expect(config.runtimes.git).toBe("/opt/tools/git");
  });

  /**
   * The grants a holder starts with (`[terminal]`, `[browser]`, `[secrets]`,
   * `[ssh]` `agent_access`) fail closed, by one rule: the default is for a file
   * without the key; a key that is there and cannot be read gives nothing.
   */
  describe("a key of default grants that cannot be read", () => {
    const KEYS = [
      {
        table: "terminal",
        absent: ["read", "type"],
        known: '["read"]',
        of: (config: Config) => config.terminal.agent_access,
      },
      {
        table: "browser",
        absent: [],
        known: '["private"]',
        of: (config: Config) => config.browser.agent_access,
      },
      {
        table: "secrets",
        absent: [],
        known: '["secrets_for_programs"]',
        of: (config: Config) => config.secrets.agent_access,
      },
      {
        table: "ssh",
        absent: [],
        known: '["ssh"]',
        of: (config: Config) => config.ssh.agent_access,
      },
    ] as const;

    it("gives the default only to a file without the key", () => {
      for (const { table, absent, of } of KEYS) {
        expect(of(read(MINIMAL).config), table).toEqual(absent);
        expect(of(read(settings(`[${table}]\n`)).config), table).toEqual(
          absent,
        );
      }
    });

    it("gives nothing, whatever its default, and says so with how to write it", () => {
      for (const { table, known, of } of KEYS)
        for (const value of [
          '"off"',
          "true",
          "3",
          '["no_such_grant"]',
          // One name it knows beside one it does not: still nothing of it.
          `${known.slice(0, -1)}, "no_such_grant"]`,
          `${known.slice(0, -1)}, 1]`,
          "{ read = true }",
        ]) {
          const { config, problems } = read(
            settings(`[${table}]\nagent_access = ${value}\n`),
          );
          expect(of(config), `${table} = ${value}`).toEqual([]);
          expect(problems, `${table} = ${value}`).toHaveLength(1);
          expect(problems[0]).toMatchObject({
            code: "invalid_type",
            path: `${table}.agent_access`,
          });
          // How it is written, then what holds until it is.
          expect(problems[0]?.hint).toContain("名前の配列です");
          expect(problems[0]?.hint).toContain("`[]`");
          expect(problems[0]?.hint).toContain("何も許可しません");
          expect(problems[0]?.entry).toBeUndefined();
        }
    });

    it("costs only that key: the rest of its table and of the file applies", () => {
      const { config, problems } = read(
        [
          VERSION,
          "[terminal]",
          'agent_access = "off"',
          "remote_clipboard_read = false",
          "[browser]",
          'agent_access = ["private"]',
          "[secrets]",
          'agent_access = "all"',
          "",
        ].join("\n"),
      );
      expect(problems.map((one) => one.path)).toEqual([
        "terminal.agent_access",
        "secrets.agent_access",
      ]);
      expect(config.terminal.agent_access).toEqual([]);
      expect(config.terminal.remote_clipboard_read).toBe(false);
      expect(config.browser.agent_access).toEqual(["private"]);
      expect(config.secrets.agent_access).toEqual([]);
    });

    it("says how the level [terminal] agent_access was before is written now", () => {
      const [problem] = read(
        settings('[terminal]\nagent_access = "text"\n'),
      ).problems;
      expect(problem?.hint).toContain('"off" は `[]`');
      expect(problem?.hint).toContain('"text" は `["read", "type"]`');
      expect(problem?.hint).toContain('"read"（画面を読む）');
    });

    it("is refused whole by the strict reading, which never gives a default in its place", () => {
      for (const { table } of KEYS)
        expect(
          pathOf(() =>
            parseConfig(settings(`[${table}]\nagent_access = "off"\n`)),
          ),
        ).toBe(`${table}.agent_access`);
    });

    it("is said by the check as it will be read", () => {
      const check = checkSettingsText(
        settings('[terminal]\nagent_access = "off"\n'),
      );
      expect(check.ok).toBe(false);
      expect(check.leftOut).toHaveLength(1);
      expect(check.leftOut?.[0]).toContain("terminal.agent_access");
      expect(check.leftOut?.[0]).toContain("何も許可しません");
    });
  });

  /**
   * The other keys that open something, by the same rule: one that is
   * there and cannot be read is its strictest value, never its default
   * (`PERMISSIONS`).
   */
  describe("a permission that is no list of grants and cannot be read", () => {
    const KEYS = [
      {
        key: "terminal.remote_clipboard_read",
        unreadable: ['[terminal]\nremote_clipboard_read = "no"'],
        strictest: false,
        says: "false として扱い",
        of: (config: Config): unknown => config.terminal.remote_clipboard_read,
      },
      {
        key: "agents.claude.mode",
        unreadable: [
          '[agents.claude]\nmode = "full-access"',
          "[agents.claude]\nmode = 3",
        ],
        strictest: "default",
        says: 'いちばん厳しいモード "default" で始めます（DevHub の既定の "auto" は使いません）',
        of: (config: Config): unknown => config.agents.claude.mode,
      },
      {
        key: "agents.codex.mode",
        unreadable: ['[agents.codex]\nmode = "acceptEdits"'],
        strictest: "read-only",
        says: 'いちばん厳しいモード "read-only" で始めます',
        of: (config: Config): unknown => config.agents.codex.mode,
      },
      {
        key: "agents.antigravity.mode",
        unreadable: ['[agents.antigravity]\nmode = "yolo"'],
        strictest: "default",
        says: 'いちばん厳しいモード "default" で始めます',
        of: (config: Config): unknown => config.agents.antigravity.mode,
      },
      {
        key: "orchestrator.permissions",
        unreadable: [
          '[orchestrator]\npermissions = "agent stop"',
          // One it may be given beside one it never is.
          '[orchestrator]\npermissions = ["agent stop", "branch delete"]',
        ],
        strictest: [],
        says: "Orchestrator に何も許可しません",
        of: (config: Config): unknown => config.orchestrator.permissions,
      },
    ] as const;

    it("gives its default only to a file without the key, and the default is more", () => {
      for (const { key, strictest, of } of KEYS) {
        const absent = of(read(MINIMAL).config);
        expect(absent, key).toEqual(of(defaultConfig()));
        expect(absent, key).not.toEqual(strictest);
      }
    });

    it("gives its strictest value, and says so with what the key takes", () => {
      for (const { key, unreadable, strictest, says, of } of KEYS)
        for (const lines of unreadable) {
          const { config, problems } = read(settings(`${lines}\n`));
          expect(of(config), lines).toEqual(strictest);
          expect(problems, lines).toHaveLength(1);
          expect(problems[0]?.path, lines).toBe(key);
          expect(problems[0]?.hint, lines).toContain(says);
          expect(problems[0]?.hint, lines).toContain(
            "既定に戻すにはキーを消してください。",
          );
          expect(problems[0]?.entry, lines).toBeUndefined();
        }
    });

    it("is still refused whole by the strict reading", () => {
      for (const { key, unreadable } of KEYS)
        for (const lines of unreadable)
          expect(pathOf(() => parseConfig(settings(`${lines}\n`)))).toBe(key);
    });

    it("costs only that key: its table's other keys apply", () => {
      const { config, problems } = read(
        settings('[agents.claude]\nmodel = "sonnet"\nmode = "full-access"\n'),
      );
      expect(problems.map((one) => one.path)).toEqual(["agents.claude.mode"]);
      expect(config.agents.claude).toMatchObject({
        model: "sonnet",
        mode: "default",
      });
    });
  });

  /**
   * `[agents] ask_before_commands`: more commands asked before is stricter,
   * so there is no one strictest list. A list that cannot be read asks
   * before the whole built-in list and every command of it that reads.
   */
  describe("the commands asked before, when the list cannot be read", () => {
    const BUILT_IN = ["ssh", "scp", "sftp", "rsync", "mosh"];
    const asked = (value: string) =>
      read(settings(`[agents]\nask_before_commands = ${value}\n`));

    it("asks before the built-in list whole and what of the list reads: nothing is taken off", () => {
      // "ssh" and the rest taken off, "git push" added, beside rule syntax.
      const { config, problems } = asked('["git push", "ssh *"]');
      expect(config.agents.ask_before_commands).toEqual([
        ...BUILT_IN,
        "git push",
      ]);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatchObject({
        code: "invalid_ask_command",
        path: "agents.ask_before_commands[1]",
      });
      expect(problems[0]?.hint).toContain(
        "DevHub の既定の一覧（ssh、scp、sftp、rsync、mosh）のすべてと、書かれた中で読み取れたコマンドの前で確認します（一覧から何も外しません）。",
      );
      // The list is not left out: what is in force is in the sentence.
      expect(problems[0]?.entry).toBeUndefined();
    });

    it("is the built-in list when nothing of it reads, and each command once", () => {
      expect(asked('"ssh"').config.agents.ask_before_commands).toEqual(
        BUILT_IN,
      );
      expect(asked("true").config.agents.ask_before_commands).toEqual(BUILT_IN);
      expect(
        asked('["scp", "git push", 5]').config.agents.ask_before_commands,
      ).toEqual([...BUILT_IN, "git push"]);
    });

    it("a list that reads is as written, an empty one included", () => {
      for (const value of ["[]", '["git push"]']) {
        const { config, problems } = asked(value);
        expect(problems).toEqual([]);
        expect(config.agents.ask_before_commands).toEqual(
          JSON.parse(value) as string[],
        );
      }
    });
  });

  /**
   * The same rule above a key: what cannot be read is the least it can
   * mean, whether it is a permission, a table that holds some, or the
   * file (`PERMISSIONS`, `closedEntry`).
   */
  describe("a table that holds permissions and cannot be read", () => {
    it("gives each of its permissions its strictest value, never its default, and says which", () => {
      const { config, problems } = read(settings("terminal = 5\n"));
      expect(config.terminal.agent_access).toEqual([]);
      expect(problems).toEqual([
        {
          code: "invalid_type",
          path: "terminal",
          hint: "そのキーには、違う種類の値が書かれています。読み取れないあいだ、この中の許可にあたる設定は、DevHub の既定ではなく、いちばん厳しい値にします: terminal.remote_clipboard_read = false、terminal.agent_access = []。",
          deletes: ["terminal"],
          loosens: [
            "terminal.remote_clipboard_read: false → true",
            'terminal.agent_access: [] → [ "read", "type" ]',
          ],
        },
      ]);
      expect(config.terminal.remote_clipboard_read).toBe(false);
      for (const table of ["browser", "secrets", "ssh"] as const) {
        const reading = read(settings(`${table} = "all"\n`));
        expect(reading.problems.map((one) => one.path)).toEqual([table]);
        expect(reading.problems[0]?.hint).toContain(
          `${table}.agent_access = []`,
        );
      }
      const web = read(settings("web = true\n"));
      expect(web.config.web.host).toBe("127.0.0.1");
      expect(web.problems[0]?.hint).toContain('web.host = "127.0.0.1"');
    });

    it("holds for a table of tables: [agents], one CLI's table, [orchestrator]", () => {
      const agents = read(settings("agents = 5\n"));
      expect(agents.problems.map((one) => one.path)).toEqual(["agents"]);
      expect(agents.config.agents.claude.mode).toBe("default");
      expect(agents.config.agents.codex.mode).toBe("read-only");
      expect(agents.config.agents.antigravity.mode).toBe("default");
      expect(agents.config.agents.ask_before_commands).toEqual(
        defaultConfig().agents.ask_before_commands,
      );
      // What opens nothing in it reads as its default.
      expect(agents.config.agents.claude.model).toBe(
        defaultConfig().agents.claude.model,
      );
      const claude = read(settings("[agents]\nclaude = 5\n"));
      expect(claude.problems.map((one) => one.path)).toEqual(["agents.claude"]);
      expect(claude.problems[0]?.hint).toContain(
        'agents.claude.mode = "default"',
      );
      expect(claude.config.agents.claude.mode).toBe("default");
      // The other CLI's table was not touched: a file without its key.
      expect(claude.config.agents.codex.mode).toBe("auto");
      const orchestrator = read(settings("orchestrator = 5\n"));
      expect(orchestrator.config.orchestrator.permissions).toEqual([]);
    });

    it("costs only that table: the rest of the file applies", () => {
      const { config, problems } = read(
        settings('terminal = []\n[browser]\nagent_access = ["private"]\n'),
      );
      expect(problems.map((one) => one.path)).toEqual(["terminal"]);
      expect(config.terminal.agent_access).toEqual([]);
      expect(config.terminal.mac_option_is_meta).toBe(
        defaultConfig().terminal.mac_option_is_meta,
      );
      expect(config.browser.agent_access).toEqual(["private"]);
    });

    it("a table that opens nothing is left out and reads as its defaults", () => {
      const { config, problems } = read(settings("appearance = 5\n"));
      expect(problems).toEqual([
        { code: "invalid_type", path: "appearance", deletes: ["appearance"] },
      ]);
      expect(config.appearance).toEqual(defaultConfig().appearance);
    });
  });

  describe("what DevHub runs on without a file it can read", () => {
    it("is the defaults with every permission at its strictest value: each written out here loads, and is what it gives", () => {
      // The launch runs on this when the file does not read: a value the
      // strict reading refused would keep DevHub from starting.
      const written = parseConfig(
        [
          `version = ${String(CONFIG_SCHEMA_VERSION)}`,
          "[terminal]",
          "agent_access = []",
          "remote_clipboard_read = false",
          "[browser]",
          "agent_access = []",
          "[secrets]",
          "agent_access = []",
          "[ssh]",
          "agent_access = []",
          "[web]",
          'host = "127.0.0.1"',
          "[agents]",
          'ask_before_commands = ["ssh", "scp", "sftp", "rsync", "mosh"]',
          "[agents.claude]",
          'mode = "default"',
          "[agents.codex]",
          'mode = "read-only"',
          "[agents.antigravity]",
          'mode = "default"',
          "[orchestrator]",
          "permissions = []",
          "",
        ].join("\n"),
      );
      expect(closedConfig()).toEqual(written);
      // Less than the defaults, which are for a file without the keys.
      expect(closedConfig().terminal.agent_access).toEqual([]);
      expect(defaultConfig().terminal.agent_access).toEqual(["read", "type"]);
      expect(closedConfig().appearance).toEqual(defaultConfig().appearance);
    });

    it("is said with each permission's key and value, and what ends it", () => {
      expect(closedConfigSaid()).toBe(
        'ファイルが直るまで、DevHub はデフォルトで動作します。ただし、許可にあたる設定は、デフォルトではなく、いちばん厳しい値にします: terminal.remote_clipboard_read = false、terminal.agent_access = []、browser.agent_access = []、web.host = "127.0.0.1"、orchestrator.permissions = []、agents.claude.mode = "default"、agents.codex.mode = "read-only"、agents.antigravity.mode = "default"、agents.ask_before_commands = [ "ssh", "scp", "sftp", "rsync", "mosh" ]、agents.agent_access = []、secrets.agent_access = []、ssh.agent_access = []。ファイルを直して保存すると、すぐにそのファイルの設定で動作します。',
      );
    });
  });

  it("never checks the machine: a program not on PATH and a key file not there are kept as written", () => {
    const { config, problems } = read(
      [
        VERSION,
        "[terminal]",
        'shell = "/nowhere/bin/zsh"',
        "[runtimes]",
        'git = "a-git-on-no-path"',
        "[[ssh.keys]]",
        'file = "~/.ssh/not-there"',
        "",
      ].join("\n"),
    );
    expect(problems).toEqual([]);
    expect(config.terminal.shell).toBe("/nowhere/bin/zsh");
    expect(config.runtimes.git).toBe("a-git-on-no-path");
    expect(config.ssh.keys).toEqual([{ file: "~/.ssh/not-there" }]);
  });

  it("runs without the shell DevHub once wrote as a default, and says where one is named", () => {
    const { config, problems } = read(
      settings('[runtimes]\nshell = "/bin/zsh"\ngit = "mine"\n'),
    );
    expect(config.terminal.shell).toBe("");
    expect(config.runtimes.git).toBe("mine");
    expect(problems).toEqual([
      expect.objectContaining({
        code: "retired_key",
        path: "runtimes.shell",
        hint: expect.stringContaining("`[terminal] shell`") as string,
      }),
    ]);
  });

  it("leaves a list out whole for a bad value in it, said at the value", () => {
    const { config, problems } = read(
      settings(
        '[runtimes]\ntmux_args = ["-u", "-x"]\ntmux_socket_name = "mine"\n',
      ),
    );
    expect(problems).toEqual([
      {
        code: "forbidden_tmux_argument",
        path: "runtimes.tmux_args[1]",
        entry: "runtimes.tmux_args",
        deletes: ["runtimes.tmux_args"],
        now: "[]",
      },
    ]);
    expect(config.runtimes.tmux_args).toEqual([]);
    expect(config.runtimes.tmux_socket_name).toBe("mine");
  });

  it("holds the secrets settings to the same rule: each bad entry left out, the rest in", () => {
    const { config, problems } = read(
      [
        VERSION,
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
        "orchestrator.secret_env.1BAD",
        "agent_profiles[0]",
      ]),
    );
    expect(problems).toHaveLength(4);
    expect(config.secrets.for_agents).toEqual([]);
    expect(config.secrets.remember_until_quit).toEqual(["devhub://work"]);
    expect(config.ssh.keys).toEqual([
      { key: "devhub://ssh/deploy", hosts: ["build.example.com"] },
    ]);
    expect(config.agent_profiles.map((one) => one.id)).toEqual(["other"]);
    expect(config.agent_profiles[0]?.secret_env).toEqual({
      OPENAI_API_KEY: "devhub://local/openai",
    });
  });

  it("finds a key with a dot in its name", () => {
    const { config, problems } = read(
      settings(
        '[extensions."me/tool.js"]\nversion = "v 1"\n[extensions."me/other"]\nversion = "v1"\n',
      ),
    );
    // `version` cannot be done without: the extension is left out whole,
    // said once, at the key that was wrong.
    expect(problems).toEqual([
      {
        code: "invalid_extension",
        path: 'extensions."me/tool.js".version',
        entry: 'extensions."me/tool.js"',
        hint: "書けるのは空白を含まないリリースのタグです。",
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

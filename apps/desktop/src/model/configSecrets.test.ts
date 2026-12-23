/**
 * Every place of the settings that names a secret, or may hold a key in plain
 * text, is found by its declaration (`configTables/declare.ts`), and each rule
 * of them reaches it.
 */

import { describe, expect, it } from "vitest";
import { parseConfig, validateConfig, type Config } from "./config.js";
import {
  maskConfig,
  plaintextAdded,
  secretUsesOf,
  unmaskConfig,
} from "./configSecrets.js";
import { settingsOf } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { KEY_HOLDERS, SECRET_SETTINGS } from "./configTables/places.js";
import { namedRefProblem } from "./secretRef.js";
import { VERSION } from "./config.testKit.js";

const spelledAt = (at: readonly string[]) => at.join(".");

/** Every key that names a secret, and every one that may hold a key in plain text. */
const FILE = (key: string) =>
  [
    VERSION,
    '[extensions."o/r"]',
    'version = "v1"',
    'secrets = { slot = "devhub://local/extensions" }',
    "[orchestrator]",
    `env = { GH_TOKEN = "${key}-orchestrator", SIZE = "3" }`,
    'secret_env = { A = "devhub://local/orchestrator" }',
    "[claude]",
    'api_keys = ["devhub://local/claude"]',
    "[secrets]",
    'for_agents = ["devhub://local/agents"]',
    "[[ssh.keys]]",
    'key = "devhub://ssh/key"',
    'passphrase = "devhub://ssh/pass"',
    "[[agent_profiles]]",
    'id = "codex"',
    'display_name = "Codex"',
    'kind = "codex"',
    `env = { OPENAI_API_KEY = "${key}-profile", SIZE = "3" }`,
    `args = ["--token", "${key}-argument", "-x"]`,
    'secret_env = { B = "devhub://local/profile" }',
    "",
  ].join("\n");

describe("the settings' secrets", () => {
  it("are every key whose example is a reference, or a list of them", () => {
    const isReference = (value: unknown) =>
      typeof value === "string" && namedRefProblem(value) === undefined;
    const byExample = settingsOf(SETTINGS_FILE).filter(([, { example }]) =>
      Array.isArray(example) ? example.some(isReference) : isReference(example),
    );
    expect(SECRET_SETTINGS.map(([at]) => spelledAt(at))).toEqual(
      byExample.map(([at]) => spelledAt(at)),
    );
  });

  it("are each listed, with what it is for", () => {
    const uses = secretUsesOf(parseConfig(FILE("sk-canary")));
    // The file above names one of each: a new key is written there too.
    expect(uses.map(({ path }) => path)).toHaveLength(SECRET_SETTINGS.length);
    expect(uses.map(({ use }) => use)).toEqual([
      { kind: "extension", repository: "o/r", slot: "slot" },
      { kind: "orchestrator", variable: "A" },
      { kind: "claude-key", index: 0 },
      { kind: "for-agents", name: "agents" },
      { kind: "ssh-key" },
      { kind: "ssh-passphrase", key: "devhub://ssh/key" },
      { kind: "profile", name: "Codex", variable: "B" },
    ]);
  });
});

/**
 * The variables and lists of free text that are not looked at for a key: a
 * new one is written here, or its declaration says `mayHoldKey`.
 */
const NO_KEYS = [
  "runtimes.tmux_args",
  "themes.*.palette",
  "editor.language_servers.*.command",
  "editor.language_servers.*.languages",
  "editor.language_servers.*.root_markers",
  "extensions.*.hosts.*",
  "keybindings.[].in",
  "keybindings.[].on",
  "keybindings.[].args",
  "workspace_sources.[].exclude_names",
  "workspace_sources.[].command",
  "orchestrator.texts.*",
  "orchestrator.events",
  "orchestrator.permissions",
  "orchestrator.purposes.quick_text",
  "orchestrator.purposes.screener",
  "orchestrator.purposes.gate_checker",
  "orchestrator.github.projects",
  "agents.ask_before_commands",
  "claude.accounts",
  "secrets.remember_until_quit",
  "credentials.sources",
  "ssh.keys.[].hosts",
];

describe("a key in plain text", () => {
  it("may be only where a declaration says so: every other free text is written here", () => {
    const free = settingsOf(SETTINGS_FILE)
      .filter(
        ([at, one]) =>
          one.secret === undefined &&
          one.mayHoldKey === undefined &&
          ((one.schema.type === "list" && one.schema.of.type === "string") ||
            (one.schema.type === "string" && at[at.length - 1] === "*")),
      )
      .map(([at]) => spelledAt(at));
    expect(free).toEqual(NO_KEYS);
  });

  it("is masked for a page wherever it may be, and given back", () => {
    const config = parseConfig(FILE("sk-canary"));
    const shown = maskConfig(config);
    expect(JSON.stringify(config).match(/sk-canary/gu)).toHaveLength(
      KEY_HOLDERS.length,
    );
    expect(JSON.stringify(shown)).not.toContain("sk-canary");
    expect(shown.orchestrator.env["SIZE"]).toBe("3");
    expect(unmaskConfig(shown, config)).toEqual(config);
  });

  it("is added by no save, wherever it may be, and kept where the file has it", () => {
    const config = parseConfig(FILE("sk-canary"));
    expect(plaintextAdded(config, config)).toBeUndefined();
    const other = parseConfig(FILE("sk-other"));
    for (const [name, change] of Object.entries<(from: Config) => Config>({
      "orchestrator.env.GH_TOKEN": (from) => ({
        ...from,
        orchestrator: { ...from.orchestrator, env: other.orchestrator.env },
      }),
      "agent_profiles.0.env.OPENAI_API_KEY": (from) => ({
        ...from,
        agent_profiles: from.agent_profiles.map((one, index) => ({
          ...one,
          env: other.agent_profiles[index]!.env,
        })),
      }),
      "agent_profiles.0.args": (from) => ({
        ...from,
        agent_profiles: from.agent_profiles.map((one, index) => ({
          ...one,
          args: other.agent_profiles[index]!.args,
        })),
      }),
    })) {
      expect(plaintextAdded(change(config), config)).toEqual({
        code: "plaintext_secret",
        path: name.split(".").map((step) => (step === "0" ? 0 : step)),
      });
      expect(() => validateConfig(change(config), config)).toThrow();
    }
  });
});

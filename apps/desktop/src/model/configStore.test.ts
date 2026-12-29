import { settingsPath } from "./menuPath.js";
import { anAgentProfileId } from "./ids.testKit.js";
import {
  lstat,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Config,
  configDocument,
  defaultConfig,
  parseConfig,
  parseConfigText,
} from "./config.js";
import { ConfigError } from "./configError.js";
import type { ConfigPaths } from "./configPaths.js";
import { closedConfig, loosenedByReset } from "./configPermissions.js";
import { maskConfig, unmaskConfig } from "./configSecrets.js";
import {
  ConfigStore,
  type ContentRevision,
  type LoadedConfig,
} from "./configStore.js";
import { itemAt, type TomlPath } from "./tomlPath.js";
import { permissionsOf } from "./configTables/declare.js";
import { CONFIG_SCHEMA_VERSION, SETTINGS_FILE } from "./configTables/index.js";
import { ORCHESTRATOR_LAUNCH_ID } from "./agentProfile.js";
import { PLAINTEXT_KEPT } from "./profileSecrets.js";
import { makeScratchDir, removeScratchDir } from "./scratch.testKit.js";
import { asSaid, settings, VERSION, MINIMAL } from "./config.testKit.js";

/** The settings written as `config`, which the Settings window may have been sent masked. */
const save = (
  store: ConfigStore,
  revision: ContentRevision,
  config: Config,
  chosen?: readonly TomlPath[],
) => store.change(revision, (written) => unmaskConfig(config, written), chosen);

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

  it("writes a file with no setting in it when there is none yet, and into it what is changed, no more", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(loaded.config).toEqual(defaultConfig());
    const first = await readFile(path, "utf8");
    expect(parseConfigText(first)).toEqual({ version: CONFIG_SCHEMA_VERSION });
    expect(first).toMatch(/^# /u);

    await save(store, loaded.revision, {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminal_font_size: 16 },
    });
    expect(await readFile(path, "utf8")).toBe(
      `${first}\n[appearance]\nterminal_font_size = 16\n`,
    );
  });

  it("reports an unchanged file without re-adopting it", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    const outcome = await store.peek();
    expect(outcome.kind).toBe("unchanged");
  });

  it("reads an external edit as a candidate, and runs on it only once it is adopted", async () => {
    const store = new ConfigStore(paths);
    const before = await store.load();
    await writeFile(path, settings("[appearance]\nterminal_font_size = 15\n"));
    const outcome = await store.peek();
    expect(outcome.kind).toBe("changed");
    if (outcome.kind !== "changed") return;
    expect(outcome.loaded.config.appearance.terminal_font_size).toBe(15);
    // Read, not adopted: what DevHub runs on is what it was.
    expect(store.current()).toEqual(before);
    expect((await store.peek()).kind).toBe("changed");
    store.adopt(outcome.loaded);
    expect(store.current()).toEqual(outcome.loaded);
    expect((await store.peek()).kind).toBe("unchanged");
  });

  describe("a key the file gives as plain text, through the Settings window", () => {
    const FILE = [
      VERSION,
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

    it("is a mark in place of each key in what the page is sent, and no value", () => {
      const config: Config = {
        ...defaultConfig(),
        agent_profiles: [
          {
            id: anAgentProfileId("codex"),
            display_name: "Codex",
            kind: "codex",
            command: "codex",
            args: [
              "--api-key",
              "sk-arg-apart",
              "--token=sk-arg-joined",
              "-m",
              "o3",
            ],
            env: {
              OPENAI_API_KEY: "sk-env-value",
              OPENAI_BASE_URL: "https://example.test",
              ANTHROPIC_API_KEY: "",
            },
          },
        ],
        orchestrator: {
          ...defaultConfig().orchestrator,
          env: { GH_TOKEN: "ghp-orchestrator-value", LANG: "ja_JP.UTF-8" },
        },
      };
      const shown = maskConfig(config);
      const text = JSON.stringify(shown);
      for (const value of [
        "sk-arg-apart",
        "sk-arg-joined",
        "sk-env-value",
        "ghp-orchestrator-value",
      ])
        expect(text).not.toContain(value);
      expect(shown.agent_profiles[0]?.env).toEqual({
        OPENAI_API_KEY: PLAINTEXT_KEPT,
        OPENAI_BASE_URL: "https://example.test",
        ANTHROPIC_API_KEY: "",
      });
      expect(shown.agent_profiles[0]?.args).toEqual([
        "--api-key",
        PLAINTEXT_KEPT,
        `--token=${PLAINTEXT_KEPT}`,
        "-m",
        "o3",
      ]);
      expect(shown.orchestrator.env).toEqual({
        GH_TOKEN: PLAINTEXT_KEPT,
        LANG: "ja_JP.UTF-8",
      });
    });

    it("is kept as written when the page sends its mark back", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const saved = await save(store, loaded.revision, {
        ...shown,
        appearance: { ...shown.appearance, terminal_font_size: 15 },
      });
      expect(saved.config.appearance.terminal_font_size).toBe(15);
      expect(saved.config.agent_profiles[0]?.env).toEqual({
        OPENAI_API_KEY: "sk-env",
      });
      expect(saved.config.agent_profiles[0]?.args).toEqual([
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
      const profile = shown.agent_profiles[0]!;
      const attempts: Config[] = [
        {
          ...shown,
          agent_profiles: [
            { ...profile, env: { OPENAI_API_KEY: "sk-typed-in" } },
          ],
        },
        {
          ...shown,
          agent_profiles: [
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
          save(store, loaded.revision, changed),
        ).rejects.toMatchObject({ code: "plaintext_secret" });
    });

    it("is refused when the mark has no key of the file to come back to, under any name", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const profile = shown.agent_profiles[0]!;
      const attempts: Config[] = [
        // Renamed: the file has no OPENAI_KEY.
        {
          ...shown,
          agent_profiles: [{ ...profile, env: { OPENAI_KEY: PLAINTEXT_KEPT } }],
        },
        // Under a name that is no key's: never written down.
        {
          ...shown,
          agent_profiles: [{ ...profile, env: { NOTE: PLAINTEXT_KEPT } }],
        },
        // Another profile: the file has no key of its.
        {
          ...shown,
          agent_profiles: [{ ...profile, id: anAgentProfileId("codex-2") }],
        },
        // The flag moved to one the file does not give.
        {
          ...shown,
          agent_profiles: [
            { ...profile, args: ["--token", PLAINTEXT_KEPT, "-m", "o3"] },
          ],
        },
      ];
      for (const changed of attempts)
        await expect(
          save(store, loaded.revision, changed),
        ).rejects.toMatchObject({ code: "plaintext_secret" });
      expect(await readFile(path, "utf8")).toBe(FILE);
    });

    it("is refused when an argument keeps its flag and changes its value", async () => {
      const { store, loaded } = await loadedMasked();
      const profile = loaded.config.agent_profiles[0]!;
      await expect(
        save(store, loaded.revision, {
          ...loaded.config,
          agent_profiles: [
            { ...profile, args: ["--api-key=sk-other", "-m", "o3"] },
          ],
        }),
      ).rejects.toMatchObject({ code: "plaintext_secret" });
      // The same flag and value, spelt joined: the same key, kept.
      const saved = await save(store, loaded.revision, {
        ...loaded.config,
        agent_profiles: [
          { ...profile, args: ["--api-key=sk-arg", "-m", "o3"] },
        ],
      });
      expect(saved.config.agent_profiles[0]?.args[0]).toBe("--api-key=sk-arg");
    });
  });

  describe("a profile under the orchestrator's own id", () => {
    const MINE = [
      VERSION,
      "[[agent_profiles]]",
      `id = "${ORCHESTRATOR_LAUNCH_ID}"`,
      'display_name = "Mine"',
      'kind = "codex"',
      "",
    ].join("\n");

    it("is refused when a save would add it", async () => {
      await writeFile(path, MINIMAL);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const [made] = parseConfig(MINE).agent_profiles;
      await expect(
        save(store, loaded.revision, {
          ...loaded.config,
          agent_profiles: [made!],
        }),
      ).rejects.toMatchObject({
        code: "reserved_profile_id",
        diagnostic: { path: ["agent_profiles", 0, "id"] },
      });
      expect(await readFile(path, "utf8")).toBe(MINIMAL);
    });

    it("the file already has does not stop a save of anything else, nor its rename", async () => {
      await writeFile(path, MINE);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const saved = await save(store, loaded.revision, {
        ...loaded.config,
        appearance: { ...loaded.config.appearance, terminal_font_size: 15 },
      });
      expect(saved.config.appearance.terminal_font_size).toBe(15);
      expect(saved.config.agent_profiles[0]?.id).toBe(ORCHESTRATOR_LAUNCH_ID);
      const renamed = await save(store, saved.revision, {
        ...saved.config,
        agent_profiles: [
          { ...saved.config.agent_profiles[0]!, id: anAgentProfileId("mine") },
        ],
      });
      expect(renamed.config.agent_profiles[0]?.id).toBe("mine");
    });
  });

  describe("the mark, between profiles and within one", () => {
    const TWO = [
      VERSION,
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
      const [codex, two, plain] = shown.agent_profiles;
      await expect(
        save(store, loaded.revision, {
          ...shown,
          agent_profiles: [
            codex!,
            two!,
            { ...plain!, env: { OPENAI_API_KEY: PLAINTEXT_KEPT } },
          ],
        }),
      ).rejects.toMatchObject({
        code: "plaintext_secret",
        diagnostic: { path: ["agent_profiles", 2, "env", "OPENAI_API_KEY"] },
      });
      expect(await readFile(path, "utf8")).toBe(TWO);
    });

    it("comes back as the file's value of the id it is under: ids swapped move no key between them", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agent_profiles;
      const saved = await save(store, loaded.revision, {
        ...shown,
        agent_profiles: [
          { ...two!, id: anAgentProfileId("codex"), args: [] },
          { ...codex!, id: anAgentProfileId("codex-2"), args: [] },
          plain!,
        ],
      });
      const byId = new Map(
        saved.config.agent_profiles.map((profile) => [profile.id, profile.env]),
      );
      expect(byId.get(anAgentProfileId("codex"))?.["OPENAI_API_KEY"]).toBe(
        "sk-codex",
      );
      expect(byId.get(anAgentProfileId("codex-2"))?.["OPENAI_API_KEY"]).toBe(
        "sk-codex-2",
      );
    });

    it("of a flag given twice comes back in the file's order, wherever the other arguments go", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agent_profiles;
      expect(codex!.args).toEqual([
        "--token",
        PLAINTEXT_KEPT,
        "-x",
        `--token=${PLAINTEXT_KEPT}`,
      ]);
      const saved = await save(store, loaded.revision, {
        ...shown,
        agent_profiles: [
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
      expect(saved.config.agent_profiles[0]?.args).toEqual([
        "-x",
        "--token",
        "tk-1",
        "--token=tk-2",
      ]);
    });

    it("is the mark only whole: a value with its words inside, under no key's name, is a value", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agent_profiles;
      const saved = await save(store, loaded.revision, {
        ...shown,
        agent_profiles: [
          codex!,
          two!,
          { ...plain!, env: { NOTE: `see ${PLAINTEXT_KEPT} below` } },
        ],
      });
      expect(saved.config.agent_profiles[2]?.env).toEqual({
        NOTE: `see ${PLAINTEXT_KEPT} below`,
      });
    });

    it("given by the file itself as a value is said as that, and nothing is saved until the file says otherwise", async () => {
      const file = [
        VERSION,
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
        save(store, loaded.revision, {
          ...shown,
          appearance: { ...shown.appearance, terminal_font_size: 15 },
        }),
      ).rejects.toMatchObject({
        code: "plaintext_mark_in_file",
        diagnostic: { path: ["agent_profiles", 0, "env", "NOTE"] },
      });
      expect(await readFile(path, "utf8")).toBe(file);
    });
  });

  it("saves other settings over a profile the file already gives a key in plain text, and adds no new one", async () => {
    await writeFile(
      path,
      [
        VERSION,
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
      appearance: { ...loaded.config.appearance, terminal_font_size: 15 },
    };
    const saved = await save(store, loaded.revision, resized);
    expect(saved.config.appearance.terminal_font_size).toBe(15);
    expect(saved.config.agent_profiles[0]?.env).toEqual({
      OPENAI_API_KEY: "sk-old",
    });
    const changed = {
      ...saved.config,
      agent_profiles: saved.config.agent_profiles.map((each) => ({
        ...each,
        env: { OPENAI_API_KEY: "sk-new" },
      })),
    };
    await expect(save(store, saved.revision, changed)).rejects.toMatchObject({
      code: "plaintext_secret",
    });
    const added = {
      ...saved.config,
      agent_profiles: saved.config.agent_profiles.map((each) => ({
        ...each,
        env: { ...each.env, GH_TOKEN: "ghp-x" },
      })),
    };
    await expect(save(store, saved.revision, added)).rejects.toMatchObject({
      code: "plaintext_secret",
    });
  });

  it("keeps the last good config and records the diagnostic when the file does not parse", async () => {
    const store = new ConfigStore(paths);
    const good = await store.load();
    await writeFile(path, settings("[general\n"));
    await expect(store.peek()).rejects.toBeInstanceOf(ConfigError);
    expect(store.current()).toEqual(good);
    expect(store.lastDiagnostic()?.code).toBe("parse");
    // Where the parser found the heading still open: the end of the file.
    expect(store.lastDiagnostic()?.location).toEqual({ line: 3, column: 1 });
    // Never written over.
    expect(await readFile(path, "utf8")).toBe(settings("[general\n"));
  });

  /**
   * A broken file on the *first* read used to leave the diagnostic empty, so
   * the Settings window had nothing to show and the person was told only that
   * DevHub was unconfigured.
   */
  it("records the diagnostic when the file is already broken at load", async () => {
    await writeFile(path, settings("[general\n"));
    const store = new ConfigStore(paths);
    await expect(store.load()).rejects.toBeInstanceOf(ConfigError);
    expect(store.lastDiagnostic()?.code).toBe("parse");
    expect(await readFile(path, "utf8")).toBe(settings("[general\n"));
  });

  it("adopts an edit with an unknown key without it, the problem kept with that revision", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    const text = settings(
      "nonsense = true\n[appearance]\nterminal_font_size = 15\n",
    );
    await writeFile(path, text);
    const outcome = await store.peek();
    expect(outcome.kind).toBe("changed");
    if (outcome.kind !== "changed") return;
    expect(outcome.loaded.config.appearance.terminal_font_size).toBe(15);
    expect(outcome.loaded.problems).toEqual([
      { code: "unknown_key", path: ["nonsense"], deletes: [["nonsense"]] },
    ]);
    expect(store.lastDiagnostic()).toBeUndefined();
    store.adopt(outcome.loaded);
    // The watcher's next read: the same bytes, the problem still theirs.
    expect((await store.peek()).kind).toBe("unchanged");
    expect(store.current()?.problems).toHaveLength(1);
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
      settings("[appearance]\nterminal_font_size = 15\n"),
    );
    expect((await store.load()).config.appearance.terminal_font_size).toBe(15);
  });

  it("saves where a link leads, and the link stays", async () => {
    const target = join(directory, "dotfiles.toml");
    await writeFile(
      target,
      settings("[appearance]\nterminal_font_size = 15 # mine\n"),
    );
    await symlink(target, path);
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await save(store, loaded.revision, {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminal_font_size: 16 },
    });
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    expect(await readFile(target, "utf8")).toBe(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n[appearance]\nterminal_font_size = 16 # mine\n`,
    );
  });

  it("refuses a save over a file that changed underneath it", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await writeFile(path, settings("[appearance]\nterminal_font_size = 15\n"));
    const failure = await save(store, loaded.revision, loaded.config).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ConfigError);
    expect((failure as ConfigError).code).toBe("conflict");
  });

  it("says a file that cannot be read when it is written over: which, why, and what to do", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await rm(path);
    await mkdir(path);
    const failure = await save(store, loaded.revision, loaded.config).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ConfigError);
    expect((failure as ConfigError).code).toBe("io");
    expect((failure as ConfigError).message).toContain(
      `${path} を読み込めませんでした（フォルダです）。ファイルは元のままです。`,
    );
  });

  it("saves a file an editor began with a byte order mark", async () => {
    await writeFile(path, `\uFEFF${settings("")}`);
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const saved = await save(store, loaded.revision, {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminal_font_size: 16 },
    });
    expect(saved.config.appearance.terminal_font_size).toBe(16);
  });

  it("saves over the revision it was given and returns the new one", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const next = {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminal_font_size: 16 },
    };
    const saved = await save(store, loaded.revision, next);
    expect(saved.config.appearance.terminal_font_size).toBe(16);
    // The revision names the file's bytes, so reading it fresh agrees.
    expect(saved.revision).toBe((await new ConfigStore(paths).load()).revision);
  });

  it("resets a section back to the defaults", async () => {
    await writeFile(
      path,
      [VERSION, "", "[appearance]", "terminal_font_size = 19", ""].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const reset = await store.resetRows(loaded.revision, ["appearance"]);
    expect(reset.config.appearance).toEqual(defaultConfig().appearance);
    // The key the person wrote stays, with the default as its value; the keys
    // they left out stay out.
    expect(await readFile(path, "utf8")).toBe(
      [
        `version = ${String(CONFIG_SCHEMA_VERSION)}`,
        "",
        "[appearance]",
        `terminal_font_size = ${String(defaultConfig().appearance.terminal_font_size)}`,
        "",
      ].join("\n"),
    );
  });

  it("leaves the sections a reset does not name alone", async () => {
    await writeFile(
      path,
      [
        VERSION,
        "",
        "[appearance]",
        "terminal_font_size = 19",
        "",
        "[runtimes]",
        'git = "/opt/bin/git"',
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const reset = await store.resetRows(loaded.revision, ["appearance"]);
    expect(reset.config.appearance).toEqual(defaultConfig().appearance);
    expect(reset.config.runtimes.git).toBe("/opt/bin/git");
  });

  it("resets single settings, at any depth, beside others of their tables", async () => {
    await writeFile(
      path,
      [
        VERSION,
        "",
        "[general]",
        "notify_sound = 5",
        "colour = 1",
        "",
        "[terminal]",
        "history_lines = 12345",
        "mac_option_is_meta = true",
        "",
        "[orchestrator.auto_off]",
        'from = "21:00"',
        "enabled = true",
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const defaults = defaultConfig();
    const { config, problems } = await store.resetRows(loaded.revision, [
      "general.notify_sound",
      "terminal.history_lines",
      "orchestrator.auto_off.enabled",
    ]);
    expect(config.terminal.history_lines).toBe(defaults.terminal.history_lines);
    expect(config.terminal.mac_option_is_meta).toBe(true);
    expect(config.orchestrator.auto_off).toEqual({
      ...defaults.orchestrator.auto_off,
      from: "21:00",
    });
    // What does not read goes with its setting; an entry no row shows stays.
    expect(problems.map((one) => one.path)).toEqual([["general", "colour"]]);
    await expect(
      store.resetRows(loaded.revision, ["terminal.none.such"]),
    ).rejects.toThrow();
  });
});

/**
 * A write touches only what it changes: an entry DevHub leaves out when it
 * reads the file is in the file after the write as it was before, and stops
 * nothing.
 */
describe("a write over a file with entries DevHub leaves out", () => {
  let directory: string;
  let path: string;
  let store: ConfigStore;

  beforeEach(() => {
    directory = makeScratchDir("config-left-out");
    path = join(directory, "settings.toml");
    store = new ConfigStore({ file: path });
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  /** The first line of a file this DevHub has written, and of one it has not. */
  const NOW = `version = ${String(CONFIG_SCHEMA_VERSION)}`;

  async function open(lines: readonly string[]) {
    await writeFile(path, `${lines.join("\n")}\n`);
    return store.load();
  }

  /** The keys said to be left out. */
  const said = ({ problems }: Pick<LoadedConfig, "problems">) =>
    problems.map((one) => asSaid(one).path);

  /**
   * Save what `change` makes of the settings of the file `lines`: the file is
   * then `after`, the settings read from it are the ones asked for, and
   * `stays` is what is left out of it still.
   */
  async function saves(
    lines: readonly string[],
    change: (config: Config) => Config,
    after: readonly string[],
    stays: readonly string[],
  ): Promise<Config> {
    const loaded = await open(lines);
    const wanted = change(loaded.config);
    const saved = await save(store, loaded.revision, wanted);
    expect(await readFile(path, "utf8")).toBe(`${after.join("\n")}\n`);
    expect(configDocument(saved.config)).toEqual(configDocument(wanted));
    expect(said(saved)).toEqual(stays);
    expect(store.current()).toBe(saved);
    return saved.config;
  }

  const fontSize =
    (size: number) =>
    (config: Config): Config => ({
      ...config,
      appearance: { ...config.appearance, terminal_font_size: size },
    });

  it("leaves what an older DevHub wrote and this one does not take, and says it still", async () => {
    const rest = [
      "",
      "[appearance]",
      'sidebar_density = "comfortable" # was nicer',
      "",
      "[terminal]",
      'agent_access = "full"',
      "",
      "[browser]",
      "# which browser",
      'mode = "full"',
    ];
    await saves(
      [NOW, ...rest],
      fontSize(16),
      [
        NOW,
        "",
        "[appearance]",
        'sidebar_density = "comfortable" # was nicer',
        "terminal_font_size = 16",
        ...rest.slice(3),
      ],
      ["appearance.sidebar_density", "browser.mode", "terminal.agent_access"],
    );
    // A permission that cannot be read stays at its strictest.
    expect(store.current()?.config.terminal.agent_access).toEqual([]);
    expect(() => {
      store.checkWritable();
    }).not.toThrow();
  });

  it("leaves one however it is written: with dots, between braces, a table of its own", async () => {
    await saves(
      [
        NOW,
        'appearance.colour = "red" # mine',
        "appearance.terminal_font_size = 13",
        'voice = { enabled = false, tongue = "ja" }',
        "",
        "[nonsense]",
        "at = 2020-01-01",
        "",
        "[[nonsense.list]]",
        "a = 1",
      ],
      (config) => ({
        ...fontSize(16)(config),
        voice: { ...config.voice, enabled: true },
      }),
      [
        NOW,
        'appearance.colour = "red" # mine',
        "appearance.terminal_font_size = 16",
        'voice = { enabled = true, tongue = "ja" }',
        "",
        "[nonsense]",
        "at = 2020-01-01",
        "",
        "[[nonsense.list]]",
        "a = 1",
      ],
      ["nonsense", "appearance.colour", "voice.tongue"],
    );
  });

  it("changes nothing but the version when nothing was changed", async () => {
    const rest = [
      "nonsense = true",
      "",
      "[voice]",
      'model = "huge"',
      "",
      "[terminal]",
      "agent_access = 3",
    ];
    await saves(
      [VERSION, ...rest],
      (config) => config,
      [NOW, ...rest],
      ["nonsense", "terminal.agent_access", "voice.model"],
    );
  });

  it("adds a key to a table that holds only what DevHub does not know", async () => {
    await saves(
      [NOW, "", "[appearance]", "colour = 1 # ?"],
      fontSize(16),
      [NOW, "", "[appearance]", "colour = 1 # ?", "terminal_font_size = 16"],
      ["appearance.colour"],
    );
  });

  it("replaces a wrong value with the one the person sets, where it stands, and says it no more", async () => {
    await saves(
      [NOW, "", "[appearance]", 'terminal_font_size = "big" # mine', "x = 1"],
      fontSize(16),
      [NOW, "", "[appearance]", "terminal_font_size = 16 # mine", "x = 1"],
      ["appearance.x"],
    );
  });

  it("replaces a permission that could not be read with the one the person sets", async () => {
    await saves(
      [NOW, "", "[terminal]", 'agent_access = "full"'],
      (config) => ({
        ...config,
        terminal: { ...config.terminal, agent_access: ["read"] },
      }),
      [NOW, "", "[terminal]", 'agent_access = [ "read" ]'],
      [],
    );
  });

  it("replaces a value where a table should be, its permissions as strict as they were", async () => {
    const config = await saves(
      [NOW, "terminal = 5"],
      (now) => ({
        ...now,
        terminal: { ...now.terminal, mac_option_is_meta: true },
      }),
      [
        NOW,
        "terminal = { remote_clipboard_read = false, agent_access = [], mac_option_is_meta = true }",
      ],
      [],
    );
    expect(config.terminal.agent_access).toEqual([]);
  });

  it("leaves it in a language whose last setting goes", async () => {
    const loaded = await open([
      NOW,
      "",
      "[language.go.editor]",
      "tab_width = 3",
      "colour = 1",
    ]);
    const { editor } = loaded.config;
    expect(editor.languages).toEqual({ go: { "editor.tab_width": 3 } });
    const saved = await save(store, loaded.revision, {
      ...loaded.config,
      editor: { ...editor, languages: { go: {} } },
    });
    expect(await readFile(path, "utf8")).toBe(
      `${NOW}\n\n[language.go.editor]\ncolour = 1\n`,
    );
    expect(saved.config.editor.languages).toEqual({});
    expect(said(saved)).toEqual(["language.go.editor.colour"]);
  });

  describe("in a list", () => {
    const profile = (id: string, ...more: readonly string[]) => [
      "",
      `# ${id}`,
      "[[agent_profiles]]",
      `id = "${id}"`,
      `display_name = "${id}"`,
      'kind = "codex"',
      ...more,
    ];
    const BAD = profile(
      "bad",
      'args = "--wrong"',
      "[agent_profiles.env]",
      'A = "1"',
    );
    const named = (id: string, display_name: string) => (config: Config) => ({
      ...config,
      agent_profiles: config.agent_profiles.map((one) =>
        one.id === id ? { ...one, display_name } : one,
      ),
    });
    const only =
      (...ids: readonly string[]) =>
      (config: Config) => ({
        ...config,
        agent_profiles: ids.map(
          (id) => config.agent_profiles.find((one) => one.id === id)!,
        ),
      });

    it("leaves a bad entry in the middle where it is, whichever beside it changes", async () => {
      const lines = [NOW, ...profile("one"), ...BAD, ...profile("two")];
      for (const id of ["one", "two"])
        await saves(
          lines,
          named(id, "New"),
          lines.map((line) =>
            line === `display_name = "${id}"` ? 'display_name = "New"' : line,
          ),
          ["agent_profiles[1].args"],
        );
    });

    it("leaves it when the ones beside it go, move or come", async () => {
      const lines = [NOW, ...profile("one"), ...BAD, ...profile("two")];
      await saves(
        lines,
        only("two"),
        [NOW, ...BAD, ...profile("two")],
        ["agent_profiles[0].args"],
      );
      await saves(
        lines,
        only("one"),
        // The line above the last entry stays when that goes.
        [NOW, ...profile("one"), ...BAD, ""],
        ["agent_profiles[1].args"],
      );
      await saves(lines, only(), [NOW, ...BAD, ""], ["agent_profiles[0].args"]);
      const loaded = await open(lines);
      const moved = await save(store, loaded.revision, {
        ...only("two", "one")(loaded.config),
      });
      expect(moved.config.agent_profiles.map((one) => one.id)).toEqual([
        "two",
        "one",
      ]);
      expect(await readFile(path, "utf8")).toContain(BAD.join("\n"));
      const added = await save(store, moved.revision, {
        ...moved.config,
        agent_profiles: [
          ...moved.config.agent_profiles,
          // The id of the one left out, which is not in the list.
          { ...moved.config.agent_profiles[0]!, id: anAgentProfileId("bad") },
        ],
      });
      expect(added.config.agent_profiles.map((one) => one.id)).toEqual([
        "two",
        "one",
        "bad",
      ]);
      expect(await readFile(path, "utf8")).toContain(BAD.join("\n"));
    });

    it("leaves a retired key in an entry that changes, and lets it go with one that goes", async () => {
      const lines = [
        NOW,
        ...profile("one", 'presentation = "tui" # old'),
        ...profile("two"),
      ];
      await saves(
        lines,
        named("one", "New"),
        lines.map((line) =>
          line === 'display_name = "one"' ? 'display_name = "New"' : line,
        ),
        ["agent_profiles[0].presentation"],
      );
      await saves(lines, only("two"), [NOW, ...profile("two")], []);
    });

    it("leaves a bad entry of a list without ids, of blocks and between brackets", async () => {
      const bind = (keys: string, command: string): string[] => [
        "",
        "[[keybindings]]",
        `keys = "${keys}"`,
        'in = "global"',
        `command = "${command}"`,
      ];
      const good = bind("<D-q><D-j>", "show_terminal");
      const bad = bind("<D-q><D-k>", "no_such_command");
      await saves(
        [NOW, ...good, ...bad],
        (config) => ({ ...config, keybindings: [] }),
        [NOW, ...bad],
        ["keybindings[0].command"],
      );
      const timers = (first: string) =>
        `timers = [ { name = "${first}", interval = "1h" }, { name = "b", each = 2 }, { name = "c", interval = "3h" } ]`;
      await saves(
        [NOW, "", "[orchestrator]", timers("a")],
        (config) => ({
          ...config,
          orchestrator: {
            ...config.orchestrator,
            timers: config.orchestrator.timers.map((one) =>
              one.name === "a" ? { ...one, name: "z" } : one,
            ),
          },
        }),
        [NOW, "", "[orchestrator]", timers("z")],
        ["orchestrator.timers[1].each"],
      );
    });

    it("leaves a wrong purpose beside one that changes", async () => {
      const lines = [NOW, ...profile("one"), ...profile("two")];
      const purposes = (screener: string) => [
        "",
        "[orchestrator.purposes]",
        'quick_text = "nobody"',
        'handler = "one"',
        `screener = "${screener}"`,
      ];
      await saves(
        [...lines, ...purposes("one")],
        (config) => ({
          ...config,
          orchestrator: {
            ...config.orchestrator,
            purposes: { ...config.orchestrator.purposes, screener: ["two"] },
          },
        }),
        [...lines, ...purposes("two")],
        ["orchestrator.purposes.handler", "orchestrator.purposes.quick_text"],
      );
    });

    it("leaves an action it cannot read when the trigger's only other one moves away", async () => {
      const unread = [
        "[agent_actions.issue.nameless] # mine",
        'template = "keep"',
      ];
      await saves(
        [NOW, ...unread],
        (config) => ({
          ...config,
          agent_actions: config.agent_actions.map((action) =>
            action.id === "issue_assignment"
              ? { ...action, trigger: "commit", button: true }
              : action,
          ),
        }),
        [
          NOW,
          ...unread,
          "",
          "[agent_actions.commit.issue_assignment]",
          "order = 0",
          "",
          "[agent_actions.commit.commit_changes]",
          "order = 1",
        ],
        ["agent_actions.issue.nameless.display_name"],
      );
    });

    it("reads the second of two with one id once the first is gone", async () => {
      const second = profile("one", 'args = [ "--second" ]');
      const loaded = await open([NOW, ...profile("one"), ...second]);
      expect(said(loaded)).toEqual(["agent_profiles[1].id"]);
      const saved = await save(store, loaded.revision, {
        ...loaded.config,
        agent_profiles: [],
      });
      expect(await readFile(path, "utf8")).toBe(
        `${[NOW, ...second].join("\n")}\n`,
      );
      expect(saved.config.agent_profiles.map((one) => one.args)).toEqual([
        ["--second"],
      ]);
      expect(saved.problems).toEqual([]);
    });
  });

  it("refuses what it would itself leave out of the file, and writes nothing", async () => {
    const lines = [NOW, "nonsense = 1"];
    const loaded = await open(lines);
    await expect(
      save(store, loaded.revision, {
        ...loaded.config,
        editor: {
          ...loaded.config.editor,
          languages: { "no language": { "editor.tab_width": 3 } },
        },
      }),
    ).rejects.toMatchObject({
      diagnostic: { path: ["language", "no language"] },
    });
    expect(await readFile(path, "utf8")).toBe(`${lines.join("\n")}\n`);
  });

  it("still refuses a file that changed underneath it, and one that does not read", async () => {
    const loaded = await open([NOW, "nonsense = 1"]);
    await writeFile(path, `${NOW}\nnonsense = 2\n`);
    for (const write of [
      () => save(store, loaded.revision, fontSize(16)(loaded.config)),
      () => store.resetRows(loaded.revision, ["appearance"]),
      () => store.deleteLeftOut(loaded.revision, ["nonsense"]),
    ])
      await expect(write()).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(path, "utf8")).toBe(`${NOW}\nnonsense = 2\n`);
    await writeFile(path, "[general\n");
    await expect(store.peek()).rejects.toBeInstanceOf(ConfigError);
    expect(() => {
      store.checkWritable();
    }).toThrow(ConfigError);
  });

  describe("a reset", () => {
    it("takes out what is left out of the keys it resets, and leaves the rest", async () => {
      const loaded = await open([
        NOW,
        "nonsense = 1",
        "",
        "[appearance]",
        "# small",
        "terminal_font_size = 11",
        "colour = 1",
        'mode = "dusk"',
        'sidebar_density = "comfortable"',
        "",
        "[terminal]",
        "agent_access = 5",
        "",
        "[voice]",
        'model = "huge"',
      ]);
      const reset = await store.resetRows(loaded.revision, [
        "appearance",
        "terminal",
      ]);
      expect(await readFile(path, "utf8")).toBe(
        `${[
          NOW,
          "nonsense = 1",
          "",
          "[appearance]",
          "# small",
          `terminal_font_size = ${String(defaultConfig().appearance.terminal_font_size)}`,
          "",
          "[terminal]",
          "",
          "[voice]",
          'model = "huge"',
        ].join("\n")}\n`,
      );
      expect(reset.config).toEqual(defaultConfig());
      expect(said(reset)).toEqual(["nonsense", "voice.model"]);
    });

    it("puts a list back to its defaults, a bad entry gone too", async () => {
      const loaded = await open([
        NOW,
        "",
        "[[agent_profiles]]",
        'id = "bad"',
        'kind = "no such"',
      ]);
      const reset = await store.resetRows(loaded.revision, ["agent_profiles"]);
      expect(reset.config).toEqual(defaultConfig());
      expect(reset.problems).toEqual([]);
      expect(await readFile(path, "utf8")).not.toContain("agent_profiles");
    });

    it("of the Editor takes its languages' too", async () => {
      const loaded = await open([
        NOW,
        "",
        "[editor]",
        "colour = 1",
        "",
        "[language.go.editor]",
        "colour = 1",
      ]);
      const reset = await store.resetRows(loaded.revision, ["editor"]);
      expect(reset.problems).toEqual([]);
      expect(await readFile(path, "utf8")).not.toContain("colour");
    });
  });

  describe("a reset that loosens a permission", () => {
    it("is told by the permissions as they are and as they are by default", () => {
      const defaults = defaultConfig();
      const lines = (config: Config) =>
        loosenedByReset(config).map(({ line }) => line);
      expect(lines(defaults)).toEqual([]);
      const access = (agent_access: Config["terminal"]["agent_access"]) =>
        lines({
          ...defaults,
          terminal: { ...defaults.terminal, agent_access },
        });
      expect(access([])).toEqual([
        'terminal.agent_access: [] → [ "read", "type" ]',
      ]);
      expect(access(["read"])).toEqual([
        'terminal.agent_access: [ "read" ] → [ "read", "type" ]',
      ]);
      // Whatever its order, and with more in it than by default.
      expect(access(["type", "read"])).toEqual([]);
      expect(access(["read", "type", "run"])).toEqual([]);
      const asked = (ask_before_commands: readonly string[]) =>
        lines({
          ...defaults,
          agents: { ...defaults.agents, ask_before_commands },
        });
      expect(asked([])).toEqual([]);
      expect(
        asked([...defaults.agents.ask_before_commands, "git push"]),
      ).toHaveLength(1);
      // The strictest of all: everything a permission opens by default.
      expect(
        loosenedByReset(closedConfig()).map(({ path: key }) => key),
      ).toEqual(
        expect.arrayContaining([
          ["web", "host"],
          ["orchestrator", "permissions"],
        ]),
      );
    });

    it("says what a permission without a default lets do unset", () => {
      const unsaid = permissionsOf(SETTINGS_FILE)
        .filter(
          ([key, one]) =>
            itemAt(configDocument(defaultConfig()), key) === undefined &&
            one.unset === undefined,
        )
        .map(([key]) => key.join("."));
      expect(unsaid).toEqual([]);
    });
  });

  describe("an entry whose value in force the person chooses", () => {
    it("has it in the place of what cannot be read, and nothing else is touched", async () => {
      const loaded = await open([
        NOW,
        "nonsense = 1",
        "",
        "[terminal]",
        'agent_access = "full" # all of it',
        "",
        "[voice]",
        'model = "huge"',
        "",
        "[web]",
        'host = "0.0.0.0" # everywhere',
      ]);
      expect(
        Object.fromEntries(
          loaded.problems.map(asSaid).map(({ path: key, now }) => [key, now]),
        ),
      ).toEqual({
        nonsense: undefined,
        "terminal.agent_access": "[]",
        "voice.model": `"${loaded.config.voice.model}"`,
        "web.host": '"127.0.0.1"',
      });
      // The same settings, saved as they are, change nothing in the file.
      const before = await readFile(path, "utf8");
      let { revision } = await save(store, loaded.revision, loaded.config);
      expect(await readFile(path, "utf8")).toBe(before);
      for (const key of ["terminal.agent_access", "voice.model", "web.host"]) {
        const saved = await save(store, revision, loaded.config, [
          key.split("."),
        ]);
        expect(saved.config).toEqual(loaded.config);
        expect(said(saved)).not.toContain(key);
        ({ revision } = saved);
      }
      expect(await readFile(path, "utf8")).toBe(
        `${[
          NOW,
          "nonsense = 1",
          "",
          "[terminal]",
          "agent_access = [] # all of it",
          "",
          "[voice]",
          `model = "${loaded.config.voice.model}"`,
          "",
          "[web]",
          'host = "127.0.0.1" # everywhere',
        ].join("\n")}\n`,
      );
      expect(said(store.current()!)).toEqual(["nonsense"]);
    });

    it("is one with a value: not a table's place, nor a key DevHub does not know", async () => {
      const loaded = await open([NOW, "nonsense = 1", "terminal = 5"]);
      for (const { path: key, now } of loaded.problems) {
        expect(now).toBeUndefined();
        await expect(
          save(store, loaded.revision, loaded.config, [key!]),
        ).rejects.toThrow("has no value in force");
      }
    });
  });

  describe("an entry with more in it than one value", () => {
    /** The table `[keybindings]` once was, which its list has the name of. */
    const OLD = [
      NOW,
      "",
      "[appearance]",
      "terminal_font_size = 11",
      "",
      "[keybindings]",
      '"<D-j>" = "show_terminal" # by hand',
      '"<D-k>" = "x"',
    ];

    const bound = (config: Config): Config => ({
      ...config,
      keybindings: parseConfig(
        `${NOW}\n[[keybindings]]\nkeys = "<D-y>"\nin = "global"\ncommand = "show_terminal"\n`,
      ).keybindings,
    });

    it("stops no save of anything else", async () => {
      await saves(
        OLD,
        fontSize(12),
        OLD.map((line) => line.replace("= 11", "= 12")),
        ["keybindings"],
      );
    });

    it("is not replaced by a setting made in its place: the save is refused, says why and what to do, and the file is as it was", async () => {
      const loaded = await open(OLD);
      const before = await readFile(path, "utf8");
      const refused: unknown = await save(
        store,
        loaded.revision,
        fontSize(12)(bound(loaded.config)),
      ).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ConfigError);
      expect((refused as ConfigError).diagnostic).toEqual({
        code: "unread_content",
        path: ["keybindings"],
        hint: `その項目には、DevHub が読み取れない内容が書かれています。上書きすると内容がなくなるため、ファイルは変更していません。残したい内容を移してから、${settingsPath("Advanced")} で keybindings を削除し、もう一度保存してください。`,
      });
      expect((refused as ConfigError).shown).toBe(
        `keybindings: その項目には、DevHub が読み取れない内容が書かれています。上書きすると内容がなくなるため、ファイルは変更していません。残したい内容を移してから、${settingsPath("Advanced")} で keybindings を削除し、もう一度保存してください。`,
      );
      expect(await readFile(path, "utf8")).toBe(before);
      // As it says: deleted, and then saved.
      const { revision, config } = await store.deleteLeftOut(loaded.revision, [
        "keybindings",
      ]);
      const saved = await save(store, revision, bound(config));
      expect(saved.config.keybindings).toHaveLength(1);
      expect(saved.problems).toEqual([]);
    });

    it("is a table or a list with something in it, where the key takes one value; and a list of tables", async () => {
      const notify = (config: Config): Config => ({
        ...config,
        general: {
          ...config.general,
          notify_sound: !config.general.notify_sound,
        },
      });
      const profile = (config: Config): Config => ({
        ...config,
        agent_profiles: parseConfig(
          `${NOW}\n[[agent_profiles]]\nid = "one"\ndisplay_name = "One"\nkind = "codex"\n`,
        ).agent_profiles,
      });
      for (const [lines, change] of [
        [["[general]", "notify_sound = [true]"], notify],
        [["[general.notify_sound]", "loud = true"], notify],
        [["[agent_profiles]", 'id = "one"'], profile],
        [['agent_profiles = ["one"]'], profile],
        [
          ["[editor]", "tab_width = [2]"],
          (config: Config): Config => ({
            ...config,
            editor: parseConfig(`${NOW}\n[editor]\ntab_width = 4\n`).editor,
          }),
        ],
        // A list in a list is no value of a list of values.
        [
          ["[terminal]", 'agent_access = [["read"]]'],
          (config: Config): Config => ({
            ...config,
            terminal: { ...config.terminal, agent_access: ["read"] },
          }),
        ],
      ] as const) {
        const loaded = await open([NOW, ...lines]);
        // It can be deleted, which shows what goes; and its place has no value
        // in force to choose.
        expect(loaded.problems[0]).toMatchObject({
          deletes: expect.any(Array) as unknown,
          goes: expect.any(Array) as unknown,
        });
        expect(loaded.problems[0]?.now).toBeUndefined();
        await expect(
          save(store, loaded.revision, change(loaded.config)),
        ).rejects.toMatchObject({ diagnostic: { code: "unread_content" } });
        expect(await readFile(path, "utf8")).toBe(
          `${[NOW, ...lines].join("\n")}\n`,
        );
      }
    });

    it("is not one wrong value, nor a list of values where the key takes one", async () => {
      const access = (config: Config): Config => ({
        ...config,
        terminal: { ...config.terminal, agent_access: ["read"] },
      });
      for (const [wrong, right] of [
        ["5", '[ "read" ]'],
        ['["read", "no such"]', '["read"]'],
        ["{}", '[ "read" ]'],
      ] as const) {
        const loaded = await open([
          NOW,
          "[terminal]",
          `agent_access = ${wrong}`,
        ]);
        const saved = await save(store, loaded.revision, access(loaded.config));
        expect(saved.problems).toEqual([]);
        expect(saved.config.terminal.agent_access).toEqual(["read"]);
        expect((await readFile(path, "utf8")).replace(/\s/gu, "")).toBe(
          `${NOW}[terminal]agent_access=${right}`.replace(/\s/gu, ""),
        );
      }
      // One whose list is wrong by a value in it, in a part read by hand: a
      // purpose's profiles, given as the one that is there.
      const loaded = await open([
        NOW,
        "[[agent_profiles]]",
        'id = "one"',
        'display_name = "One"',
        'kind = "codex"',
        "[orchestrator.purposes]",
        'quick_text = ["gone"]',
      ]);
      const { quick_text } = parseConfig(
        (await readFile(path, "utf8")).replace("gone", "one"),
      ).orchestrator.purposes;
      const saved = await save(store, loaded.revision, {
        ...loaded.config,
        orchestrator: {
          ...loaded.config.orchestrator,
          purposes: { ...loaded.config.orchestrator.purposes, quick_text },
        },
      });
      expect(saved.problems).toEqual([]);
      expect(saved.config.orchestrator.purposes.quick_text).toEqual(quick_text);
    });

    it("goes with a reset, which has said what goes", async () => {
      const loaded = await open(OLD);
      const reset = await store.resetRows(loaded.revision, ["keybindings"]);
      expect(reset.problems).toEqual([]);
      expect(await readFile(path, "utf8")).not.toContain("<D-j>");
    });
  });

  describe("an entry deleted", () => {
    it("goes, and nothing else does", async () => {
      const loaded = await open([
        NOW,
        "nonsense = 1 # ?",
        "",
        "[appearance]",
        "colour = 1",
        "terminal_font_size = 11",
        'mode = "dusk"',
        "",
        "[terminal]",
        "agent_access = 5",
      ]);
      expect(loaded.problems.map((one) => asSaid(one).deletes)).toEqual(
        [
          ["nonsense"],
          ["terminal.agent_access"],
          ["appearance.colour"],
          ["appearance.mode"],
        ].sort(
          (left, right) =>
            said(loaded).indexOf(left[0]) - said(loaded).indexOf(right[0]),
        ),
      );
      let { revision } = loaded;
      for (const { path: key } of loaded.problems)
        ({ revision } = await store.deleteLeftOut(revision, key!));
      expect(await readFile(path, "utf8")).toBe(
        `${[NOW, "", "[appearance]", "terminal_font_size = 11", "", "[terminal]"].join("\n")}\n`,
      );
      // Without its key a permission is the default.
      expect(store.current()).toMatchObject({
        problems: [],
        config: {
          terminal: { agent_access: defaultConfig().terminal.agent_access },
        },
      });
    });

    it("is every key of a retired kind, and brings back the profile a key DevHub does not know cost", async () => {
      const profile = (id: string, ...more: readonly string[]) => [
        "",
        "[[agent_profiles]]",
        `id = "${id}"`,
        `display_name = "${id}"`,
        'kind = "codex"',
        ...more,
      ];
      const loaded = await open([
        NOW,
        ...profile("one", 'presentation = "tui"'),
        ...profile("two", 'presentation = "gui"', "colour = 1"),
      ]);
      expect(
        loaded.problems
          .map(asSaid)
          .map(({ path: key, deletes }) => [key, deletes]),
      ).toEqual([
        [
          "agent_profiles[0].presentation",
          ["agent_profiles[0].presentation", "agent_profiles[1].presentation"],
        ],
        ["agent_profiles[1].colour", ["agent_profiles[1].colour"]],
      ]);
      const once = await store.deleteLeftOut(loaded.revision, [
        "agent_profiles",
        0,
        "presentation",
      ]);
      expect(once.config.agent_profiles.map((one) => one.id)).toEqual(["one"]);
      const twice = await store.deleteLeftOut(once.revision, [
        "agent_profiles",
        1,
        "colour",
      ]);
      expect(twice.problems).toEqual([]);
      expect(await readFile(path, "utf8")).toBe(
        `${[NOW, ...profile("one"), ...profile("two")].join("\n")}\n`,
      );
    });

    it("is not one with more in it than what is wrong", async () => {
      const loaded = await open([
        NOW,
        "",
        "[[agent_profiles]]",
        'id = "bad"',
        'kind = "no such"',
        "",
        '[extensions."me/a"]',
        "enabled = true",
      ]);
      expect(loaded.problems).toHaveLength(2);
      for (const { deletes, path: key } of loaded.problems) {
        expect(deletes).toBeUndefined();
        await expect(
          store.deleteLeftOut(loaded.revision, key!),
        ).rejects.toThrow("is a key of its own");
      }
    });

    it("says what goes with it where that is more than a value, with no key given in plain text", async () => {
      const goes = async (...lines: readonly string[]) => {
        const { problems } = await open([NOW, ...lines]);
        expect(problems).toHaveLength(1);
        return problems[0]!.goes;
      };
      expect(await goes("nonsense = 1")).toBeUndefined();
      expect(await goes("nonsense = []")).toBeUndefined();
      expect(await goes('nonsense = ["a", "b"]')).toEqual([
        'nonsense = [ "a", "b" ]',
      ]);
      expect(await goes("terminal = 5")).toBeUndefined();
      expect(await goes("[keybindings]", '"<D-j>" = "show_terminal"')).toEqual([
        'keybindings."<D-j>" = "show_terminal"',
      ]);
      expect(await goes("[general]", "notify_sound = [true]")).toEqual([
        "general.notify_sound = [ true ]",
      ]);
      const secret = "sk-not-a-real-one";
      const said = await goes(
        "[nonsense]",
        "size = 3",
        "[nonsense.env]",
        `GH_TOKEN = "${secret}"`,
        'HOME_PAGE = "example.com"',
        "[[nonsense.runs]]",
        `args = ["--token", "${secret}"]`,
        `env = ["GH_TOKEN=${secret}", "SIZE=3"]`,
        `API_KEY = ["${secret}"]`,
      );
      expect(said?.join("\n")).not.toContain(secret);
      expect(said).toEqual([
        "nonsense.size = 3",
        `nonsense.env.GH_TOKEN = "${PLAINTEXT_KEPT}"`,
        'nonsense.env.HOME_PAGE = "example.com"',
        `nonsense.runs[0].args = [ "--token", "${PLAINTEXT_KEPT}" ]`,
        `nonsense.runs[0].env = [ "GH_TOKEN=${PLAINTEXT_KEPT}", "SIZE=3" ]`,
        `nonsense.runs[0].API_KEY = "${PLAINTEXT_KEPT}"`,
      ]);
    });

    it("says which permissions then allow more than they do, and only those", async () => {
      const loosens = async (...lines: readonly string[]) => {
        const { problems } = await open([NOW, ...lines]);
        expect(problems).toHaveLength(1);
        return problems[0]!.loosens;
      };
      expect(await loosens("[terminal]", "agent_access = 5")).toEqual([
        'terminal.agent_access: [] → [ "read", "type" ]',
      ]);
      expect(await loosens("[agents.claude]", 'mode = "no such"')).toEqual([
        `agents.claude.mode: "default" → "${defaultConfig().agents.claude.mode}"`,
      ]);
      expect(await loosens("[web]", 'host = "0.0.0.0"')).toEqual([
        'web.host: "127.0.0.1" →（未設定）ループバックとこのマシンの Tailscale のアドレスで待ち受けます',
      ]);
      // By default it allows nothing.
      expect(defaultConfig().secrets.agent_access).toEqual([]);
      expect(await loosens("[secrets]", "agent_access = 5")).toBeUndefined();
      // No command more is asked before than by default.
      expect(
        await loosens("[agents]", "ask_before_commands = [5]"),
      ).toBeUndefined();
      expect(
        await loosens("[agents]", 'ask_before_commands = [5, "git push"]'),
      ).toHaveLength(1);
      // No permission at all.
      expect(await loosens("[voice]", 'model = "huge"')).toBeUndefined();
      expect(await loosens("[terminal]", "colour = 5")).toBeUndefined();
    });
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
      VERSION,
      "",
      "# Small on this display.",
      "[appearance]",
      "terminal_font_size = 13",
      'terminal_font_family = "SF Mono"',
      "",
      "[runtimes]",
      'git = "/usr/bin/git"   # not the other, on purpose',
      "",
    ].join("\n");
    await writeFile(path, handWritten, { mode: 0o600 });

    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await save(store, loaded.revision, {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminal_font_size: 15 },
    });

    const saved = await readFile(path, "utf8");
    expect(saved).toContain("# My DevHub config. Do not reformat.");
    expect(saved).toContain("# Small on this display.");
    expect(saved).toContain("# not the other, on purpose");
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
        line === VERSION ? `version = ${String(CONFIG_SCHEMA_VERSION)}` : line,
      );
    const positions = written.map((line) => lines.indexOf(line));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));

    // And nothing beside them: what the person left out stays out.
    expect(lines.filter((line) => line.length > 0)).toHaveLength(
      written.length,
    );
    expect(parseConfig(saved).appearance.terminal_font_size).toBe(15);
  });

  it("saves every font family spelling and keeps the comments around it", async () => {
    const handWritten = [
      "# My DevHub config. Do not reformat.",
      VERSION,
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
      const saved = await save(store, loaded.revision, {
        ...loaded.config,
        appearance: {
          ...loaded.config.appearance,
          terminal_font_family: family,
        },
      });

      expect(saved.config.appearance.terminal_font_family).toBe(family);
      const text = await readFile(path, "utf8");
      expect(text).toContain("# My DevHub config. Do not reformat.");
      // Read back through the parser rather than matched as text: a quoted
      // name only survives if the escaping and the parsing agree.
      expect(parseConfig(text).appearance.terminal_font_family).toBe(family);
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
    await save(store, first.revision, defaultConfig());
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

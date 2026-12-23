/**
 * The user's configuration: `~/.config/devhub/settings.toml`.
 *
 * An unknown key is said rather than ignored as a typo, and a save is
 * refused when the file changed underneath it. A read takes every entry it can
 * and leaves out only the ones that are wrong, each said with its key and
 * why (`configReading.ts`): one bad entry never costs the rest of the file. Nor does
 * it stop a write: a write touches only what it changes, so an entry left out
 * stays in the file as the person wrote it, and stays said, until it is given
 * a value DevHub can read or is taken out (`keptEntries.ts`). A file
 * that does not read at all (not TOML, not UTF-8, a schema version this build
 * does not know) leaves the last file that read in effect, with the
 * diagnostic kept, so "still running on the old config" is a state the app can
 * show rather than a silence; that one is not written, there being nothing of
 * it to keep apart. Nothing that depends on this machine (a program
 * on PATH, a file being there) is checked here: that is said where it is used,
 * so a moment's broken environment never costs a setting.
 *
 * There is one file. DevHub reads it and DevHub writes it, and reads it as
 * the current shape: no older file name or shape is folded in or re-read.
 *
 * A save (`configWriting.ts`) keeps the document the person wrote: `tomlDocument.ts` rewrites only
 * the spans whose values actually changed, so comments, grouping, key order and
 * spacing survive.
 */

import { ConfigError } from "./configError.js";
import { plaintextAdded, maskConfig } from "./configSecrets.js";
import {
  actionsOf,
  actionTables,
  actionTwice,
  type ConfiguredAgentAction,
} from "./configTables/agentActions.js";
import {
  withProgram,
  type ConfiguredAgentProfile,
} from "./configTables/agentProfiles.js";
import {
  editorOf,
  editorTables,
  type EditorConfig,
} from "./configTables/editor.js";
import {
  documentOf,
  readValue,
  refuseValue,
  requireTable,
  wrongIn,
} from "./configTables/fileValues.js";
import {
  CONFIG_SCHEMA_VERSION,
  SETTINGS_FILE,
  type FileValues,
} from "./configTables/index.js";
import { sameId } from "./configTables/names.js";
import {
  themesOf,
  themeTables,
  themeTwice,
  type CustomThemeConfig,
} from "./configTables/themes.js";
import { ORCHESTRATOR_LAUNCH_ID, presentationOf } from "./agentProfile.js";
import type { ProfileLocations } from "./profile.js";
import { refusedKeysIn, refusal } from "./retiredKeys.js";
import {
  documentChanges,
  documentLines,
  withoutHidden,
  type SettingChange,
} from "./settingsDiff.js";
import {
  DEFAULT_THEME_SELECTION,
  parseThemeSelection,
  type ThemeSelection,
} from "./themes/theme.js";
import { parseTomlValue } from "./tomlSource.js";
import { TomlSyntaxError } from "./tomlValue.js";
import type { TomlValue } from "./tomlValue.js";

/**
 * The settings: what the file says (`SETTINGS_FILE`), but for the parts that
 * are read as something else than they are written as.
 */
export interface Config
  extends Omit<
    FileValues,
    "themes" | "editor" | "language" | "agent_actions" | "agent_profiles"
  > {
  /** `[themes.<name>]`: the file's own colour themes, in file order. */
  readonly themes: readonly CustomThemeConfig[];
  /** `[editor]` and `[language.<id>.editor]`. */
  readonly editor: EditorConfig;
  readonly agent_actions: readonly ConfiguredAgentAction[];
  readonly agent_profiles: readonly ConfiguredAgentProfile[];
}

/**
 * The configuration a non-default profile actually runs on.
 *
 * `runtimes.tmux_socket_name` is the one setting a person can write that would
 * undo the separation a profile exists for: a development DevHub whose
 * settings were seeded from the production one carries
 * `tmux_socket_name = "devhub"`, and two DevHubs on one tmux server manage each
 * other's sessions.
 *
 * The profile wins, rather than the app refusing to start. Refusing would be
 * correct if the setting were a request DevHub could not honour, but it is
 * not: separation is the whole meaning of asking for a second profile, so the
 * profile's socket *is* what was asked for, and a shared settings file that
 * names the production socket is the ordinary case rather than a mistake to
 * report. The override is logged so that "my socket name is ignored here" is
 * something the person is told rather than something they discover.
 */
export function withProfileRuntimes(
  config: Config,
  locations: ProfileLocations,
): { config: Config; overriddenSocketName?: string } {
  if (
    locations.isDefault ||
    config.runtimes.tmux_socket_name === locations.tmuxSocketName
  ) {
    return { config };
  }
  return {
    config: {
      ...config,
      runtimes: {
        ...config.runtimes,
        tmux_socket_name: locations.tmuxSocketName,
      },
    },
    overriddenSocketName: config.runtimes.tmux_socket_name,
  };
}

/**
 * A profile under the orchestrator's own id DevHub runs without
 * (`withoutReservedProfile`), with the purposes and whether `[claude]
 * accounts` named it: those are taken out with it.
 */
export interface SetAsideProfile {
  readonly profile: ConfiguredAgentProfile;
  readonly purposes: readonly string[];
  readonly account: boolean;
}

/**
 * The settings as DevHub runs on them, without a profile the file gives the
 * orchestrator's own id (`ORCHESTRATOR_LAUNCH_ID`): that one is set aside —
 * not offered, never started, named by no purpose and no account, since a
 * launch under that id is the orchestrator's — and a standing notice says so
 * (`reservedProfileProblem`), as for a profile with a key in plain text.
 * The file keeps it, and so does the Settings window, which edits the file.
 */
export function withoutReservedProfile(config: Config): {
  readonly config: Config;
  readonly setAside?: SetAsideProfile;
} {
  const profile = config.agent_profiles.find(
    (one) => one.id === ORCHESTRATOR_LAUNCH_ID,
  );
  if (profile === undefined) return { config };
  const named = Object.entries(config.orchestrator.purposes).filter(([, ids]) =>
    (ids ?? []).includes(ORCHESTRATOR_LAUNCH_ID),
  );
  const purposes = Object.fromEntries(
    Object.entries(config.orchestrator.purposes).flatMap(([purpose, ids]) => {
      const kept = (ids ?? []).filter((id) => id !== ORCHESTRATOR_LAUNCH_ID);
      return kept.length === 0 ? [] : [[purpose, kept]];
    }),
  );
  const setAside: SetAsideProfile = {
    profile,
    purposes: named.map(([purpose]) => purpose),
    account: config.claude.accounts.includes(ORCHESTRATOR_LAUNCH_ID),
  };
  return {
    config: {
      ...config,
      agent_profiles: config.agent_profiles.filter((one) => one !== profile),
      claude: {
        ...config.claude,
        accounts: config.claude.accounts.filter(
          (id) => id !== ORCHESTRATOR_LAUNCH_ID,
        ),
      },
      orchestrator: { ...config.orchestrator, purposes },
    },
    setAside,
  };
}

/** Which theme each appearance wears, as `[appearance] theme` says. */
export function themeSelectionOf(config: Config): ThemeSelection {
  const selection = parseThemeSelection(config.appearance.theme);
  // `validateConfig` refused anything else before this config existed.
  return "problem" in selection
    ? (parseThemeSelection(DEFAULT_THEME_SELECTION) as ThemeSelection)
    : selection;
}

/** The settings of a file that says nothing. */
export function defaultConfig(): Config {
  return interpretConfig({ version: CONFIG_SCHEMA_VERSION });
}

/**
 * What `after` changes of `before`, two configurations of `settings.toml`,
 * key by key (`settingsDiff.ts`): by the document that states every key of
 * each. A value the Settings window is never sent (`maskConfig`)
 * is not shown here either: its key is named, and that it changed.
 */
export function configChanges(before: Config, after: Config): SettingChange[] {
  return withoutHidden(
    documentChanges(configDocument(before), configDocument(after)),
    configDocument(maskConfig(before)),
    configDocument(maskConfig(after)),
  );
}

/**
 * `configChanges` in lines, as they are shown; none exactly when the two
 * configurations are the same settings (`documentLines`).
 */
export function configLines(before: Config, after: Config): string[] {
  return documentLines(
    configDocument(before),
    configDocument(after),
    configChanges(before, after),
  );
}

/**
 * `config` as settings to be written: each value one its declaration takes,
 * the rules between two parts of the file, and nothing added that the file
 * may have but is not given (`checkAdded`), to what it says now (`written`).
 */
export function validateConfig(config: Config, written?: Config): void {
  const wrong = wrongIn(SETTINGS_FILE, fileValues(config), []);
  if (wrong !== undefined) refuseValue(wrong.refusal, wrong.path);
  checkBetweenParts(config);
  checkAdded(config, written);
}

/** The rules between what two parts of the file say, or two entries of what the file has by name. */
function checkBetweenParts(config: Config): void {
  const theme = themeTwice(config.themes);
  if (theme !== undefined)
    refuseValue({ code: "duplicate_identity" }, ["themes", theme]);
  const action = actionTwice(config.agent_actions);
  if (action !== undefined)
    refuseValue(
      { code: "duplicate_identity", hint: sameId(action.path, action.other) },
      action.path,
    );
  const kindOf = (id: string) =>
    config.agent_profiles.find((profile) => profile.id === id)?.kind;
  // Each account is a Claude profile: its own CLAUDE_CONFIG_DIR, its sign-in.
  if (config.claude.accounts.some((id) => kindOf(id) !== "claude"))
    refuseValue(
      {
        code: "invalid_claude",
        hint: '書けるのは、kind = "claude" のエージェントプロファイルの id だけです。',
      },
      ["claude", "accounts"],
    );
  // Each purpose names some of the profiles: said here, not at the first
  // start. The orchestrator's side starts GUI agents only.
  for (const [purpose, ids] of Object.entries(config.orchestrator.purposes))
    for (const id of ids ?? []) {
      const kind = kindOf(id);
      if (kind === undefined || presentationOf(kind) !== "gui")
        refuseValue({ code: "invalid_orchestrator_purpose" }, [
          "orchestrator",
          "purposes",
          purpose,
        ]);
    }
}

/**
 * What a file may have and still loads, DevHub running without that one
 * profile, but a save does not add: a profile under the orchestrator's own id
 * (`withoutReservedProfile`), and a key in plain text, which would be in the
 * file and on every launch's command line (`plaintextSecretsProblem` refuses
 * the profile's start, and the Orchestrator's sessions'). So an upgrade costs
 * one profile, never the whole file; and a save of other settings keeps what
 * the file already says of them.
 */
function checkAdded(config: Config, written?: Config): void {
  const profiles = written?.agent_profiles ?? [];
  for (const [index, profile] of config.agent_profiles.entries()) {
    const at = ["agent_profiles", index];
    const before = profiles.find(({ id }) => id === profile.id);
    if (profile.id === ORCHESTRATOR_LAUNCH_ID && before === undefined)
      refuseValue({ code: "reserved_profile_id" }, [...at, "id"]);
  }
  const added = plaintextAdded(config, written);
  if (added !== undefined) refuseValue({ code: added.code }, added.path);
}

/** What the file literally says, before any of it means anything. */
export function parseConfigText(input: string): Record<string, unknown> {
  try {
    return parseTomlValue(input);
  } catch (error) {
    throw new ConfigError({
      code: "parse",
      location:
        error instanceof TomlSyntaxError &&
        error.line !== undefined &&
        error.column !== undefined
          ? { line: error.line, column: error.column }
          : undefined,
    });
  }
}

/** Decode one config document. Anything the shape does not allow throws. */
export function parseConfig(input: string): Config {
  return interpretConfig(parseConfigText(input));
}

/** The same, from a table that has already been read (and possibly merged). */
export function interpretConfig(document: unknown): Config {
  const config = configOf(document);
  checkBetweenParts(config);
  return config;
}

/** What `document` says, each part of it what its declaration takes, not yet held to the rules between them (`checkBetweenParts`). */
export function configOf(document: unknown): Config {
  const table = requireTable(document, []);
  // Every key refused by name at once, before any other key is looked at.
  const refused = refusedKeysIn(table);
  if (refused.length > 0) throw refusal(refused);
  // A file that does not say which DevHub's words it is in is not read.
  if (table["version"] === undefined)
    refuseValue({ code: "unsupported_version" }, ["version"]);
  const { themes, editor, language, agent_actions, agent_profiles, ...rest } =
    readValue(SETTINGS_FILE, table, []) as FileValues;
  return {
    ...rest,
    themes: themesOf(themes),
    editor: editorOf({ editor, language }),
    agent_actions: actionsOf(agent_actions),
    agent_profiles: agent_profiles.map(withProgram),
  };
}

/** `config` as the file has it (`configOf`, the other way). */
function fileValues({
  themes,
  editor,
  agent_actions,
  ...rest
}: Config): FileValues {
  return {
    ...rest,
    themes: themeTables(themes),
    ...editorTables(editor),
    agent_actions: actionTables(agent_actions),
  };
}

/**
 * `config` as a document: every key that has a value, a default too, in the
 * file's own shape. Two configurations are compared through it
 * (`configChanges`), and a save asks it what a file means and is to mean; it
 * is not what a file says (`documentToWrite`). A key that is not here has no
 * value: nothing stands for it in the file.
 */
export function configDocument(config: Config): Record<string, TomlValue> {
  return documentOf(SETTINGS_FILE, fileValues(config)) as Record<
    string,
    TomlValue
  >;
}

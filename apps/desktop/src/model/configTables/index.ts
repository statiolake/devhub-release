/**
 * `settings.toml`, whole: each `[table]` and each list of things declared
 * here, once, in the order the file is written.
 *
 * Its own module: a page imports the one table whose rows it draws
 * (`appearance.ts`), and does not load the others.
 */

import { AGENT_ACTIONS } from "./agentActions.js";
import { AGENT_PROFILES } from "./agentProfiles.js";
import { AGENTS } from "./agents.js";
import { APPEARANCE } from "./appearance.js";
import { BROWSER } from "./browser.js";
import { CLAUDE } from "./claude.js";
import { CREDENTIALS } from "./credentials.js";
import {
  setting,
  type ConfigPart,
  type ConfigSetting,
  type DeclaredKey,
  type RefusedKey,
  type ValuesOf,
} from "./declare.js";
import { EDITOR, LANGUAGE_PART, type EditorTables } from "./editor.js";
import { EXTENSIONS } from "./extensions.js";
import { GENERAL } from "./general.js";
import { KEYBINDINGS } from "./keybindings.js";
import { ORCHESTRATOR } from "./orchestrator.js";
import { PROJECTS } from "./projects.js";
import { RUNTIMES } from "./runtimes.js";
import { SCRATCH } from "./scratch.js";
import { SECRETS } from "./secrets.js";
import { SSH } from "./ssh.js";
import { TERMINAL } from "./terminal.js";
import { THEMES } from "./themes.js";
import { VOICE } from "./voice.js";
import { WEB } from "./web.js";
import { WORKSPACE_SOURCES } from "./workspaceSources.js";

/**
 * The shape this build writes.
 *
 * A file of any readable version is read as this shape: what it says is what
 * it means. Nothing is re-read the way an older build would have read it.
 */
export const CONFIG_SCHEMA_VERSION = 4;
/** The first version whose words this build still knows. */
const OLDEST_READABLE_VERSION = 1;

const VERSION = setting(
  {
    type: "number",
    integer: true,
    minimum: OLDEST_READABLE_VERSION,
    maximum: CONFIG_SCHEMA_VERSION,
  },
  {
    default: CONFIG_SCHEMA_VERSION,
    // Refused, not half-understood: a version this build does not know.
    refused: () => ({ code: "unsupported_version" }),
    // What the file says it is is not what it is read as.
    kept: () => CONFIG_SCHEMA_VERSION,
    rule: (version) =>
      version === CONFIG_SCHEMA_VERSION
        ? undefined
        : { code: "unsupported_version" },
    means: `ファイルの形。DevHub は version ${String(OLDEST_READABLE_VERSION)} から ${String(CONFIG_SCHEMA_VERSION)} のファイルを今の形として読み（古い DevHub の読み方で読み直すことはない）、${String(CONFIG_SCHEMA_VERSION)} で書く。どのファイルにもなければならない。そのままにしておく。`,
    example: CONFIG_SCHEMA_VERSION,
  },
);

/** The file: what is declared of each key of its top level, under the key. */
export const SETTINGS_FILE = {
  keys: {
    version: VERSION,
    general: GENERAL,
    runtimes: RUNTIMES,
    appearance: APPEARANCE,
    themes: THEMES,
    terminal: TERMINAL,
    editor: EDITOR,
    language: LANGUAGE_PART,
    extensions: EXTENSIONS,
    voice: VOICE,
    browser: BROWSER,
    web: WEB,
    keybindings: KEYBINDINGS,
    workspace_sources: WORKSPACE_SOURCES,
    scratch: SCRATCH,
    projects: PROJECTS,
    orchestrator: ORCHESTRATOR,
    agents: AGENTS,
    claude: CLAUDE,
    secrets: SECRETS,
    credentials: CREDENTIALS,
    ssh: SSH,
    agent_actions: AGENT_ACTIONS,
    agent_profiles: AGENT_PROFILES,
  },
} as const satisfies {
  readonly keys: { readonly version: ConfigSetting } & Readonly<
    Record<string, ConfigSetting | ConfigPart>
  >;
};

/** Whether the file declares something at `path`: a value, one it refuses by name, or a table of them. */
export function settingsFileHas(path: readonly string[]): boolean {
  let at: DeclaredKey | RefusedKey | undefined = SETTINGS_FILE;
  for (const key of path) {
    if (at === undefined) return false;
    if ("keys" in at)
      at = Object.hasOwn(at.keys, key) ? at.keys[key] : undefined;
    else if ("each" in at) at = at.each;
    // Whatever is in a value, or in what is refused, is its own.
    else return true;
  }
  return at !== undefined;
}

/** What a file says, by its own tables and lists. The keys of the Editor's two are made of its settings, so their type is said (`EditorTables`). */
export type FileValues = Omit<
  ValuesOf<typeof SETTINGS_FILE>,
  keyof EditorTables
> &
  EditorTables;

/**
 * The user's configuration: `~/.config/devhub/settings.toml`.
 *
 * A port of `crates/devhub-app-core/src/config/mod.rs`. The rules that matter
 * are kept: unknown keys are an error rather than an ignored typo, and a save
 * is refused when the file changed underneath it. A read takes every entry it
 * can and leaves out only the ones that are wrong, each said with its key and
 * why (`readConfig`): one bad entry never costs the rest of the file. A file
 * that does not read at all (not TOML, not UTF-8, a schema version this build
 * does not know) leaves the last file that read in effect, with the
 * diagnostic kept, so "still running on the old config" is a state the app can
 * show rather than a silence. Nothing that depends on this machine (a program
 * on PATH, a file being there) is checked here: that is said where it is used,
 * so a moment's broken environment never costs a setting.
 *
 * There is one file. DevHub reads it and DevHub writes it, and reads it as
 * the current shape: no older file name or shape is folded in or re-read.
 *
 * A save keeps the document the person wrote: `tomlDocument.ts` rewrites only
 * the spans whose values actually changed, so comments, grouping, key order and
 * spacing survive — the same guarantee `toml_edit` gave the Rust.
 */

import {
  FILE_SETTINGS,
  LANGUAGE_FILE_SETTINGS,
  filePath as editorFilePath,
} from "./editorSettings.js";
import {
  LANGUAGE_ID,
  LANGUAGE_SECTION,
  type SettingDeclaration,
} from "./settingLayers.js";
import { checkValue } from "./schema.js";
import {
  DEFAULT_SSH_CONFIG,
  SSH_CONFIG_KEYS,
  SSH_KEY_SCHEMA,
  sshAgentProblem,
  sshKeyProblem,
  sshReferences,
  type SshConfig,
  type SshKeyEntry,
} from "./sshKeys.js";
import { createHash } from "node:crypto";
import { injectedTextProblem } from "./injectedTexts.js";
import { constants, existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ACTION_TRIGGERS,
  BUILT_IN_ACTIONS,
  isSmartButtonTrigger,
  type AgentActionTrigger,
} from "./agentActions.js";
import { checkKeybindings, type KeybindingSpec } from "./keybindings.js";
import {
  dateTemplateAmbiguity,
  dateTemplateBracketsBalance,
} from "./dateTemplate.js";
import { DEFAULT_SCRATCH_DAILY, scratchDailyProblem } from "./scratchDay.js";
import {
  DEFAULT_ORCHESTRATOR,
  DEFAULT_ORCHESTRATOR_EVENTS,
  ORCHESTRATOR_AUTO_OFF_KEYS,
  ORCHESTRATOR_GITHUB_KEYS,
  ORCHESTRATOR_KEYS,
  PURPOSES,
  isPurpose,
  type Purpose,
  ORCHESTRATOR_TIMER_KEYS,
  orchestratorDocument,
  orchestratorProblem,
  RETIRED_EVENT_TYPES,
  retiredEventPattern,
  type OrchestratorConfig,
  type OrchestratorTimerConfig,
} from "./orchestratorSettings.js";
import {
  BUILT_IN_CLI_DEFAULTS,
  CLI_NAMES,
  cliStartProblem,
  type CliName,
  type CliStart,
} from "./cliDefaults.js";
import { parseProjectWorkflows } from "./projectWorkflow.js";
import { isValidFontFamily } from "./fontFamily.js";
import {
  DEFAULT_MAC_OPTION_IS_META,
  isMacOptionIsMeta,
  type MacOptionIsMeta,
} from "./macOption.js";
import {
  DEFAULT_RESUME_MESSAGE,
  resumeMessageProblem,
} from "./conversation.js";
import {
  AGENT_PROFILE_KINDS,
  maskPlaintext,
  ORCHESTRATOR_LAUNCH_ID,
  PLAINTEXT_KEPT,
  SECRET_ARGUMENT_FLAGS,
  plaintextSecrets,
  unmaskPlaintext,
  launchPresentation,
  type AgentPresentation,
  type AgentProfileKind,
} from "./domain.js";
import { currentProfile, type ProfileLocations } from "./profile.js";
import {
  MIGRATE_SECRETS,
  MIGRATED_NAMESPACE,
  SAVE_CLIPBOARD_AS_SECRET,
  secretRefProblem,
  secretSourceProblem,
} from "./secretRef.js";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from "./terminalZoom.js";
import { isHexColor } from "./themes/color.js";
import {
  DEFAULT_VOICE_MODEL,
  isVoiceModelId,
  type VoiceModelId,
} from "../ipc/voice.js";
import { parseHostGrants } from "../ipc/extensionManifest.js";
import { USER_SETTINGS } from "./workspaceSettings.js";
import {
  isLspClientFeature,
  isRootMarkerGlob,
  type LspClientFeature,
} from "../ipc/extensionHost.js";
import {
  CUSTOM_THEME_KEYS,
  DEFAULT_THEME_SELECTION,
  completeTheme,
  parseThemeSelection,
  type Theme,
  type ThemeSelection,
} from "./themes/theme.js";
import {
  parseTomlValue,
  renderTomlDocument,
  TomlSyntaxError,
  updateTomlDocument,
  type TomlValue,
} from "./tomlDocument.js";
import { DEFAULT_NOTICE_SECONDS } from "../ipc/contract.js";
import { TERMINAL_ACCESSES, type TerminalAccess } from "./terminalModes.js";
import {
  grantsOf,
  isBrowserGrant,
  isProgramGrant,
  type BrowserGrant,
  type ProgramGrant,
} from "./browserAccess.js";

/**
 * The shape this build writes.
 *
 * A file of any readable version is read as this shape: what it says is what
 * it means. Nothing is re-read the way an older build would have read it.
 */
export const CONFIG_SCHEMA_VERSION = 4;

/** The oldest version number a file may carry; read as the current shape. */
const OLDEST_READABLE_VERSION = 1;

export const CONFIG_FILE_NAME = "settings.toml";

/**
 * Settings files by names DevHub no longer reads, and what each was: not
 * read, and said where found (`retiredConfigFiles`), so a file left behind
 * is not quietly ignored. The same rule as the settings tree's
 * `RETIRED_LAYER_FILES`.
 */
export const RETIRED_CONFIG_FILES: Readonly<Record<string, string>> = {
  "config.toml": "the one settings file of a DevHub from before settings.toml",
  "settings.local.toml":
    "the per-machine half the settings were once split into",
};

/** What is said of a settings file found by its retired name `name`. */
export function retiredConfigFileText(name: string): string {
  const what = RETIRED_CONFIG_FILES[name];
  if (what === undefined) throw new Error(`${name} is not a retired file name`);
  return `not read: ${what}. DevHub reads ${CONFIG_FILE_NAME} alone; move what you still want into it, and delete this file`;
}

/** The retired settings files (`RETIRED_CONFIG_FILES`) in `directory`, by path. */
export function retiredConfigFiles(directory: string): string[] {
  return Object.keys(RETIRED_CONFIG_FILES)
    .map((name) => join(directory, name))
    .filter((path) => existsSync(path));
}

/** The file the configuration is in: the one DevHub reads and writes. */
export interface ConfigPaths {
  readonly file: string;
  /** The settings tree's person layer beside `file` (`USER_SETTINGS`). */
  readonly editorSettings?: string;
}

function decodeUtf8(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ConfigError({ code: "invalid_utf8" });
  }
}

/**
 * Where the settings live.
 *
 * `~/.config/devhub/` for the default profile, `~/.config/devhub-<profile>/`
 * for any other, and `$XDG_CONFIG_HOME` in place of `~/.config` when it says
 * so. The directory is not spelled here: `profile.ts` derives it along with
 * every other location a profile decides, so a second DevHub cannot end up
 * separated everywhere but its settings.
 */
export function defaultConfigPaths(
  home: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ConfigPaths {
  const directory = currentProfile(home, environment).configDirectory;
  return {
    file: join(directory, CONFIG_FILE_NAME),
    editorSettings: join(directory, USER_SETTINGS),
  };
}

export const DEFAULT_EXCLUDE_NAMES: readonly string[] = [
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".cache",
];

const DEFAULT_SHELL = "/bin/zsh";
const DEFAULT_GIT = "git";
const DEFAULT_OP = "op";
const DEFAULT_TMUX_SOCKET = "devhub";
const DEFAULT_FONT_FAMILY = "ui-monospace";
const MAX_TERMINAL_MARGIN = 64;
/** The space round a terminal's text unless the person sets one: the card's inset. */
export const DEFAULT_TERMINAL_MARGIN = 8;

export type WorkspaceKind = "directory" | "git_repository" | "git_worktree";

export interface FilesystemSource {
  readonly type: "filesystem";
  readonly id: string;
  readonly path: string;
  readonly min_depth: number;
  readonly max_depth?: number;
  readonly kinds: readonly WorkspaceKind[];
  readonly include_hidden: boolean;
  readonly exclude_names: readonly string[];
}

export interface CommandSource {
  readonly type: "command";
  readonly id: string;
  readonly command: readonly string[];
  readonly timeout_ms: number;
}

/**
 * One folder, named by today's date: `~/workspace/daily/YYYY/MMDD`.
 *
 * The tokens and their meanings are in `model/dateTemplate.ts`. There is no
 * depth and no walk, because there is nothing to search: the template names
 * exactly one folder, and that folder is today's.
 *
 * `create_if_missing` is what makes it useful on the day it matters. A daily
 * folder does not exist until something makes it, and the moment a person
 * wants it is the moment before it exists — so the row is offered anyway, and
 * choosing it makes the folder. Turned off, the source is simply silent on any
 * day the folder is not there yet.
 */
export interface DateSource {
  readonly type: "date";
  readonly id: string;
  readonly path: string;
  readonly create_if_missing: boolean;
}

export type WorkspaceSource = FilesystemSource | CommandSource | DateSource;

export type { AgentProfileKind };

/**
 * The program a known kind runs when the file does not name one.
 *
 * For Codex and Claude this is the kind's own name, which is why nobody has to
 * write a `command` for them. Cursor is the reason this is a function rather
 * than the identity: its kind is `cursor` and its program is `cursor-agent`.
 *
 * The distinction is not pedantic. `cursor` is itself a real command on any
 * machine with the editor installed — it opens the editor — so defaulting to
 * the kind's name would not have failed loudly with "command not found". It
 * would have started the wrong program, only for the people who left the
 * command out, and the pane would have shown something that was never an Agent
 * while the sidebar waited for a screen the manifest describes.
 */
export function defaultCommandForKind(
  kind: Exclude<AgentProfileKind, "custom" | "acp">,
): string {
  return kind === "cursor" ? "cursor-agent" : kind;
}

/**
 * What DevHub says to an Agent when it takes an action on the person's behalf.
 *
 * **The trigger is data now, not a lookup.** It used to be inferred from the id
 * — an id DevHub shipped had the trigger DevHub shipped it with, and everything
 * else was an Issue action — which meant a person could not write a second
 * commit button, and meant the file's shape did not say what it meant. It is
 * spelled in the file (`[agent_actions.commit.tidy_up]`) and read from there.
 *
 * See `model/agentActions.ts` for the triggers, the variables each one offers
 * and the skill notation.
 */
export interface ConfiguredAgentAction {
  /** What fires it: the Issue flow, or one of the workspace's own buttons. */
  readonly trigger: AgentActionTrigger;
  readonly id: string;
  readonly display_name: string;
  readonly template: string;
  /**
   * Whether the wording is put in front of the person before it is sent.
   *
   * True by default, and per action rather than per place it is fired from: a
   * template is a sentence somebody wrote once and may be right every time
   * ("commit what is here") or worth a look every time ("implement this
   * Issue"), and that is a property of the wording, not of the button. The
   * caller never chooses — it queues an intent and this decides which state
   * that intent starts in (`main/agent/injection.ts`).
   */
  readonly confirm_before_send: boolean;
  /**
   * Whether a Smart Button is drawn for it while its trigger's condition holds.
   *
   * True by default. Off, the action is still in the Agent actions sheet
   * (`Cmd+Q Shift+A`), which lists every action whatever this says — it is
   * about the pane offering it unasked, not about whether it exists. Only a
   * Smart Button trigger has it: the Issue flow is not a button, and an Issue
   * action's is always `false` and never written or read.
   */
  readonly button: boolean;
  /**
   * Whether this action exists at all.
   *
   * The way a person removes one DevHub ships. Built-ins are merged in by id
   * rather than listed by the file, which is what stops a file written before
   * an action existed from deleting it — the bug that lost the three shortcut
   * buttons from every configuration that had ever been saved. The cost of that
   * is that "not mentioned" can no longer mean "gone", so being gone is said
   * out loud.
   */
  readonly enabled: boolean;
  /**
   * Where it sits among the actions with its trigger.
   *
   * A number rather than the file's key order, because a table's keys are a set
   * — TOML says nothing about their order surviving a rewrite — and the order
   * of four buttons in a row is something a person arranges and expects to keep.
   */
  readonly order: number;
}

export interface ConfiguredAgentProfile {
  readonly id: string;
  readonly display_name: string;
  readonly kind: AgentProfileKind;
  /**
   * The program tmux runs as the Agent's session command.
   *
   * Absent in the file means the kind's own name, which is what the two
   * shipped profiles want and why nobody has to write it. It is separate from
   * `kind` because the two answer different questions: this one is what to
   * start, and `kind` is whose screen it is — which is the only thing status
   * detection can be keyed on.
   */
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /**
   * Variables whose values are secrets, each by its reference
   * (`model/secretRef.ts`): `{ CURSOR_API_KEY = "devhub://local/cursor-api-key" }`.
   * DevHub resolves each at every start of the profile's program and hands it
   * over in a file the program's launch reads and deletes before it starts
   * (`main/secrets/secretLaunch.ts`), so a value is never in an argv, a log
   * or the settings. A variable is in `env` or here, never both. Absent: none.
   */
  readonly secret_env?: Readonly<Record<string, string>>;
  /**
   * Kept out of the person's agent-start pickers and menus: a profile for
   * `[orchestrator.purposes]` and the orchestrator's starts only (the
   * leader still sees it in `profile list`). Absent: shown.
   */
  readonly hidden?: boolean;
  /**
   * What it is good and bad at, in a short line: what the leader chooses a
   * member's profile by at each start, beside what its plan has left
   * (`devhub --tell profile list`, and a start's refusal that lists them).
   */
  readonly description?: string;
  /**
   * The model Claude's server-side advisor tool consults (`--advisor`), for a
   * `claude` profile: a Sonnet agent that asks Opus. Absent: no advisor.
   */
  readonly advisor?: string;
  /**
   * `bare = true`: its sessions start with no tools and the least of a
   * system prompt — no CLAUDE.md, settings, MCP servers, skills or hooks,
   * none of DevHub's own instructions — for questions that need only words,
   * as fast and cheap as the model answers (`docs/agent-gui.md`, "Bare
   * profiles"). The model and effort stay the profile's. Claude and Codex,
   * GUI only. Absent: false.
   */
  readonly bare?: boolean;
}

export interface AgentsConfig {
  /**
   * Whether a GUI Agent a usage limit stopped is gone on with once the limit
   * has reset: `resume_after_limit_message` is written for the person then.
   */
  readonly resume_after_limit: boolean;
  /** What is written: never empty (`resumeMessageProblem`). */
  readonly resume_after_limit_message: string;
  /**
   * Whether an idle GUI Claude Agent's conversation is compacted (`/compact`)
   * shortly before its prompt cache expires, so the next message does not
   * re-write the whole conversation into the cache. On by default (also for
   * a config without the key); the compaction itself costs tokens, so
   * conversations under `auto_compact_min_tokens` are left alone.
   */
  readonly auto_compact_before_cache_expiry: boolean;
  /** How long before the cache expires it is compacted, in seconds (> 0). */
  readonly auto_compact_lead_seconds: number;
  /** The least context, in tokens, a conversation needs to be worth compacting (>= 0). */
  readonly auto_compact_min_tokens: number;
  /**
   * How long, in seconds, a GUI Agent's CLI may sit with nothing going on
   * before DevHub stops it, and everything it started, to free its memory —
   * whatever the CLI or the context's size; a CLI whose prompt cache goes
   * cold sooner (Claude) is stopped then (`docs/agent-gui.md`, "Asleep").
   * The conversation stays; the next message starts the CLI again on its
   * session. 0 never does, by the cache or after a compaction either (>= 0).
   */
  readonly sleep_idle_after_seconds: number;
  /**
   * How many turns the members of a Workspace's group chat may start by
   * `group ask` in one round, as its control starts (`docs/group-chat.md`).
   * A whole number, 0 or more; the control keeps the person's last choice.
   */
  readonly group_budget: number;
  /**
   * `[agents.claude]` / `[agents.codex]`: the model, effort and permission
   * mode every new session of that CLI starts on, unless the Agent's
   * command line names its own (`model/cliDefaults.ts`).
   */
  readonly claude: CliStart;
  readonly codex: CliStart;
}

/**
 * The presentation a profile's Agents are launched in: DevHub's conversation
 * view wherever its kind has one, else its CLI's own screen in a terminal
 * (`launchPresentation`). Neither the settings nor a launch chooses it
 * (statiolake/project-items#337). The one place that answer is worked out.
 */
export function profilePresentation(
  profile: Pick<ConfiguredAgentProfile, "kind">,
): AgentPresentation {
  return launchPresentation(profile.kind);
}

export interface GeneralConfig {
  readonly import_login_environment: boolean;
  /**
   * Notify (an OS notification) when an Agent of the person's finishes or
   * needs them, and when an escalation reaches them
   * (`main/shell/agentNotifications.ts`, `escalationNotifications.ts`).
   */
  readonly notify_on_idle: boolean;
  /** Play a sound with that notification. */
  readonly notify_sound: boolean;
  /**
   * How long one of DevHub's own notices stays on screen before it hides
   * itself into the notification history, in seconds. `0` never hides one. See
   * `shell/toasts/autoHide.ts`.
   */
  readonly notice_seconds: number;
  /**
   * How long a command in a Workspace terminal may print nothing before the
   * Sidebar counts it as finished, in seconds. `0` never counts a quiet
   * command as finished. See `main/terminal/paneActivity.ts`.
   */
  readonly terminal_idle_seconds: number;
}

export interface RuntimeConfig {
  readonly shell: string;
  readonly git: string;
  /** The person's 1Password CLI (`main/secrets/sources/op.ts`). */
  readonly op: string;
  readonly tmux_socket_name: string;
  readonly tmux_args: readonly string[];
}

/**
 * The three appearances DevHub can run in, and the only values `appearance.mode`
 * takes.
 *
 * One list, exported, because three places have to agree on it: the config
 * validator, the Settings popup that offers the choice, and the main-process
 * mapping onto Electron's `themeSource`. A fourth spelling of the same three
 * words is how a value becomes selectable in the UI and rejected by the loader.
 */
export const APPEARANCE_MODES: readonly string[] = ["auto", "light", "dark"];

/**
 * The two kinds of chrome the one window can be built with.
 *
 * `shown` gives DevHub a title bar it draws itself: a full-width band at the
 * top of the window in the Sidebar's own colour, carrying the traffic lights
 * at its leading end and the window's name in its middle. `hidden` is no bar
 * at all — the lights over the Sidebar's top corner, and the Sidebar doubling
 * as the window's handle.
 *
 * The window is built the same way for both. `titleBarStyle: "hiddenInset"`
 * is a transparent native bar with the lights inset and no title text of its
 * own, which is the only shape a bar the *page* paints can live in: a real
 * macOS bar is painted by the window server in the system's colour, and no
 * amount of CSS underneath it will make it the Sidebar's. So the whole of the
 * difference between the two is in the page — see `data-title-bar`.
 *
 * It is one list for the same reason `APPEARANCE_MODES` is: the validator, the
 * Settings popup and the page's `data-title-bar` all have to agree, and a
 * fourth spelling is how a value becomes selectable in one place and rejected
 * in another.
 */
export const TITLE_BAR_MODES: readonly string[] = ["shown", "hidden"];

/** What `title_bar` says, once it is known to be one of the two. */
export type TitleBarMode = "shown" | "hidden";

const DEFAULT_TITLE_BAR: TitleBarMode = "shown";

/** `appearance.title_bar`, as the one window option it is. */
export function titleBarModeOf(config: Config): TitleBarMode {
  return config.appearance.titleBar === "hidden" ? "hidden" : "shown";
}

export interface AppearanceConfig {
  /**
   * Whether DevHub draws a title bar at the top of the window. See
   * `TITLE_BAR_MODES`.
   *
   * Read once, when the window is made, because the geometry of everything
   * else follows from it; changing it takes a relaunch, which the Settings row
   * says.
   */
  readonly titleBar: string;
  /**
   * Which appearance DevHub runs in: `auto`, `light` or `dark`.
   *
   * Not a palette. This is the answer DevHub gives the OS — it decides what
   * Electron reports the system appearance to be, for every native surface and
   * every page in the process — and
   * so which half of `theme` DevHub wears. See `shell/appearanceMode.ts`.
   */
  readonly mode: string;
  /**
   * `[appearance] theme`: the colour theme DevHub wears — one name, or
   * `light:<name>,dark:<name>` as Ghostty spells it. A built-in theme or a
   * `[themes.<name>]` of the file's own (`model/themes/theme.ts`). DevHub's
   * window, its terminals and the Editor are all derived from it.
   * Kept as written; `themeSelectionOf` reads it.
   */
  readonly theme: string;
  readonly terminalFontFamily: string;
  readonly terminalFontSize: number;
  /**
   * The row height, as a multiple of the font's own line box.
   *
   * `1` is the font's own line box and it is the default, because the
   * multiplier does not do what it reads like it does. xterm sizes a cell from
   * the font's *bounding box* — `fontBoundingBoxAscent + fontBoundingBoxDescent`
   * — and then spends anything above 1 as half-leading around that box, half
   * above and half below. A terminal font's bounding box is not symmetric
   * around its ink: measured in Electron at 12px, dpr 2, SauceCodePro Nerd Font
   * Mono reports an ascent of 12 css px against a cap height of 7.9, so 4 px of
   * the box is already empty above the capitals, while the 3 px of descent
   * below the baseline is fully spent by `g`, `y` and `_`.
   *
   * So the leading is not shared evenly by the *text*: at 1.2 the same font
   * measured 13 device px of clearance above the capitals and 1 below the
   * descenders in a 36 px cell — a row of glyphs sitting on its own bottom edge,
   * which is exactly the "the Agent pane draws its text too low" report. At 1
   * the cell is the line box the font itself asks for, the same row VS Code's
   * integrated terminal draws, and the whitespace is the font's rather than
   * ours to misplace. Raising it is still a viewer's choice; it just is not a
   * choice DevHub makes for them.
   *
   * That is xterm.js, which DevHub's terminal used to be. The panes take
   * the same row (`shell/grid/cellFont.ts`, `cellMetrics`) but set the text
   * on the font's own baseline, centred in it. The Editor takes the same row
   * too (`editor/monaco/options.ts`, `fontOptions`): one line height for
   * DevHub's monospace text.
   */
  readonly terminalLineHeight: number;
  /**
   * `[appearance] terminal_font_thicken`: draw the grid's glyphs bolder, as
   * Ghostty's `font-thicken` does on macOS. Off by default.
   *
   * Ghostty asks CoreText for font smoothing (stem darkening), which widens
   * every stroke by a fraction of a device pixel. Chromium's canvas does not
   * expose that, so the painter strokes each run of text in its own colour
   * over the fill (`THICKEN_DEVICE_PX`); the DOM text that is set in the
   * grid's face beside it takes a `-webkit-text-stroke` of the same width.
   * It never changes a cell's metrics: only the ink inside the cell.
   */
  readonly terminalFontThicken: boolean;
  /**
   * How far one notch of the wheel, or one flick of the trackpad, scrolls an
   * Agent pane.
   *
   * A multiplier on what the mouse reports, in lines. One report per wheel
   * event is what a terminal gives on its own, so at 1 a trackpad flick moves
   * a single line whether tmux is reading the mouse or DevHub is showing its own
   * scrollback — far heavier than every other terminal on the machine. Must be
   * between 0.1 and 20; zero or less would be a pane that does not scroll at
   * all, which is a setting nobody wants and a bug report DevHub would have to
   * answer for.
   */
  readonly terminalScrollSensitivity: number;
  readonly sidebarDensity: string;
  readonly terminalMargin: number;
}

/**
 * One `[themes.<name>]` table, as written: the colours it sets. The ones it
 * leaves out are filled in where it is used (`completeTheme`), and only what
 * it says is written back.
 */
export interface CustomThemeConfig {
  readonly name: string;
  readonly background: string;
  readonly foreground: string;
  readonly cursor?: string;
  readonly cursorText?: string;
  readonly selectionBackground?: string;
  readonly selectionForeground?: string;
  readonly palette: readonly string[];
}

export interface ScratchConfig {
  /** A date path (`model/dateTemplate.ts`), e.g. `~/junk/YYYYMMDD`. */
  readonly daily: string;
}

export interface TerminalConfig {
  /** `[terminal] mac_option_is_meta`. See `model/macOption.ts`. */
  readonly macOptionIsMeta: MacOptionIsMeta;
  /**
   * `[terminal] remote_clipboard_read`: whether a program on an SSH host may
   * read this Mac's clipboard — `devhub clipboard paste` and the
   * `pbpaste`/`xclip -o` DevHub puts on a host's panes (and so an editor's
   * paste there). On by default; off, every
   * read from a host is refused and copies still go to the Mac
   * (`docs/clipboard.md`, "Security").
   */
  readonly remoteClipboardRead: boolean;
  /**
   * `[terminal] agent_access`: what a Workspace's Agents may do with its
   * terminals as each Workspace starts (`model/terminalModes.ts`); each
   * Workspace may change its own from the status bar, for this run.
   */
  readonly agentAccess: TerminalAccess;
}

/**
 * `[browser]`: what every Agent may do with its Workspace's built-in
 * browser until the person checks or unchecks a grant of its own
 * (`agent_access`, `model/browserAccess.ts`): none by default.
 */
export interface BrowserConfig {
  readonly agentAccess: readonly BrowserGrant[];
}

/**
 * `[web]`: DevHub's own small web page, for reaching the Agents from a phone
 * (`docs/web-ui.md`). Off by default. `host` is the address it listens on:
 * the loopback by default, which `tailscale serve` can put on the tailnet; a
 * Tailscale address (100.x) puts it there directly. A phone signs in by
 * reading the QR code Settings → Phone shows; `url` is the address that code
 * opens (`https://<machine>.<tailnet>.ts.net` behind `tailscale serve`),
 * absent: `http://<host>:<port>`.
 */
export interface WebConfig {
  readonly enabled: boolean;
  readonly host: string;
  readonly port: number;
  readonly url?: string;
}

/**
 * `[voice]`: dictation into the composer. Off by default, and the model it
 * reads is downloaded only when it is turned on and the person agrees
 * (`main/voice/voiceSetup.ts`). `model` names one of `VOICE_MODEL_IDS`.
 */
export interface VoiceConfig {
  readonly enabled: boolean;
  readonly model: VoiceModelId;
}

/**
 * `[claude]`: which backend Claude Agents run on — the subscription's CLI,
 * or the Agent SDK with the API key while the subscription is out
 * (`main/agent/claudeBilling.ts`, `docs/claude-billing.md`). Off by default.
 * The key itself is never in the settings: they name it by a secret
 * reference (`api_keys`, `model/secretRef.ts`); main resolves it at the SDK
 * backend's start and hands it over in a file the backend reads and deletes,
 * into the SDK's `env` option as `ANTHROPIC_API_KEY`, nowhere else.
 */

export interface ClaudeConfig {
  /**
   * Run a Claude Agent on its Agent SDK backend with the API key while the
   * subscription's window is full, and back on the CLI once it resets
   * (`docs/claude-billing.md`).
   */
  readonly api_switch: boolean;
  /**
   * What a stop at the 5-hour limit does with `api_switch` on: `ask` (the
   * Agents stopped at it carry 「API で続ける」/「待つ」), `auto` (switch at
   * once), `never` (wait for the reset).
   */
  readonly api_switch_five_hour: "ask" | "auto" | "never";
  /** The weekly window's percentage at which a Claude Agent switches to the API key (1–100); the 5-hour switches at 100. */
  readonly api_switch_weekly_percent: number;
  /** While DevHub's tracked API spend is below the monthly limit, use the API key before the plan's extra usage. */
  readonly api_before_extra_usage: boolean;
  /**
   * The hard monthly limit on DevHub's tracked API spend, in USD (its own
   * Agents' API-billed requests this calendar month, UTC). 0 (the default):
   * DevHub never runs Claude on the API. Above 0: the API backend is chosen
   * only while the tracked spend is below it.
   */
  readonly api_monthly_limit_usd: number;
  /**
   * Claude subscriptions DevHub may move a GUI Agent between, as agent
   * profile ids of kind `claude`, in the order to use them: when the one an
   * Agent is on runs out, it goes on on the next with room
   * (`main/agent/claudeAccounts.ts`, `docs/multi-account.md`). Empty (the
   * default): no switching between accounts.
   */
  readonly accounts: readonly string[];
  /**
   * The API keys, as secret references (`model/secretRef.ts`), in the order
   * to use them; one key is a list of one. When the API refuses the key in
   * use for want of credit, the next one is used
   * (`main/agent/apiKeyPool.ts`). Empty (the default): no key, and the API
   * backend is never chosen.
   */
  readonly api_keys: readonly string[];
}

export const DEFAULT_CLAUDE_CONFIG: ClaudeConfig = {
  api_switch: false,
  api_before_extra_usage: true,
  api_switch_weekly_percent: 100,
  api_switch_five_hour: "ask",
  api_monthly_limit_usd: 0,
  accounts: [],
  api_keys: [],
};

export const CLAUDE_CONFIG_KEYS = [
  "api_switch",
  "api_before_extra_usage",
  "api_switch_weekly_percent",
  "api_switch_five_hour",
  "api_monthly_limit_usd",
  "accounts",
  "api_keys",
] as const;

/**
 * `[secrets]` (`docs/secrets.md`): settings of DevHub's secrets as a whole.
 * Each reference is named only in a setting the person writes; these say
 * which of them an Agent may ask for, and how long a value is kept.
 */
export interface SecretsConfig {
  /**
   * The references an Agent may ask DevHub to use at run time, by name (a
   * command, a field that is not a login). Only a reference listed here is
   * ever given for an Agent's own request; what the person configured (an
   * API key, a profile's `secret_env`, an extension's slot) needs no entry.
   */
  readonly for_agents: readonly string[];
  /**
   * Sources (`devhub://<namespace>`, `op://<vault>`) whose values, once
   * resolved, are kept in DevHub until it quits, rather than read again at
   * each use.
   */
  readonly remember_until_quit: readonly string[];
  /**
   * The grants beside the browser's (`PROGRAM_GRANTS`) every Agent holds
   * until the person checks or unchecks one of its own, as `[browser]
   * agent_access` is for the browser's: none by default
   * (`docs/decisions/secrets.md`, record 8).
   */
  readonly agent_access: readonly ProgramGrant[];
}

export const DEFAULT_SECRETS_CONFIG: SecretsConfig = {
  for_agents: [],
  remember_until_quit: [],
  agent_access: [],
};

export const SECRETS_CONFIG_KEYS = [
  "for_agents",
  "remember_until_quit",
  "agent_access",
] as const;

/**
 * `[credentials]` (`docs/secrets.md`, "Logins in the browser"): where the
 * logins an Agent may ask to have filled come from. Nothing is declared per
 * site: a login is any entry of a listed source whose origin matches the
 * page.
 */
export interface CredentialsConfig {
  /**
   * Sources (`devhub://<namespace>`, `op://<vault>`), in the order their
   * logins are offered. `devhub://web` holds the entries `devhub --tell
   * secrets logins add` writes there.
   */
  readonly sources: readonly string[];
}

/** The namespace of DevHub's own login entries, listed by default. */
export const LOGINS_NAMESPACE = "web";

export const DEFAULT_CREDENTIALS_CONFIG: CredentialsConfig = {
  sources: [`devhub://${LOGINS_NAMESPACE}`],
};

export const CREDENTIALS_CONFIG_KEYS = ["sources"] as const;

/**
 * The refusal of a value that is not a secret reference in a field that
 * takes one, `path` the field: the parser's sentence, and, since a value of
 * the store before references was a bare name, how `secrets migrate`
 * rewrites it.
 */
function secretReferenceRefusal(path: string, problem: string): never {
  throw new ConfigError({
    code: "invalid_secret_reference",
    path,
    hint: `${path} はシークレットの参照を取ります: ${problem} 以前の形 (保存先の名前だけ) で書いたものなら、コマンドラインの「${MIGRATE_SECRETS}」が保存先の項目を ${MIGRATED_NAMESPACE} の名前空間 (devhub://${MIGRATED_NAMESPACE}/<名前>) に移し、この設定を参照に書き換えます。`,
  });
}

/** `value` at `path`, which must be a secret reference. */
function checkSecretReference(path: string, value: string): void {
  const problem = secretRefProblem(value);
  if (problem !== undefined) secretReferenceRefusal(path, problem);
}

/**
 * Every secret reference the settings name, each with the settings paths
 * that name it (`claude.api_keys[0]`), in the order of the file's sections:
 * the one list of who uses what (`devhub --tell secrets refs`). It resolves
 * nothing.
 */
export function secretReferencesOf(
  config: Pick<
    Config,
    | "claude"
    | "agentProfiles"
    | "extensions"
    | "orchestrator"
    | "secrets"
    | "ssh"
  >,
): { readonly ref: string; readonly paths: readonly string[] }[] {
  const found = new Map<string, string[]>();
  const add = (ref: string, path: string) => {
    found.set(ref, [...(found.get(ref) ?? []), path]);
  };
  config.claude.api_keys.forEach((ref, index) =>
    add(ref, `claude.api_keys[${String(index)}]`),
  );
  config.agentProfiles.forEach((profile, index) => {
    for (const [variable, ref] of Object.entries(profile.secret_env ?? {}))
      add(ref, `agent_profiles[${String(index)}].secret_env.${variable}`);
  });
  for (const [variable, ref] of Object.entries(config.orchestrator.secret_env))
    add(ref, `orchestrator.secret_env.${variable}`);
  for (const [name, extension] of Object.entries(config.extensions))
    for (const [slot, ref] of Object.entries(extension.secrets))
      add(ref, `extensions.${tomlKey([name])}.secrets.${slot}`);
  config.secrets.for_agents.forEach((ref, index) =>
    add(ref, `secrets.for_agents[${String(index)}]`),
  );
  for (const { ref, path } of sshReferences(config.ssh.keys)) add(ref, path);
  return [...found].map(([ref, paths]) => ({ ref, paths }));
}

export interface ProjectsConfig {
  /**
   * Where new projects go: an absolute or `~/` path, taken as written (no date
   * tokens). Absent, the folder is derived from the workspace sources — see
   * `defaultProjectDirectory` in `main/shell/projects.ts`.
   */
  readonly directory: string | undefined;
}

/** The Editor's settings the file may set: those that admit a global value. */
/**
 * `[editor]`: the Editor's own settings (`docs/editor.md` "Settings").
 * `settings` are the values of its declared settings
 * (`model/editorSettings.ts`) the file sets, by key (`editor.tab_width`,
 * written `tab_width = 2` under `[editor]`), each checked by its schema:
 * the file layer of the one resolver.
 */
export interface EditorConfig {
  readonly settings: Readonly<Record<string, boolean | number | string>>;
  /**
   * `[language.<id>.editor]`: the values of the settings that admit the
   * language scope, for the buffers of each language, by setting key (the
   * file layer of the language scope).
   */
  readonly languages: Readonly<
    Record<string, Readonly<Record<string, boolean | number | string>>>
  >;
  /**
   * `[editor.language_servers.<name>]`: the person's language servers
   * (`docs/editor-extensions.md` "Configuration"), by name, in file order.
   * There are no built-in definitions.
   */
  readonly languageServers: Readonly<Record<string, LanguageServerConfig>>;
}

/** `[editor.language_servers.<name>]`. */
export interface LanguageServerConfig {
  /**
   * The argv; the program is resolved in the toolchain. With `package`, its
   * first word names one of the package's bins (empty: the package's only
   * bin), which resolves to the delivered file (`docs/editor-extensions.md`,
   * "Language servers from mason-registry").
   */
  readonly command: readonly string[];
  /** A mason-registry package that provides the program, installed by DevHub. */
  readonly package?: string;
  /** The package's version; absent: the locked one, else the registry's. */
  readonly version?: string;
  /** Monaco language ids it serves. */
  readonly languages: readonly string[];
  /**
   * The nearest ancestor holding one is the root; none: the Workspace's
   * folder. A marker with `*`, `?`, `[` or `{` is a glob of one name,
   * matched against each directory's entries (`*.csproj`).
   */
  readonly rootMarkers: readonly string[];
  /**
   * `root_required`: started only for a file under a root marker, never at
   * the Workspace's folder (lspconfig's `workspace_required`).
   */
  readonly rootRequired: boolean;
  /**
   * `disable`: the features never asked of this server (LSP's
   * `textDocument` client capability names, `LSP_CLIENT_FEATURES`).
   */
  readonly disable: readonly LspClientFeature[];
  /**
   * The section of the settings tree (`SETTINGS_LAYERS`) the server takes as its
   * `initializationOptions`; `""` the whole tree, absent none. The tree is
   * the one place a server's options are written.
   */
  readonly initOptionsSection?: string;
  /**
   * `person_only`: settings keys (dotted, in the settings tree) that only
   * the person's `editor-settings.toml` sets, and a Workspace's own files
   * only when its folder is trusted: the ones with which this server runs
   * another program or connects elsewhere (`docs/editor-extensions.md`,
   * "Settings a repository may not choose"). The manifest's
   * `servers[].personOnly`, for a server of this file.
   */
  readonly personOnly: readonly string[];
}

/**
 * `[extensions."owner/repo"]` (`docs/editor-extensions.md` "Settings"). Main
 * checks `secrets` and `hosts` against the installed manifest;
 * the shape is checked here.
 */
export interface ExtensionConfig {
  /** A release tag; required, there is no "latest". */
  readonly version: string;
  readonly enabled: boolean;
  /** Slot → the secret reference that fills it (`model/secretRef.ts`). */
  readonly secrets: Readonly<Record<string, string>>;
  /** `[extensions."o/r".hosts]`: host → the host-sensitive capabilities granted a remote part there. */
  readonly hosts: Readonly<Record<string, readonly string[]>>;
}

/** A language server's name: what `:lsp info <name>` is typed with. */
export const LANGUAGE_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
/** An extension's repository: `owner/repo`. */
export const EXTENSION_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u;

export interface Config {
  readonly version: number;
  readonly general: GeneralConfig;
  readonly runtimes: RuntimeConfig;
  readonly appearance: AppearanceConfig;
  /** `[themes.<name>]`: the file's own colour themes, in file order. */
  readonly themes: readonly CustomThemeConfig[];
  /** `[terminal]`: how DevHub's own terminals read the keyboard. */
  readonly terminal: TerminalConfig;
  /** `[editor]`: the Editor's startup options and language servers. */
  readonly editor: EditorConfig;
  /** `[extensions."owner/repo"]`, in file order. */
  readonly extensions: Readonly<Record<string, ExtensionConfig>>;
  /** `[voice]`: whether voice input is on, and with which model. */
  readonly voice: VoiceConfig;
  /** `[browser]`: which containers the built-in browser offers. */
  readonly browser: BrowserConfig;
  /** `[web]`: the page for a phone, off by default. */
  readonly web: WebConfig;
  /**
   * `[[keybindings]]`: the person's bindings, over DevHub's defaults
   * (`model/keybindings.ts`, `docs/keybindings.md`). Overrides only: a
   * default the file does not mention stays, so a file written today keeps
   * every key DevHub adds tomorrow; one it binds the same keys of in the
   * same place is replaced, and `command = ""` removes it.
   */
  readonly keybindings: readonly KeybindingSpec[];
  readonly workspaceSources: readonly WorkspaceSource[];
  /** Where Scratch is: today's daily folder. See `model/scratchDay.ts`. */
  readonly scratch: ScratchConfig;
  /** Where a new project or a clone goes by default. */
  readonly projects: ProjectsConfig;
  /** `[orchestrator]`: see `model/orchestratorSettings.ts`. */
  readonly orchestrator: OrchestratorConfig;
  /** `[agents]`: what holds for every profile unless the profile says otherwise. */
  readonly agents: AgentsConfig;
  /** `[claude]`: the API-key fallback and the API spend the Token Manager shows. */
  readonly claude: ClaudeConfig;
  /** `[secrets]`: what of DevHub's secrets is shared how (`docs/secrets.md`). */
  readonly secrets: SecretsConfig;
  /** `[credentials]`: where logins for the browser come from (`docs/secrets.md`). */
  readonly credentials: CredentialsConfig;
  /** `[ssh]`: the SSH keys DevHub uses and the person's agent its own ssh passes through to (`docs/secrets.md`, "SSH"). */
  readonly ssh: SshConfig;
  readonly agentProfiles: readonly ConfiguredAgentProfile[];
  readonly agentActions: readonly ConfiguredAgentAction[];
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
  const profile = config.agentProfiles.find(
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
      agentProfiles: config.agentProfiles.filter((one) => one !== profile),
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

/** The file's own themes, with what each leaves out filled in. */
export function customThemesOf(config: Config): Theme[] {
  return config.themes.map(completeTheme);
}

export function defaultAppearance(): AppearanceConfig {
  return {
    mode: "auto",
    theme: DEFAULT_THEME_SELECTION,
    titleBar: DEFAULT_TITLE_BAR,
    terminalFontFamily: DEFAULT_FONT_FAMILY,
    terminalFontSize: 13,
    terminalLineHeight: 1,
    terminalFontThicken: false,
    terminalScrollSensitivity: 3,
    sidebarDensity: "compact",
    terminalMargin: DEFAULT_TERMINAL_MARGIN,
  };
}

export function defaultRuntimes(): RuntimeConfig {
  return {
    shell: DEFAULT_SHELL,
    git: DEFAULT_GIT,
    op: DEFAULT_OP,
    tmux_socket_name: DEFAULT_TMUX_SOCKET,
    tmux_args: [],
  };
}

/**
 * Where DevHub looks for a workspace when nobody has said: nowhere.
 *
 * Empty, and deliberately. Every default this ever had was one person's
 * layout — a program that prints today's folder, `~/dev`, `~/workspace/work` —
 * and none of them is true of the next machine. A source whose root is not
 * there is a source that *fails*, so a shipped guess does not degrade into
 * silence; it opens a new installation's first picker onto errors about folders
 * the person has never heard of.
 *
 * There is no guess that is better than no guess here, because where somebody
 * keeps their projects is not something DevHub can work out. So the picker
 * starts with the two things that do not need to be configured — New Project
 * and Clone Project — and says, where the list would be, that no sources have
 * been added yet. That sentence is the default: it asks the one question DevHub
 * cannot answer, at the moment the answer would be useful.
 *
 * A person who wants today's dated folder or a walk of their home directory has
 * both available (`type = "date"`, `type = "filesystem"`); what changed is that
 * DevHub no longer assumes it.
 */
export function defaultWorkspaceSources(): WorkspaceSource[] {
  return [];
}

export function defaultAgentProfiles(): ConfiguredAgentProfile[] {
  return [
    {
      id: "codex",
      display_name: "Codex",
      kind: "codex",
      command: "codex",
      args: [],
      env: {},
    },
    {
      id: "claude",
      display_name: "Claude",
      kind: "claude",
      command: "claude",
      args: [],
      env: {},
    },
    // Cursor has a manifest now, so `custom` — which used to be the truthful
    // kind here, because DevHub had no idea what a Cursor screen looked like —
    // would understate what DevHub can say. `cursor` reads the two states the
    // manifest is confident about: a turn running, and a turn stopped to ask.
    //
    // What it still will not say is `idle`. The manifest has no idle rule (see
    // `agent/detect/manifests.ts` for why, and why that is the safe direction),
    // so a Cursor row shows `working`, `waiting`, or `?`, and the injection
    // queue — which sends only on `idle` — never types into a Cursor pane. The
    // change from `custom` is therefore strictly additive: rows that used to be
    // permanently `?` now light up while Cursor is busy or asking, and nothing
    // that was previously not sent starts being sent.
    //
    // The command is `cursor-agent` and nothing checks for it here. A profile
    // naming a command that is not installed already fails where it is run,
    // visibly, and a second check at the point the default is written would be
    // the same question answered twice — differently, the first time somebody
    // installs it while DevHub is open.
    {
      id: "cursor",
      display_name: "Cursor",
      kind: "cursor",
      command: "cursor-agent",
      args: [],
      env: {},
    },
    // OpenCode (`opencode`). Its manifest was written against captures of
    // 1.19.6 (`agent/detect/opencodeScreens.fixture.ts`), so the row reads
    // idle, working and waiting as the Claude and Codex rows do.
    {
      id: "opencode",
      display_name: "OpenCode",
      kind: "opencode",
      command: "opencode",
      args: [],
      env: {},
    },
  ];
}

/**
 * The actions DevHub ships: the Issue flow's, and one per shortcut button.
 *
 * Defaults, not a fixed set. What fires an action is DevHub's and what it says
 * is the person's, and this list is where the second half starts — so a file
 * that mentions no actions has none, which is somebody who has decided DevHub
 * should say nothing. An action whose id DevHub does not ship is an Issue
 * action, which is how "implement it" and "review it" both get somewhere to be
 * chosen from.
 */
export function defaultAgentActions(): ConfiguredAgentAction[] {
  const seen = new Map<AgentActionTrigger, number>();
  return BUILT_IN_ACTIONS.map((action) => {
    const order = seen.get(action.trigger) ?? 0;
    seen.set(action.trigger, order + 1);
    return {
      trigger: action.trigger,
      id: action.id,
      display_name: action.displayName,
      template: action.template,
      confirm_before_send: action.confirmBeforeSend,
      button: isSmartButtonTrigger(action.trigger),
      enabled: true,
      // Position within its own trigger, which is what `order` means
      // everywhere. See `overlay`.
      order,
    };
  });
}

/** See `AgentsConfig.sleep_idle_after_seconds`: an hour. */
export const DEFAULT_SLEEP_IDLE_AFTER_SECONDS = 3600;

/** See `GeneralConfig.terminal_idle_seconds`. */
export const DEFAULT_TERMINAL_IDLE_SECONDS = 5;

export function defaultConfig(): Config {
  return {
    version: CONFIG_SCHEMA_VERSION,
    general: {
      import_login_environment: true,
      notify_on_idle: true,
      notify_sound: true,
      notice_seconds: DEFAULT_NOTICE_SECONDS,
      terminal_idle_seconds: DEFAULT_TERMINAL_IDLE_SECONDS,
    },
    runtimes: defaultRuntimes(),
    appearance: defaultAppearance(),
    themes: [],
    terminal: {
      macOptionIsMeta: DEFAULT_MAC_OPTION_IS_META,
      remoteClipboardRead: true,
      agentAccess: "text",
    },
    editor: { settings: {}, languages: {}, languageServers: {} },
    extensions: {},
    voice: { enabled: false, model: DEFAULT_VOICE_MODEL },
    browser: { agentAccess: [] },
    web: { enabled: false, host: "127.0.0.1", port: 8787 },
    keybindings: [],
    workspaceSources: defaultWorkspaceSources(),
    scratch: { daily: DEFAULT_SCRATCH_DAILY },
    projects: { directory: undefined },
    orchestrator: DEFAULT_ORCHESTRATOR,
    agents: {
      resume_after_limit: true,
      resume_after_limit_message: DEFAULT_RESUME_MESSAGE,
      auto_compact_before_cache_expiry: true,
      auto_compact_lead_seconds: 60,
      auto_compact_min_tokens: 100_000,
      sleep_idle_after_seconds: DEFAULT_SLEEP_IDLE_AFTER_SECONDS,
      group_budget: 2,
      claude: BUILT_IN_CLI_DEFAULTS.claude,
      codex: BUILT_IN_CLI_DEFAULTS.codex,
    },
    claude: DEFAULT_CLAUDE_CONFIG,
    secrets: DEFAULT_SECRETS_CONFIG,
    credentials: DEFAULT_CREDENTIALS_CONFIG,
    ssh: DEFAULT_SSH_CONFIG,
    agentProfiles: defaultAgentProfiles(),
    agentActions: defaultAgentActions(),
  };
}

export type ValidationCode =
  | "io"
  | "state_unavailable"
  | "invalid_utf8"
  | "parse"
  | "missing_required_field"
  | "unknown_key"
  | "invalid_type"
  | "unsupported_version"
  | "invalid_string"
  | "invalid_id"
  | "duplicate_identity"
  | "reserved_profile_id"
  | "invalid_runtime"
  | "invalid_socket_name"
  | "forbidden_tmux_argument"
  | "invalid_appearance"
  | "invalid_theme"
  | "invalid_mac_option_is_meta"
  | "invalid_language_server"
  | "invalid_extension"
  | "invalid_voice_model"
  | "invalid_claude"
  | "invalid_cli_default"
  | "invalid_keybinding"
  | "unknown_command"
  | "invalid_font_family"
  | "invalid_workspace_path"
  | "invalid_workspace_depth"
  | "invalid_workspace_kind"
  | "invalid_date_template"
  | "invalid_scratch_daily"
  | "invalid_project_directory"
  | "invalid_resume_message"
  | "invalid_orchestrator"
  | "retired_key"
  | "invalid_orchestrator_purpose"
  | "invalid_orchestrator_text"
  | "ambiguous_date_token"
  | "invalid_exclusion"
  | "invalid_command"
  | "invalid_timeout"
  | "invalid_profile"
  | "invalid_profile_kind"
  | "invalid_environment_key"
  | "invalid_profile_secret"
  | "invalid_secret_reference"
  | "invalid_ssh"
  | "plaintext_secret"
  | "plaintext_mark_in_file"
  | "conflict"
  | "serialization";

export interface SourceLocation {
  readonly line: number;
  readonly column: number;
}

export interface ConfigDiagnostic {
  readonly code: ValidationCode;
  readonly path?: string;
  /** More to say than the code does: where a key refused by name went (`REFUSED_KEYS`). */
  readonly hint?: string;
  readonly location?: SourceLocation;
  /**
   * What a read left out for it, when that is wider than `path` (`readConfig`):
   * the whole `[[agent_profiles]]` element a key of it is wrong in, the whole
   * list a value of it is wrong in.
   */
  readonly entry?: string;
}

export class ConfigError extends Error {
  constructor(
    readonly diagnostic: ConfigDiagnostic,
    readonly expectedRevision?: string,
    readonly actualRevision?: string,
  ) {
    super(
      (diagnostic.path
        ? `CONFIG_${diagnostic.code} at ${diagnostic.path}`
        : `CONFIG_${diagnostic.code}`) +
        (diagnostic.hint === undefined ? "" : `: ${diagnostic.hint}`),
    );
    this.name = "ConfigError";
  }

  get code(): ValidationCode {
    return this.diagnostic.code;
  }
}

function fail(
  code: ValidationCode,
  path?: string,
  location?: SourceLocation,
): never {
  throw new ConfigError({ code, path, location });
}

/**
 * The identity of a file's exact bytes. A save carries the revision it was
 * started from, so an edit made in another window (or in an editor) is a
 * refusal rather than a silent overwrite.
 */
export type ContentRevision = string;

export function contentRevision(bytes: Buffer | string): ContentRevision {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface LoadedConfig {
  readonly config: Config;
  readonly revision: ContentRevision;
  /**
   * The entries of the file `config` leaves out, each with its key and why
   * (`readConfig`); empty: the file is used whole. They belong to this
   * revision: they stand while these bytes do.
   */
  readonly problems: readonly ConfigDiagnostic[];
}

export type ReloadOutcome =
  | { readonly kind: "unchanged"; readonly revision: ContentRevision }
  | { readonly kind: "applied"; readonly loaded: LoadedConfig };

// --------------------------------------------------------------- validation

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What `primary_entry_point` must be, said when it is not. */
export const PRIMARY_ENTRY_POINT_RULE =
  "Project のワークフローごとに、ちょうど 1 つの状態に primary_entry_point = true を付け、その状態に entry の表を置いてください (DevHub は起動時に、どれにも当てはまらないタスクをそこへ入れます: docs/orchestrator.md「Reading and entering」)。";

/** What `drop` must be, said when it is not. */
export const DROP_RULE =
  "drop = true は、DevHub が規則でタスクを外す状態の印です (docs/orchestrator.md「Workflows」)。値は true だけで、entry のある状態や primary_entry_point の状態には付けられません。";

const LEADER_FORKS =
  "リーダーのターンは（メンバーのエスカレーションへのリーダーの代理判断も）すべて、`orchestrator.model` と `orchestrator.effort` で動くリーダーのフォークです。そのモデルを使うなら、そちらに書いてください。";

/** How a member's profile is chosen: by the leader, at each start. */
const MEMBER_PROFILE_CHOSEN =
  "メンバーのプロファイルは、起動のたびにリーダーが各プロファイルの得意・不得意（`[[agent_profiles]]` の `description`）と、そのプランの残りの使用量から選びます。用途ごとの順序はもう使いません。得意・不得意は各プロファイルの `description` に書いてください。";

/** Where `[orchestrator.tiers]` went: DevHub's own launches per purpose; members, the leader's choice. */
function purposesMoved(): string {
  return `DevHub 自身の起動は用途ごとのプロファイルになりました。\`[orchestrator.purposes]\` に ${PURPOSES.map((one) => `\`${one}\``).join("、")} を（それぞれプロファイル ID かその順序付きリスト、例: \`gate_checker = ["claude-haiku", "codex-mini"]\`）、それと \`orchestrator.usage_limit_percent\` を書きます。${MEMBER_PROFILE_CHOSEN}`;
}

/** Where a blocking lane went: `work`, a state of the Project's workflow. */
function lanesMoved(work: "waiting" | "paused"): string {
  return `Project のワークフローに置き換わりました。レーンごとに \`[[orchestrator.github.workflows."OWNER/NUMBER"]]\` の状態を、\`work = "${work}"\` と \`when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.lane", equals = "<lane>" }]\` で書きます（\`docs/orchestrator.md\` の「Workflows」）。`;
}

const NO_VS_CODE = "DevHub に VS Code はもうありません。";
const SAID_ONCE =
  "対応が必要なことは、始まったときに一度だけ伝えます（時間が来ても再送しません）。";
const KEY_EXAMPLE =
  '例: `keys = "<D-q><D-j>" in = "global" command = "show_terminal"`（`docs/keybindings.md`）';

/**
 * A key DevHub refuses by name: `removed`, why it went; `moved`, where what
 * it held is written now. Each is Japanese sentences, each ending in 「。」,
 * said once for every key of its kind (`retiredKeysSentences`); a `*`
 * segment stands for any one key, and a function is given the key's parts.
 */
export type RefusedKey =
  | { readonly removed: string }
  | { readonly moved: string | ((path: readonly string[]) => string) };

/**
 * Keys a past DevHub read and this one does not, the one place they are
 * kept: refused by name, never ignored, since a moved key would silently stop
 * doing what it did, and a removed one has nothing to be ignored into.
 */
export const REFUSED_KEYS: Readonly<Record<string, RefusedKey>> = {
  "appearance.editor_fast_scroll_speed": {
    removed: `Neovim エディタのホイールの速さでしたが、DevHub に Neovim エディタはもうありません。ファイルはエディタタブで開きます（\`docs/editor.md\`）。`,
  },
  "themes.*.neovim_colorscheme": {
    removed:
      "DevHub はもう Neovim を描かないので、テーマに合わせるカラースキームはありません。ターミナルで動かす Neovim は自分の設定を読みます。",
  },
  "themes.*.neovim_plugin": {
    removed:
      "DevHub はもう Neovim を描かないので、テーマと一緒に指定するカラースキームのプラグインはありません。",
  },
  "appearance.color_scheme": {
    removed:
      "DevHub の色は `appearance.theme` が指定するテーマです。DevHub 自体のライトとダークは `appearance.mode` で選びます。",
  },
  "appearance.theme_dark": {
    moved:
      'DevHub のテーマは VS Code のものではなく DevHub 自身のものになりました。`appearance.theme = "light:<name>,dark:<name>"` で、それぞれの外観に組み込みテーマか `[themes.<name>]` テーブルを指定します。',
  },
  "appearance.theme_light": {
    moved:
      'DevHub のテーマは VS Code のものではなく DevHub 自身のものになりました。`appearance.theme = "light:<name>,dark:<name>"` で、それぞれの外観に組み込みテーマか `[themes.<name>]` テーブルを指定します。',
  },
  "appearance.terminal_theme": {
    moved:
      "ターミナルは `appearance.theme` が指定するテーマの色を使います。独自の色は `[themes.<name>]` テーブルに書き、そこで指定します。",
  },
  "general.workbench": {
    removed: `${NO_VS_CODE}各ワークスペースのエディタ領域はターミナルで、ファイルはエディタタブで開きます（\`docs/editor.md\`）。`,
  },
  "general.editor": {
    removed:
      "DevHub に VS Code はもうなく、選ぶエディタもありません。ファイルは DevHub のエディタタブで開き（`docs/editor.md`）、`nvim` はターミナルで動かす普通のプログラムです。",
  },
  "general.workbench_freeze": {
    removed: `VS Code のワークベンチを凍結する設定でした。${NO_VS_CODE}`,
  },
  "general.workbench_discard_minutes": {
    removed: `VS Code のワークベンチを破棄する設定でした。${NO_VS_CODE}`,
  },
  "runtimes.tmux": {
    removed:
      "DevHub はアプリに入っている自分の tmux を使い（SSH ホストでも同じものを使います）、PATH 上の tmux は使いません。",
  },
  "terminal.tmux_control_mode": {
    removed:
      "DevHub のターミナルは常に tmux のコントロールクライアントで、ペーンはすべて DevHub が描きます。選べる別のターミナルはありません（`docs/terminal-mode.md`）。",
  },
  "runtimes.herdr": {
    removed:
      "エージェントは DevHub 自身のソケット上の tmux セッションなので、別のエージェントランタイムを指定する必要はありません。実行するプログラムは各プロファイルの `command` です。",
  },
  "agent_actions.issue.*.start": {
    removed:
      "Issue アクションは常にその文面を新しいエージェントの最初のメッセージとして送ります。送る前にウインドウで確認するかどうかは `confirm_before_send` で決めます。",
  },
  // What a server is told is the settings tree's, one fact in one place.
  "editor.language_servers.*.settings": {
    moved: `サーバーの設定は、このファイルの隣の \`${USER_SETTINGS}\` に、VS Code の設定 ID を TOML のキーとして書きます（\`rust-analyzer.check.command = "clippy"\` や \`[rust-analyzer.check]\`）。`,
  },
  "editor.language_servers.*.init_options": {
    moved: (path) =>
      `サーバーの \`initializationOptions\` は、このファイルの隣の \`${USER_SETTINGS}\` の、ここの \`init_options_section\` が指すセクションに書きます（\`init_options_section = "${path[2] ?? ""}"\` と、そちらの \`[${path[2] ?? ""}]\` テーブル）。`,
  },
  // One table of bindings, the Editor's included (docs/keybindings.md).
  "keybindings.prefix": {
    moved: `キーバインドは \`[[keybindings]]\` の項目で、それぞれ Vim 記法のキー列です。プレフィックスは各キー列の最初のキーとして書きます（${KEY_EXAMPLE}）。`,
  },
  "keybindings.chords": {
    moved: `各コードは \`[[keybindings]]\` の項目で、プレフィックスをキー列に含めて書きます（${KEY_EXAMPLE}）。`,
  },
  // An extension's settings are the settings tree's, as a server's are.
  "extensions.*.settings": {
    moved: `拡張機能の設定は、このファイルの隣の \`${USER_SETTINGS}\` に、拡張機能の名前（マニフェストの \`name\`）の下に書きます（\`[<name>] <setting> = ...\`）。`,
  },
  // An extension's page is a pane's page (docs/decisions/layout.md).
  "extensions.*.page": {
    removed:
      "拡張機能のページは、残したり隠したりするタブではなく、ペーンになりました。`show_page:<owner/repo>` でフォーカス中のペーンの右に開き、そのペーンと一緒に閉じます。",
  },
  "orchestrator.blocking_lanes": { moved: lanesMoved("waiting") },
  "orchestrator.blocked_lanes": { moved: lanesMoved("waiting") },
  "orchestrator.github.blocking_lanes": { moved: lanesMoved("waiting") },
  "orchestrator.github.blocked_lanes": { moved: lanesMoved("waiting") },
  "orchestrator.github.quiet_lanes": { moved: lanesMoved("paused") },
  "orchestrator.in_progress_lane": {
    removed:
      "DevHub はもうカードを動かしません（レーンは GitHub で変えます）。",
  },
  "orchestrator.github.in_progress_lanes": {
    removed:
      "DevHub はもうカードを動かさないので、カードを移す先のレーンはありません（レーンは GitHub で変えます）。",
  },
  "orchestrator.saving_interval": {
    removed:
      "保存モードはもう配信を溜めたり間隔を空けたりしません。同時実行数を減らしたフル（リーダーターンとタスクを同時に少なく）で、各行は期限が来ればすぐ、それぞれ配信します。",
  },
  "orchestrator.delivery_interval": {
    removed:
      "保存モードはもう配信をまとめません。フルと同じく各イベントをすぐ、それぞれのリーダーターンに配信し、リーダーターンとタスクの同時実行数と催促を減らして節約します。",
  },
  "orchestrator.state_resend": {
    removed:
      "時間が来ても何も再送しなくなりました（再送はトークンを使います）。状態は始まったときに一度だけ伝え、誰も対応しなければ一度だけ再試行してから、エスカレーションとしてあなたに上げます。計画のレビューは 30 分ごとです。",
  },
  "orchestrator.wait_reminder_interval": {
    removed:
      "待ちの催促はなくなりました。計画で待っているタスクは、その前のものが満たされると `task.runnable` として戻ってきます。対応が必要なことは、始まったときに一度だけ伝えます。",
  },
  "orchestrator.reminder_interval": { removed: SAID_ONCE },
  "orchestrator.needs_action_reminder": { removed: SAID_ONCE },
  "orchestrator.usage_thresholds": {
    removed:
      "使用量で Orchestrator を起こすことはなくなりました（`usage.threshold` はありません）。保存モードには `orchestrator.saving_threshold` で自動的に切り替わり、各ウィンドウの使用量は `devhub --tell usage` で読めます。",
  },
  "orchestrator.review_interval": {
    removed:
      "今の状態を一覧するレビューはなくなりました。状態は始まったときに一度だけ伝え、計画のレビュー（`timer.review_plan`）は 30 分ごとです。",
  },
  // The orchestrator always runs Claude Code, on `model`, `effort` and
  // `env` of its own.
  "orchestrator.profile": {
    removed:
      "Orchestrator は常に Claude Code で動きます。自身のセッションには `orchestrator.model` と `orchestrator.effort` を、環境には `orchestrator.env` を設定し、起動するセッションのプロファイルは `orchestrator.purposes` で指定します。",
  },
  // `[orchestrator.tiers]` became `[orchestrator.purposes]`.
  "orchestrator.tiers": { moved: purposesMoved() },
  "orchestrator.tier_limit_percent": { moved: purposesMoved() },
  // Every delivery is a fork of the router now: no `delivery` to choose.
  "orchestrator.delivery": {
    removed:
      "配信は常にリーダーのセッションのフォークになりました（リーダーの Context、憲章、種類を共有します）。フォークは `orchestrator.model` と `orchestrator.effort` で動きます。",
  },
  // An agent is a GUI wherever its kind has one: nothing chooses it
  // (statiolake/project-items#337).
  "agents.default_presentation": {
    removed:
      "エージェントは、種類が GUI を持つかぎり GUI で起動します (`custom` だけがターミナルです)。既定の表示を選ぶ設定はありません。",
  },
  // A key is a secret reference in `api_keys` (`docs/secrets.md`).
  "claude.api_key_secret": {
    moved: `\`[claude] api_keys\` にシークレットの参照で書きます (1 つのキーは 1 つだけの並び: \`api_keys = ["devhub://${MIGRATED_NAMESPACE}/<名前>"]\`)。コマンドラインの「${MIGRATE_SECRETS}」を実行すると、保存先の項目を \`devhub://${MIGRATED_NAMESPACE}/<名前>\` に移し、この行を \`api_keys\` に書き換えます。`,
  },
  "claude.api_key_env": {
    removed: `DevHub は API キーを環境変数から読みません。キーをコピーして、コマンドラインの「${SAVE_CLIPBOARD_AS_SECRET}」で \`devhub://${MIGRATED_NAMESPACE}/<名前>\` に保存し、\`[claude] api_keys = ["devhub://${MIGRATED_NAMESPACE}/<名前>"]\` に書いてください。`,
  },
  // A secret variable is `secret_env`, by reference (`docs/secrets.md`).
  "agent_profiles.*.secrets": {
    moved: `変数とシークレットの参照の組 \`secret_env = { VAR = "devhub://${MIGRATED_NAMESPACE}/<名前>" }\` で書きます。コマンドラインの「${MIGRATE_SECRETS}」を実行すると、保存先の項目を \`devhub://${MIGRATED_NAMESPACE}/<名前>\` に移し、\`secrets\` を \`secret_env\` に書き換えます。`,
  },
  "agent_profiles.*.presentation": {
    removed:
      "エージェントは、種類が GUI を持つかぎり GUI で起動します (`custom` だけがターミナルです)。プロファイルごとに表示を選ぶ設定はありません。",
  },
  // It is always a GUI agent: the orchestrator's side starts nothing else.
  "orchestrator.presentation": {
    removed:
      "Orchestrator は、起動するものすべてと同じく、常に GUI エージェントとして動きます。",
  },
  // Forks always return their summary to the main leader: no reviewer.
  "orchestrator.review": {
    removed:
      "フォークはすべて要約をメインリーダーに返し、それをレビューするものはありません。",
  },
  // Leaders are forks of the router, on its model: no `handler`.
  "orchestrator.purposes.handler": { removed: LEADER_FORKS },
  // A member's profile is the leader's choice at each start, not an order.
  "orchestrator.purposes.chore": { removed: MEMBER_PROFILE_CHOSEN },
  "orchestrator.purposes.research": { removed: MEMBER_PROFILE_CHOSEN },
  "orchestrator.purposes.solver": { removed: MEMBER_PROFILE_CHOSEN },
  "orchestrator.purposes.review_light": { removed: MEMBER_PROFILE_CHOSEN },
  "orchestrator.purposes.review_deep": { removed: MEMBER_PROFILE_CHOSEN },
  // Whether a member settles its plan first is its skill's to say.
  "orchestrator.plan_first": {
    removed:
      "方針を先にリーダーと相談するかどうかはスキルで決めることになりました（`/devhub-member` スキル、またはチームのスキル）。",
  },
};

/** `path` is `pattern`'s, a `*` segment any one key. */
function keyMatches(pattern: string, path: readonly string[]): boolean {
  const wanted = pattern.split(".");
  return (
    wanted.length === path.length &&
    wanted.every((one, index) => one === "*" || one === path[index])
  );
}

/** `segments` as TOML writes the key: a part that is not bare quoted. */
function tomlKey(segments: readonly string[]): string {
  return segments
    .map((one) => (/^[A-Za-z0-9_-]+$/u.test(one) ? one : JSON.stringify(one)))
    .join(".");
}

/** A key `REFUSED_KEYS` names, where it is in the document. */
interface RefusedFound {
  readonly pattern: string;
  /** The key's parts as the document has them (a part may hold a dot). */
  readonly segments: readonly string[];
  /** It is a table (`[…]`), not a value. */
  readonly table: boolean;
}

/**
 * Every key of `document` that `REFUSED_KEYS` names, matched on the parts
 * of its path as read (so a name with a dot in it is one part), in the
 * document's order. What is under a refused key is not looked into.
 */
function refusedKeysIn(document: Record<string, unknown>): RefusedFound[] {
  const found: RefusedFound[] = [];
  const patterns = Object.keys(REFUSED_KEYS);
  const visit = (value: unknown, segments: readonly string[]): void => {
    if (Array.isArray(value)) {
      value.forEach((one, index) => visit(one, [...segments, String(index)]));
      return;
    }
    if (!isPlainObject(value)) return;
    for (const [key, inner] of Object.entries(value)) {
      const path = [...segments, key];
      const pattern = patterns.find((one) => keyMatches(one, path));
      if (pattern === undefined) visit(inner, path);
      else found.push({ pattern, segments: path, table: isPlainObject(inner) });
    }
  };
  visit(document, []);
  return found;
}

/** What `refused` says, the key's parts given for a `moved` function. */
function refusedText(refused: RefusedKey, path: readonly string[]): string {
  if ("removed" in refused) return refused.removed;
  return typeof refused.moved === "string"
    ? refused.moved
    : refused.moved(path);
}

/**
 * What is said of the refused keys, in Japanese: for each kind, its keys
 * once, then why they went (or where), then what to do, a sentence each.
 */
export function retiredKeysSentences(
  kinds: readonly {
    readonly keys: readonly string[];
    readonly refused: RefusedKey;
    readonly path: readonly string[];
  }[],
): string {
  return kinds
    .map(({ keys, refused, path }) => {
      const these = keys.length === 1 ? "このキー" : "これらのキー";
      const named = keys.join("、");
      return "removed" in refused
        ? `${named} は使われなくなりました。${refusedText(refused, path)}${these}は削除してください。`
        : `${named} の内容は別の場所に移りました。${refusedText(refused, path)}そちらに書き移して、${these}は削除してください。`;
    })
    .join("");
}

/** What is said of `pattern` of `REFUSED_KEYS` alone, quoted as code, a `*` read `<name>`. */
export function retiredKeySentences(pattern: string): string {
  const refused = REFUSED_KEYS[pattern];
  if (refused === undefined) throw new Error(`${pattern} is not refused`);
  const path = pattern.split(".").map((one) => (one === "*" ? "<name>" : one));
  return retiredKeysSentences([
    { keys: [`\`${path.join(".")}\``], refused, path },
  ]);
}

/**
 * The refusal of the keys `REFUSED_KEYS` names, all of them at once, so one
 * edit of the file clears them: `retired_key` at the first, and every one
 * said in its kind's sentences (`retiredKeysSentences`).
 */
function refusal(found: readonly RefusedFound[]): ConfigError {
  const [first] = found;
  if (first === undefined) throw new Error("no key was refused");
  const named = (one: RefusedFound): string =>
    one.table ? `[${tomlKey(one.segments)}]` : tomlKey(one.segments);
  const kinds = new Map<string, RefusedFound[]>();
  for (const one of found)
    kinds.set(one.pattern, [...(kinds.get(one.pattern) ?? []), one]);
  return new ConfigError({
    code: "retired_key",
    path: tomlKey(first.segments),
    hint: retiredKeysSentences(
      [...kinds.entries()].map(([pattern, ones]) => {
        const refused = REFUSED_KEYS[pattern];
        if (refused === undefined) throw new Error(`${pattern} is not refused`);
        return {
          keys: ones.map(named),
          refused,
          path: (ones[0] ?? first).segments,
        };
      }),
    ),
  });
}

/** Watches every `checkKeys`: `configReference.test.ts` only, to see every key the parser takes. */
let keyObserver:
  | ((prefix: string, allowed: readonly string[]) => void)
  | undefined;

/**
 * Run `body` with `observer` told of each table the parser checks and the keys
 * it allows there. For the coverage test of `/devhub-config`
 * (`configReference.ts`): the parser's own lists, not a copy of them.
 */
export function observeConfigKeys<T>(
  observer: (prefix: string, allowed: readonly string[]) => void,
  body: () => T,
): T {
  const previous = keyObserver;
  keyObserver = observer;
  try {
    return body();
  } finally {
    keyObserver = previous;
  }
}

function checkKeys(
  table: Record<string, unknown>,
  allowed: readonly string[],
  prefix: string,
): void {
  keyObserver?.(prefix, allowed);
  for (const key of Object.keys(table)) {
    if (allowed.includes(key)) continue;
    const path = prefix.length > 0 ? `${prefix}.${key}` : key;
    throw new ConfigError({ code: "unknown_key", path });
  }
}

/**
 * `[editor]`'s keys (or `[language.<id>.editor]`'s): `extra` and the
 * settings, a namespace's (`completion`, `diagnostics`) a table of its own
 * keys.
 */
function checkEditorSettingKeys(
  editorTable: Record<string, unknown>,
  settings: readonly SettingDeclaration[],
  prefix: string,
  extra: readonly string[],
): void {
  const namespaces = new Map<string, string[]>();
  const top = [...extra];
  for (const setting of settings) {
    const [first, ...rest] = editorFilePath(setting.key) as [
      string,
      ...string[],
    ];
    if (rest.length === 0) {
      top.push(first);
      continue;
    }
    if (rest.length > 1)
      throw new Error(
        `config: ${setting.key} is nested more than one table deep`,
      );
    if (!namespaces.has(first)) {
      namespaces.set(first, []);
      top.push(first);
    }
    namespaces.get(first)?.push(rest[0] as string);
  }
  checkKeys(editorTable, top, prefix);
  for (const [namespace, keys] of namespaces) {
    const value = editorTable[namespace];
    if (value === undefined) continue;
    checkKeys(
      requireTable(value, `${prefix}.${namespace}`),
      keys,
      `${prefix}.${namespace}`,
    );
  }
}

/** The values of `settings` an `[editor]` table (or a language's) sets, each checked by its schema. */
function editorSettingValues(
  editorTable: Record<string, unknown>,
  settings: readonly SettingDeclaration[],
  prefix: string,
): Record<string, boolean | number | string> {
  const values: Record<string, boolean | number | string> = {};
  for (const setting of settings) {
    const path = editorFilePath(setting.key);
    let value: unknown = editorTable;
    for (const part of path)
      value = (value as Record<string, unknown> | undefined)?.[part];
    if (value === undefined) continue;
    if ("error" in checkValue(setting.schema, value))
      fail("invalid_type", `${prefix}.${path.join(".")}`);
    values[setting.key] = value as boolean | number | string;
  }
  return values;
}

/**
 * `[language.<id>.editor]`: the Editor settings that admit the language
 * scope, for the buffers of language `<id>` (`docs/editor.md` "Settings").
 * A language section holds only `editor` in this file (an extension's
 * settings' sections are `editor-settings.toml`'s).
 */
function editorLanguagesFromValue(
  value: unknown,
): Record<string, Record<string, boolean | number | string>> {
  if (value === undefined) return {};
  const table = requireTable(value, LANGUAGE_SECTION);
  const out: Record<string, Record<string, boolean | number | string>> = {};
  for (const [language, raw] of Object.entries(table)) {
    const at = `${LANGUAGE_SECTION}.${language}`;
    if (!LANGUAGE_ID.test(language)) fail("invalid_type", at);
    const section = requireTable(raw, at);
    checkKeys(section, ["editor"], at);
    const editor = requireTable(section["editor"] ?? {}, `${at}.editor`);
    checkEditorSettingKeys(editor, LANGUAGE_FILE_SETTINGS, `${at}.editor`, []);
    const values = editorSettingValues(
      editor,
      LANGUAGE_FILE_SETTINGS,
      `${at}.editor`,
    );
    if (Object.keys(values).length > 0) out[language] = values;
  }
  return out;
}

/** The Editor settings the file sets, by key, as `[editor]`'s keys and namespace tables. */
function editorSettingsTable(
  settings: Readonly<Record<string, boolean | number | string>>,
): Record<string, unknown> {
  const table: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    const path = editorFilePath(key);
    let at = table;
    for (const part of path.slice(0, -1)) {
      at[part] ??= {};
      at = at[part] as Record<string, unknown>;
    }
    at[path[path.length - 1] as string] = value;
  }
  return table;
}

function requireTable(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    fail("invalid_type", path);
  }
  return value;
}

/** A table of strings at `path`; absent: none. */
function stringTable(value: unknown, path: string): Record<string, string> {
  const strings: Record<string, string> = {};
  for (const [key, entry] of Object.entries(requireTable(value ?? {}, path))) {
    if (typeof entry !== "string") fail("invalid_type", `${path}.${key}`);
    strings[key] = entry;
  }
  return strings;
}

function optionalString(
  table: Record<string, unknown>,
  key: string,
  path: string,
  fallback: string,
): string {
  const value = table[key];
  if (value === undefined) return fallback;
  if (typeof value !== "string") fail("invalid_type", `${path}.${key}`);
  return value;
}

/**
 * A string the document must carry. Absence is a missing field, not a default:
 * there is no value DevHub could supply that would be the author's intent.
 */
function requiredString(
  table: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const value = table[key];
  if (value === undefined) fail("missing_required_field", `${path}.${key}`);
  if (typeof value !== "string") fail("invalid_type", `${path}.${key}`);
  return value;
}

function optionalNumber(
  table: Record<string, unknown>,
  key: string,
  path: string,
  fallback: number,
): number {
  const value = table[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number") fail("invalid_type", `${path}.${key}`);
  return value;
}

/** An `[agents]` number that must be finite and above zero (or at least zero). */
function positiveNumber(
  table: Record<string, unknown>,
  key: string,
  fallback: number,
  zeroAllowed: boolean,
): number {
  const value = optionalNumber(table, key, "agents", fallback);
  if (!Number.isFinite(value) || value < 0 || (!zeroAllowed && value === 0))
    fail("invalid_type", `agents.${key}`);
  return value;
}

/** A `general` number that is finite, zero allowed. */
function generalDuration(
  table: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const value = optionalNumber(table, key, "general", fallback);
  if (!Number.isFinite(value) || value < 0) {
    fail("invalid_type", `general.${key}`);
  }
  return value;
}

/** `[web]`: a host with no spaces, a port that is a whole number 1–65535. */
function validateWeb(web: WebConfig): void {
  if (web.host.trim() === "" || /\s/.test(web.host)) {
    fail("invalid_type", "web.host");
  }
  if (!Number.isInteger(web.port) || web.port < 1 || web.port > 65535) {
    fail("invalid_type", "web.port");
  }
  if (web.url !== undefined && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(web.url)) {
    fail("invalid_type", "web.url");
  }
}

function optionalBoolean(
  table: Record<string, unknown>,
  key: string,
  path: string,
  fallback: boolean,
): boolean {
  const value = table[key];
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") fail("invalid_type", `${path}.${key}`);
  return value;
}

function optionalStringArray(
  table: Record<string, unknown>,
  key: string,
  path: string,
  fallback: readonly string[],
): string[] {
  const value = table[key];
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    fail("invalid_type", `${path}.${key}`);
  }
  return value as string[];
}

const LANGUAGE_SERVER_KEYS = [
  "command",
  "package",
  "version",
  "languages",
  "root_markers",
  "root_required",
  "disable",
  "init_options_section",
  "person_only",
] as const;

function languageServersFromValue(
  value: unknown,
): Record<string, LanguageServerConfig> {
  const servers: Record<string, LanguageServerConfig> = {};
  for (const [name, entry] of Object.entries(
    requireTable(value ?? {}, "editor.language_servers"),
  )) {
    const path = `editor.language_servers.${name}`;
    const table = requireTable(entry, path);
    checkKeys(table, LANGUAGE_SERVER_KEYS, path);
    const list = (key: string, required: boolean): string[] => {
      if (required && table[key] === undefined)
        fail("missing_required_field", `${path}.${key}`);
      return optionalStringArray(table, key, path, []);
    };
    const absent = (key: string): string | undefined => {
      const value = table[key];
      if (value === undefined) return undefined;
      if (typeof value !== "string") fail("invalid_type", `${path}.${key}`);
      return value;
    };
    const pkg = absent("package");
    const version = absent("version");
    const section = absent("init_options_section");
    servers[name] = {
      command: list("command", pkg === undefined),
      ...(pkg === undefined ? {} : { package: pkg }),
      ...(version === undefined ? {} : { version }),
      languages: list("languages", true),
      rootMarkers: list("root_markers", false),
      rootRequired: optionalBoolean(table, "root_required", path, false),
      disable: list("disable", false).map((feature) => {
        if (!isLspClientFeature(feature))
          fail("invalid_language_server", `${path}.disable`);
        return feature;
      }),
      ...(section === undefined ? {} : { initOptionsSection: section }),
      personOnly: list("person_only", false).map((key) => {
        if (key.split(".").some((part) => part === ""))
          fail("invalid_language_server", `${path}.person_only`);
        return key;
      }),
    };
  }
  return servers;
}

const EXTENSION_KEYS = ["version", "enabled", "secrets", "hosts"] as const;

function extensionsFromValue(value: unknown): Record<string, ExtensionConfig> {
  const extensions: Record<string, ExtensionConfig> = {};
  for (const [name, entry] of Object.entries(
    requireTable(value ?? {}, "extensions"),
  )) {
    const path = `extensions.${name}`;
    const table = requireTable(entry, path);
    checkKeys(table, EXTENSION_KEYS, path);
    const secrets: Record<string, string> = {};
    for (const [slot, secret] of Object.entries(
      requireTable(table["secrets"] ?? {}, `${path}.secrets`),
    )) {
      if (typeof secret !== "string")
        fail("invalid_type", `${path}.secrets.${slot}`);
      secrets[slot] = secret;
    }
    const hosts: Record<string, string[]> = {};
    const hostsTable = requireTable(table["hosts"] ?? {}, `${path}.hosts`);
    for (const host of Object.keys(hostsTable))
      hosts[host] = optionalStringArray(hostsTable, host, `${path}.hosts`, []);
    extensions[name] = {
      version: requiredString(table, "version", path),
      enabled: optionalBoolean(table, "enabled", path, true),
      secrets,
      hosts,
    };
  }
  return extensions;
}

function validateLanguageServers(
  servers: Readonly<Record<string, LanguageServerConfig>>,
): void {
  for (const [name, server] of Object.entries(servers)) {
    const path = `editor.language_servers.${name}`;
    if (!LANGUAGE_SERVER_NAME.test(name)) fail("invalid_language_server", path);
    if (
      server.package !== undefined &&
      !LANGUAGE_SERVER_NAME.test(server.package)
    )
      fail("invalid_language_server", `${path}.package`);
    if (
      server.version !== undefined &&
      (server.package === undefined ||
        server.version === "" ||
        /\s/u.test(server.version))
    )
      fail("invalid_language_server", `${path}.version`);
    if (
      (server.package === undefined && server.command.length === 0) ||
      server.command[0] === ""
    )
      fail("invalid_language_server", `${path}.command`);
    if (server.command.some((word) => word.includes("\0")))
      fail("invalid_string", `${path}.command`);
    if (server.languages.length === 0 || server.languages.includes(""))
      fail("invalid_language_server", `${path}.languages`);
    // A glob is one name, matched against a directory's entries.
    if (
      server.rootMarkers.some(
        (marker) =>
          marker === "" || (isRootMarkerGlob(marker) && marker.includes("/")),
      )
    )
      fail("invalid_language_server", `${path}.root_markers`);
    if (server.rootRequired && server.rootMarkers.length === 0)
      fail("invalid_language_server", `${path}.root_required`);
    if (new Set(server.disable).size !== server.disable.length)
      fail("invalid_language_server", `${path}.disable`);
  }
}

function validateExtensions(
  extensions: Readonly<Record<string, ExtensionConfig>>,
): void {
  for (const [name, extension] of Object.entries(extensions)) {
    const path = `extensions.${name}`;
    if (!EXTENSION_NAME.test(name)) fail("invalid_extension", path);
    if (extension.version === "" || /\s/u.test(extension.version))
      fail("invalid_extension", `${path}.version`);
    for (const [slot, secret] of Object.entries(extension.secrets)) {
      if (slot === "") fail("invalid_extension", `${path}.secrets`);
      checkSecretReference(`${path}.secrets.${slot}`, secret);
    }
    // The keys and capability names (`ipc/extensionManifest.ts`);
    // against the installed manifest, main's `checkHostGrants`.
    const [hostProblem] = parseHostGrants(extension.hosts).problems;
    if (hostProblem) fail("invalid_extension", `${path}.${hostProblem.path}`);
  }
}

/**
 * `[themes.<name>]`: every colour `#rrggbb` (or `#rgb`), `palette` exactly
 * sixteen of them. Each problem names the field it is in.
 */
function customThemeFromTable(value: unknown, name: string): CustomThemeConfig {
  const path = `themes.${name}`;
  const table = requireTable(value, path);
  checkKeys(table, CUSTOM_THEME_KEYS, path);
  if (
    name.trim() === "" ||
    /[,]/.test(name) ||
    /^\s*(light|dark)\s*:/i.test(name)
  ) {
    // A name `appearance.theme` could not spell.
    fail("invalid_theme", path);
  }
  const color = (key: string, required: boolean): string | undefined => {
    const field = table[key];
    if (field === undefined) {
      if (required) fail("missing_required_field", `${path}.${key}`);
      return undefined;
    }
    if (typeof field !== "string") fail("invalid_type", `${path}.${key}`);
    if (!isHexColor(field.trim())) fail("invalid_theme", `${path}.${key}`);
    return field.trim();
  };
  const palette = table["palette"];
  if (palette === undefined) fail("missing_required_field", `${path}.palette`);
  if (!Array.isArray(palette)) fail("invalid_type", `${path}.palette`);
  if (palette.length !== 16) fail("invalid_theme", `${path}.palette`);
  palette.forEach((entry: unknown, index) => {
    if (typeof entry !== "string" || !isHexColor(entry.trim())) {
      fail("invalid_theme", `${path}.palette[${String(index)}]`);
    }
  });
  const optional = (key: string, field: keyof CustomThemeConfig) => {
    const found = color(key, false);
    return found === undefined ? {} : { [field]: found };
  };
  return {
    name,
    background: color("background", true) as string,
    foreground: color("foreground", true) as string,
    ...optional("cursor", "cursor"),
    ...optional("cursor_text", "cursorText"),
    ...optional("selection_background", "selectionBackground"),
    ...optional("selection_foreground", "selectionForeground"),
    palette: (palette as string[]).map((entry) => entry.trim()),
  };
}

function customThemesFromValue(value: unknown): CustomThemeConfig[] {
  if (value === undefined) return [];
  const table = requireTable(value, "themes");
  return Object.entries(table).map(([name, entry]) =>
    customThemeFromTable(entry, name),
  );
}

function customThemeToTable(
  theme: CustomThemeConfig,
): Record<string, TomlValue> {
  return {
    background: theme.background,
    foreground: theme.foreground,
    ...(theme.cursor === undefined ? {} : { cursor: theme.cursor }),
    ...(theme.cursorText === undefined
      ? {}
      : { cursor_text: theme.cursorText }),
    ...(theme.selectionBackground === undefined
      ? {}
      : { selection_background: theme.selectionBackground }),
    ...(theme.selectionForeground === undefined
      ? {}
      : { selection_foreground: theme.selectionForeground }),
    palette: [...theme.palette],
  };
}

export function isValidSocketName(value: string): boolean {
  return (
    value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_.-]+$/.test(value)
  );
}

export function isSafeTmuxArgument(argument: string): boolean {
  return argument === "-u" || argument === "-2";
}

function isEnvironmentName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

function validateId(id: string, path: string): void {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) {
    fail("invalid_id", path);
  }
}

/** An absolute path, `~`, or one starting with `~/`: what a folder setting takes. */
function isHomeOrAbsolutePath(path: string): boolean {
  return (
    !path.includes("\0") &&
    (path.startsWith("/") || path === "~" || path.startsWith("~/"))
  );
}

function validatePath(path: string, key: string): void {
  if (!isHomeOrAbsolutePath(path)) {
    fail("invalid_workspace_path", key);
  }
}

function validateRuntimes(runtimes: RuntimeConfig): void {
  for (const [key, value] of [
    ["shell", runtimes.shell],
    ["git", runtimes.git],
    ["op", runtimes.op],
  ] as const) {
    if (value.includes("\0")) {
      fail("invalid_string", `runtimes.${key}`);
    }
    const valid =
      value.startsWith("/") ||
      value === "~" ||
      value.startsWith("~/") ||
      (value.length > 0 && !value.includes("/"));
    if (!valid) {
      fail("invalid_runtime", `runtimes.${key}`);
    }
  }
  if (!isValidSocketName(runtimes.tmux_socket_name)) {
    fail("invalid_socket_name", "runtimes.tmux_socket_name");
  }
  runtimes.tmux_args.forEach((argument, index) => {
    if (argument.includes("\0")) {
      fail("invalid_string", `runtimes.tmux_args[${String(index)}]`);
    }
    if (!isSafeTmuxArgument(argument)) {
      fail("forbidden_tmux_argument", `runtimes.tmux_args[${String(index)}]`);
    }
  });
}

function validateAppearance(appearance: AppearanceConfig): void {
  // Named on its own, and by the key it came from: a font family is the one
  // value in this table a person types freely, so a refusal that says only
  // "appearance" is a refusal they cannot act on.
  if (!isValidFontFamily(appearance.terminalFontFamily)) {
    fail("invalid_font_family", "appearance.terminal_font_family");
  }
  // Each by its own key: a read leaves out only the key that is wrong
  // (`readConfig`), not the whole table with it.
  const wrong: readonly (readonly [string, boolean])[] = [
    [
      "terminal_font_size",
      appearance.terminalFontSize < MIN_TERMINAL_FONT_SIZE ||
        appearance.terminalFontSize > MAX_TERMINAL_FONT_SIZE,
    ],
    [
      "terminal_line_height",
      !Number.isFinite(appearance.terminalLineHeight) ||
        appearance.terminalLineHeight < 1 ||
        appearance.terminalLineHeight > 2,
    ],
    [
      "terminal_font_thicken",
      typeof appearance.terminalFontThicken !== "boolean",
    ],
    [
      "terminal_scroll_sensitivity",
      !Number.isFinite(appearance.terminalScrollSensitivity) ||
        appearance.terminalScrollSensitivity < 0.1 ||
        appearance.terminalScrollSensitivity > 20,
    ],
    ["mode", !APPEARANCE_MODES.includes(appearance.mode)],
    ["title_bar", !TITLE_BAR_MODES.includes(appearance.titleBar)],
    [
      "sidebar_density",
      appearance.sidebarDensity !== "compact" &&
        appearance.sidebarDensity !== "comfortable",
    ],
    ["terminal_margin", appearance.terminalMargin > MAX_TERMINAL_MARGIN],
  ];
  for (const [key, isWrong] of wrong)
    if (isWrong) fail("invalid_appearance", `appearance.${key}`);
  if ("problem" in parseThemeSelection(appearance.theme)) {
    fail("invalid_theme", "appearance.theme");
  }
}

/** The file's own themes, as a save would write them: each a valid table. */
function validateThemes(themes: readonly CustomThemeConfig[]): void {
  const seen = new Set<string>();
  for (const theme of themes) {
    const path = `themes.${theme.name}`;
    if (seen.has(theme.name)) fail("duplicate_identity", path);
    seen.add(theme.name);
    customThemeFromTable(customThemeToTable(theme), theme.name);
  }
}

/**
 * The keyboard, as a set rather than one entry at a time.
 *
 * Every problem `checkKeybindings` finds is a refusal here, and the *first* of
 * them is the one the diagnostic names — the config's own rule everywhere else:
 * the whole file is validated before any of it is adopted, so DevHub goes on
 * running the last table that parsed and the person is told which line to fix
 * rather than discovering it by pressing a key that does nothing.
 */
function validateKeybindings(keybindings: readonly KeybindingSpec[]): void {
  const problem = checkKeybindings(keybindings)[0];
  if (!problem) return;
  throw new ConfigError({
    code:
      problem.code === "unknown_command"
        ? "unknown_command"
        : problem.code === "duplicate_key"
          ? "duplicate_identity"
          : "invalid_keybinding",
    path: problem.path,
    hint: problem.detail,
  });
}

/**
 * `[[keybindings]]`, read: `keys`, `in` (one place or a list), `on` (one
 * platform or a list; none: every one), `command`, `args`.
 */
function keybindingsFromValue(value: unknown): readonly KeybindingSpec[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail("invalid_type", "keybindings");
  return (value as unknown[]).map((raw, index) => {
    const path = `keybindings[${String(index)}]`;
    const entry = requireTable(raw, path);
    checkKeys(entry, ["keys", "in", "on", "command", "args"], path);
    const keys = entry["keys"];
    if (typeof keys !== "string") fail("invalid_type", `${path}.keys`);
    const command = entry["command"];
    if (typeof command !== "string") fail("invalid_type", `${path}.command`);
    const where = entry["in"];
    const places =
      typeof where === "string" ? [where] : Array.isArray(where) ? where : null;
    if (places === null || !places.every((p) => typeof p === "string"))
      fail("invalid_type", `${path}.in`);
    const on = entry["on"];
    const platforms =
      on === undefined
        ? undefined
        : typeof on === "string"
          ? [on]
          : Array.isArray(on)
            ? on
            : null;
    if (
      platforms === null ||
      (platforms !== undefined &&
        !platforms.every((p) => typeof p === "string"))
    )
      fail("invalid_type", `${path}.on`);
    const args = entry["args"] ?? [];
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string"))
      fail("invalid_type", `${path}.args`);
    return {
      keys: keys as string,
      in: places as string[],
      ...(platforms === undefined ? {} : { on: platforms as string[] }),
      command: command as string,
      args: args as string[],
    };
  });
}

/** One binding as the file writes it: `in` and `on` a string when they are one. */
function keybindingToTable(spec: KeybindingSpec): Record<string, unknown> {
  return {
    keys: spec.keys,
    in: spec.in.length === 1 ? spec.in[0] : [...spec.in],
    ...(spec.on === undefined
      ? {}
      : { on: spec.on.length === 1 ? spec.on[0] : [...spec.on] }),
    command: spec.command,
    ...(spec.args.length === 0 ? {} : { args: [...spec.args] }),
  };
}

function validateWorkspaceSources(sources: readonly WorkspaceSource[]): void {
  const seen = new Map<string, number>();
  sources.forEach((source, index) => {
    const prefix = `workspace_sources[${String(index)}]`;
    const previous = seen.get(source.id);
    if (previous !== undefined) {
      fail("duplicate_identity", `${prefix}.id (also ${String(previous)})`);
    }
    seen.set(source.id, index);
    validateId(source.id, `${prefix}.id`);
    if (source.type === "filesystem") {
      validatePath(source.path, `${prefix}.path`);
      const maxDepth = source.max_depth ?? source.min_depth;
      if (maxDepth < source.min_depth || maxDepth > 16) {
        fail("invalid_workspace_depth", `${prefix}.max_depth`);
      }
      if (source.kinds.length === 0) {
        fail("invalid_workspace_kind", `${prefix}.kinds`);
      }
      const hasDirectory = source.kinds.includes("directory");
      const hasGit = source.kinds.some(
        (kind) => kind === "git_repository" || kind === "git_worktree",
      );
      if (hasDirectory && hasGit) {
        fail("invalid_workspace_kind", `${prefix}.kinds`);
      }
      source.exclude_names.forEach((name, excludeIndex) => {
        if (
          name.length === 0 ||
          name.includes("\0") ||
          name.includes("/") ||
          name.includes("\\") ||
          /[*?[\]{}]/.test(name)
        ) {
          fail(
            "invalid_exclusion",
            `${prefix}.exclude_names[${String(excludeIndex)}]`,
          );
        }
      });
    } else if (source.type === "date") {
      validatePath(source.path, `${prefix}.path`);
      // The one thing about a template that can be wrong without knowing what
      // day it is. Taking the rest of the path literally instead would offer a
      // folder nobody named, on a path nobody would recognise as the mistake.
      if (!dateTemplateBracketsBalance(source.path)) {
        fail("invalid_date_template", `${prefix}.path`);
      }
      // The other thing that can be wrong without knowing what day it is, and
      // the one nobody would ever see: a segment that is a word with a token
      // hiding in it expands into something else entirely, and all the picker
      // can say afterwards is that a folder is not there.
      const ambiguity = dateTemplateAmbiguity(source.path);
      if (ambiguity) {
        fail(
          "ambiguous_date_token",
          `${prefix}.path (source "${source.id}": the segment "${ambiguity.segment}" contains the date token ${ambiguity.token}; write it as ${ambiguity.escaped} to keep it as text)`,
        );
      }
    } else {
      if (
        source.command.length === 0 ||
        source.command.some((argument) => argument.includes("\0"))
      ) {
        fail("invalid_command", `${prefix}.command`);
      }
      if (source.timeout_ms < 100 || source.timeout_ms > 30000) {
        fail("invalid_timeout", `${prefix}.timeout_ms`);
      }
    }
  });
}

/**
 * The actions, as a set rather than one at a time.
 *
 * Ids follow the same rule every other identifier in this file follows, because
 * they are the same kind of thing: what the config calls an entry, and what the
 * flow's answer names. Two actions with one id would make the flow's answer
 * ambiguous, so the second is refused the way a duplicate source is.
 */
function validateAgentActions(actions: readonly ConfiguredAgentAction[]): void {
  const seen = new Map<string, number>();
  actions.forEach((action, index) => {
    const prefix = `agent_actions[${String(index)}]`;
    const previous = seen.get(action.id);
    if (previous !== undefined) {
      fail("duplicate_identity", `${prefix}.id (also ${String(previous)})`);
    }
    seen.set(action.id, index);
    validateId(action.id, `${prefix}.id`);
    // A nameless action is a row in the flow with nothing written on it.
    if (action.display_name.trim().length === 0) {
      fail("invalid_profile", `${prefix}.display_name`);
    }
    // The Issue flow is not a button, so an Issue action cannot ask for one.
    if (action.button && !isSmartButtonTrigger(action.trigger)) {
      fail("invalid_profile", `${prefix}.button`);
    }
  });
}

function validateAgentProfiles(
  profiles: readonly ConfiguredAgentProfile[],
  how: ConfigCheck,
  written: readonly ConfiguredAgentProfile[],
): void {
  const seen = new Map<string, number>();
  profiles.forEach((profile, index) => {
    const prefix = `agent_profiles[${String(index)}]`;
    const previous = seen.get(profile.id);
    if (previous !== undefined) {
      fail("duplicate_identity", `${prefix}.id (also ${String(previous)})`);
    }
    seen.set(profile.id, index);
    validateId(profile.id, `${prefix}.id`);
    // The orchestrator's own id: a file that already has such a profile
    // still loads, and DevHub runs without that one profile
    // (`withoutReservedProfile`); only a save that would add it is refused.
    if (
      profile.id === ORCHESTRATOR_LAUNCH_ID &&
      how === "save" &&
      !written.some((other) => other.id === ORCHESTRATOR_LAUNCH_ID)
    ) {
      fail("reserved_profile_id", `${prefix}.id`);
    }
    if (
      profile.display_name.trim().length === 0 ||
      profile.display_name.includes("\0")
    ) {
      fail("invalid_profile", `${prefix}.display_name`);
    }
    if (profile.command.trim().length === 0 || profile.command.includes("\0")) {
      fail("invalid_profile", `${prefix}.command`);
    }
    if (profile.args.some((argument) => argument.includes("\0"))) {
      fail("invalid_profile", `${prefix}.args`);
    }
    if (
      profile.description !== undefined &&
      (profile.description.includes("\0") || profile.description.length > 300)
    ) {
      fail("invalid_profile", `${prefix}.description`);
    }
    if (
      profile.advisor !== undefined &&
      (profile.kind !== "claude" ||
        profile.advisor.trim() === "" ||
        profile.advisor.includes("\0"))
    ) {
      fail("invalid_profile", `${prefix}.advisor`);
    }
    if (
      profile.bare === true &&
      profile.kind !== "claude" &&
      profile.kind !== "codex"
    ) {
      fail("invalid_profile", `${prefix}.bare`);
    }
    for (const [key, value] of Object.entries(profile.env)) {
      if (!isEnvironmentName(key)) {
        fail("invalid_environment_key", `${prefix}.env`);
      }
      if (value.includes("\0")) {
        fail("invalid_string", `${prefix}.env`);
      }
    }
    // A key as plain text is not written: saved, it would be in the file
    // and on every launch's command line. A file that already has one still
    // loads — the profile is refused at its start (`plaintextSecretsProblem`)
    // and the rest of the settings work — so an upgrade costs one profile,
    // never the whole file. Nor does a save of other settings fail on it:
    // what the file already says (`written`) is kept as it is, and only a
    // key the save would add is refused.
    if (how === "save") {
      const before = written.find((other) => other.id === profile.id);
      const added = plaintextAdded(profile, before);
      if (added !== undefined) fail(added.code, `${prefix}.${added.path}`);
    }
    checkSecretEnv(profile.secret_env ?? {}, profile.env, prefix);
  });
}

/**
 * A `secret_env` (`prefix` its table's owner): each name a variable's, each
 * value a secret reference, and no variable in `env` too — one variable, one
 * source, or which value the program sees would be left to the order the two
 * are applied in.
 */
function checkSecretEnv(
  secretEnv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>,
  prefix: string,
): void {
  for (const [key, ref] of Object.entries(secretEnv)) {
    if (!isEnvironmentName(key))
      fail("invalid_environment_key", `${prefix}.secret_env`);
    checkSecretReference(`${prefix}.secret_env.${key}`, ref);
    if (Object.hasOwn(env, key))
      throw new ConfigError({
        code: "invalid_profile_secret",
        path: `${prefix}.secret_env.${key}`,
        hint: `${key} が ${prefix}.env と ${prefix}.secret_env の両方にあります。変数は片方にだけ書いてください: シークレットなら secret_env に参照で、そうでなければ env に。`,
      });
  }
}

/**
 * What a save would add of a key in plain text to what the file says now
 * (`before`): the path of the first such variable or key argument, or none.
 * A variable is kept when the file has it with the same value; a key
 * argument when the file has the same flag with the same value. A mark the
 * Settings window was sent in place of a key (`PLAINTEXT_KEPT`) that is
 * still there was not given back to a key of the file (`unmaskPlaintext`),
 * so it is refused under any name.
 */
function plaintextAdded(
  profile: {
    readonly env: Readonly<Record<string, string>>;
    readonly args: readonly string[];
  },
  before:
    | {
        readonly env: Readonly<Record<string, string>>;
        readonly args: readonly string[];
      }
    | undefined,
):
  | {
      readonly code: "plaintext_secret" | "plaintext_mark_in_file";
      readonly path: string;
    }
  | undefined {
  // The file itself giving the mark as a value: no save can tell it from
  // the mark the window was sent, so none is made until the file says
  // something else there.
  for (const [name, value] of Object.entries(before?.env ?? {})) {
    if (value === PLAINTEXT_KEPT)
      return { code: "plaintext_mark_in_file", path: `env.${name}` };
  }
  if ((before?.args ?? []).some(isMark))
    return { code: "plaintext_mark_in_file", path: "args" };
  // A mark still here had no key of the file to come back to.
  for (const [name, value] of Object.entries(profile.env)) {
    if (value === PLAINTEXT_KEPT)
      return { code: "plaintext_secret", path: `env.${name}` };
  }
  if (profile.args.some(isMark))
    return { code: "plaintext_secret", path: "args" };
  const now = plaintextSecrets({
    env: Object.entries(profile.env),
    args: profile.args,
  });
  const had = plaintextSecrets({
    env: Object.entries(before?.env ?? {}),
    args: before?.args ?? [],
  });
  const variable = now.variables.find(
    (name) =>
      !had.variables.includes(name) || before?.env[name] !== profile.env[name],
  );
  if (variable !== undefined)
    return { code: "plaintext_secret", path: `env.${variable}` };
  const kept = had.arguments.map((each) => `${each.flag}\0${each.value ?? ""}`);
  for (const each of now.arguments) {
    const at = kept.indexOf(`${each.flag}\0${each.value ?? ""}`);
    if (at === -1) return { code: "plaintext_secret", path: "args" };
    kept.splice(at, 1);
  }
  return undefined;
}

/** An argument that is the mark, alone or as a key flag's joined value. */
function isMark(argument: string): boolean {
  return (
    argument === PLAINTEXT_KEPT ||
    SECRET_ARGUMENT_FLAGS.some(
      (flag) => argument === `${flag}=${PLAINTEXT_KEPT}`,
    )
  );
}

/**
 * Every place the Settings window was sent `PLAINTEXT_KEPT` for a key of the
 * file (`maskPlaintext`), given its value back from what the file says now
 * (`written`): the profiles' env and args, by profile id, and `[orchestrator]
 * env`. What has nothing to come back to stays the mark, which the save
 * refuses (`plaintextAdded`).
 */
export function unmaskConfig(config: Config, written: Config): Config {
  return {
    ...config,
    agentProfiles: config.agentProfiles.map((profile) => {
      const before = written.agentProfiles.find(
        (other) => other.id === profile.id,
      );
      return {
        ...profile,
        ...unmaskPlaintext(profile.env, profile.args, before),
      };
    }),
    orchestrator: {
      ...config.orchestrator,
      env: unmaskPlaintext(config.orchestrator.env, [], {
        env: written.orchestrator.env,
        args: [],
      }).env,
    },
  };
}

/** `config` as the Settings window is sent it: no key of the file in plain text (`maskPlaintext`). */
export function maskConfig(config: Config): Config {
  return {
    ...config,
    agentProfiles: config.agentProfiles.map((profile) => ({
      ...profile,
      ...maskPlaintext(profile.env, profile.args),
    })),
    orchestrator: {
      ...config.orchestrator,
      env: maskPlaintext(config.orchestrator.env, []).env,
    },
  };
}

/**
 * What the check is for: a file being read (`load`), which keeps what only
 * one profile's start refuses, or settings being written (`save`), which
 * add none of it to what the file says now (`written`).
 */
export type ConfigCheck = "load" | "save";

export function validateConfig(
  config: Config,
  how: ConfigCheck = "save",
  written?: Config,
): void {
  if (config.version !== CONFIG_SCHEMA_VERSION) {
    fail("unsupported_version", "version");
  }
  validateRuntimes(config.runtimes);
  validateAppearance(config.appearance);
  validateThemes(config.themes);
  if (!isMacOptionIsMeta(config.terminal.macOptionIsMeta)) {
    fail("invalid_mac_option_is_meta", "terminal.mac_option_is_meta");
  }
  if (!isVoiceModelId(config.voice.model)) {
    fail("invalid_voice_model", "voice.model");
  }
  validateLanguageServers(config.editor.languageServers);
  validateExtensions(config.extensions);
  validateWeb(config.web);
  validateKeybindings(config.keybindings);
  validateWorkspaceSources(config.workspaceSources);
  if (scratchDailyProblem(config.scratch.daily)) {
    fail("invalid_scratch_daily", "scratch.daily");
  }
  const projectDirectory = config.projects.directory;
  if (
    projectDirectory !== undefined &&
    !isHomeOrAbsolutePath(projectDirectory)
  ) {
    fail("invalid_project_directory", "projects.directory");
  }
  const orchestratorKey = orchestratorProblem(config.orchestrator);
  if (orchestratorKey !== undefined) {
    fail("invalid_orchestrator", `orchestrator.${orchestratorKey}`);
  }
  if (resumeMessageProblem(config.agents.resume_after_limit_message)) {
    fail("invalid_resume_message", "agents.resume_after_limit_message");
  }
  config.claude.api_keys.forEach((ref, index) =>
    checkSecretReference(`claude.api_keys[${String(index)}]`, ref),
  );
  const claudeKey = claudeProblem(config.claude);
  if (claudeKey !== undefined) fail("invalid_claude", `claude.${claudeKey}`);
  validateSecrets(config.secrets);
  validateCredentials(config.credentials);
  validateSsh(config.ssh);
  checkSecretEnv(
    config.orchestrator.secret_env,
    config.orchestrator.env,
    "orchestrator",
  );
  // Each account is a Claude profile: its own CLAUDE_CONFIG_DIR, its sign-in.
  for (const id of config.claude.accounts) {
    const named = config.agentProfiles.find((profile) => profile.id === id);
    if (named?.kind !== "claude") fail("invalid_claude", "claude.accounts");
  }
  for (const cli of CLI_NAMES) {
    const key = cliStartProblem(cli, config.agents[cli]);
    if (key !== undefined) fail("invalid_cli_default", `agents.${cli}.${key}`);
  }
  validateAgentProfiles(
    config.agentProfiles,
    how,
    written?.agentProfiles ?? [],
  );
  // Each purpose names one of the profiles: reported here, not at the first
  // start. The orchestrator's side starts GUI agents only (Claude or Codex).
  for (const [purpose, ids] of Object.entries(config.orchestrator.purposes)) {
    const path = `orchestrator.purposes.${purpose}`;
    if (!isPurpose(purpose) || ids === undefined || ids.length === 0)
      fail("invalid_orchestrator_purpose", path);
    for (const id of ids) {
      const named = config.agentProfiles.find((profile) => profile.id === id);
      if (named === undefined) fail("invalid_orchestrator_purpose", path);
      if (profilePresentation(named) !== "gui")
        fail("invalid_orchestrator_purpose", path);
    }
  }
  for (const [name, text] of Object.entries(config.orchestrator.texts)) {
    const problem = injectedTextProblem(name, text);
    if (problem !== undefined)
      throw new ConfigError({
        code: "invalid_orchestrator_text",
        path: `orchestrator.texts.${name}`,
        hint: problem,
      });
  }
  for (const [key, value] of Object.entries(config.orchestrator.env)) {
    if (!isEnvironmentName(key))
      fail("invalid_environment_key", "orchestrator.env");
    if (value.includes("\0")) fail("invalid_string", "orchestrator.env");
  }
  // The orchestrator's env by the profiles' rule: loaded as the file says,
  // refused at the start of its sessions, never added by a save.
  if (how === "save") {
    const added = plaintextAdded(
      { env: config.orchestrator.env, args: [] },
      written === undefined
        ? undefined
        : { env: written.orchestrator.env, args: [] },
    );
    if (added !== undefined) fail(added.code, `orchestrator.${added.path}`);
  }
  validateAgentActions(config.agentActions);
}

// ------------------------------------------------------------------ parsing

const TOP_LEVEL_KEYS = [
  "version",
  "general",
  "runtimes",
  "appearance",
  "themes",
  "terminal",
  "editor",
  LANGUAGE_SECTION,
  "extensions",
  "voice",
  "browser",
  "web",
  "keybindings",
  "workspace_sources",
  "scratch",
  "projects",
  "orchestrator",
  "agents",
  "claude",
  "secrets",
  "credentials",
  "ssh",
  "agent_profiles",
  "agent_actions",
] as const;

/**
 * The `[claude]` key that is wrong, if one is: a variable name that is not
 * one, `ANTHROPIC_API_KEY` itself (DevHub's own environment would then put
 * every Agent on API), an empty Keychain service, a budget that is not a
 * positive finite number. (The fallback on with nowhere named for its key
 * does nothing, and Settings says so.)
 */
function claudeIsDefault(claude: ClaudeConfig): boolean {
  return CLAUDE_CONFIG_KEYS.every((key) =>
    claudeKeyIsDefault(key, claude[key]),
  );
}

function claudeKeyIsDefault(key: string, value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  return value === DEFAULT_CLAUDE_CONFIG[key as keyof ClaudeConfig];
}

/** `[secrets]`: references and sources, each by its own parser. */
function validateSecrets(secrets: SecretsConfig): void {
  secrets.for_agents.forEach((ref, index) =>
    checkSecretReference(`secrets.for_agents[${String(index)}]`, ref),
  );
  secrets.remember_until_quit.forEach((source, index) => {
    const problem = secretSourceProblem(source);
    if (problem !== undefined)
      throw new ConfigError({
        code: "invalid_secret_reference",
        path: `secrets.remember_until_quit[${String(index)}]`,
        hint: problem,
      });
  });
}

/** `[ssh]`: `agent` by its rule; `[[ssh.keys]]` each entry by its schema, then by the rules between its keys. */
function validateSsh(ssh: SshConfig): void {
  if (ssh.agent !== undefined) {
    const problem = sshAgentProblem(ssh.agent);
    if (problem !== undefined)
      throw new ConfigError({
        code: "invalid_ssh",
        path: "ssh.agent",
        hint: problem,
      });
  }
  ssh.keys.forEach((entry, index) => {
    const path = `ssh.keys[${String(index)}]`;
    const checked = checkValue(SSH_KEY_SCHEMA, entry);
    if ("error" in checked)
      throw new ConfigError({
        code: "invalid_ssh",
        path: `${path}${checked.path ?? ""}`,
        hint: checked.error,
      });
    const problem = sshKeyProblem(entry);
    if (problem !== undefined)
      throw new ConfigError({
        code:
          problem.at === ".key" || problem.at === ".passphrase"
            ? "invalid_secret_reference"
            : "invalid_ssh",
        path: `${path}${problem.at}`,
        hint: problem.problem,
      });
  });
}

/** `[ssh]` as the file has it: `agent` a string, each `[[ssh.keys]]` entry by its schema. */
function sshFromTable(value: unknown): SshConfig {
  const table = requireTable(value ?? {}, "ssh");
  checkKeys(table, SSH_CONFIG_KEYS, "ssh");
  const agent = table["agent"];
  if (agent !== undefined && typeof agent !== "string")
    fail("invalid_type", "ssh.agent");
  const raw = table["keys"];
  if (raw !== undefined && !Array.isArray(raw))
    fail("invalid_type", "ssh.keys");
  return {
    agent,
    keys: ((raw ?? []) as unknown[]).map((entry, index) => {
      const path = `ssh.keys[${String(index)}]`;
      if (typeof entry === "object" && entry !== null && !Array.isArray(entry))
        checkKeys(
          entry as Record<string, unknown>,
          Object.keys(SSH_KEY_SCHEMA.keys),
          path,
        );
      const checked = checkValue(SSH_KEY_SCHEMA, entry);
      if ("error" in checked)
        throw new ConfigError({
          code: "invalid_ssh",
          path: `${path}${checked.path ?? ""}`,
          hint: checked.error,
        });
      return checked.value as SshKeyEntry;
    }),
  };
}

/** `[credentials]`: each source by the one parser of sources. */
function validateCredentials(credentials: CredentialsConfig): void {
  credentials.sources.forEach((source, index) => {
    const problem = secretSourceProblem(source);
    if (problem !== undefined)
      throw new ConfigError({
        code: "invalid_secret_reference",
        path: `credentials.sources[${String(index)}]`,
        hint: problem,
      });
  });
}

export function claudeProblem(
  claude: ClaudeConfig,
): (typeof CLAUDE_CONFIG_KEYS)[number] | undefined {
  const weekly = claude.api_switch_weekly_percent;
  if (!Number.isInteger(weekly) || weekly < 1 || weekly > 100)
    return "api_switch_weekly_percent";
  const limit = claude.api_monthly_limit_usd;
  if (!Number.isFinite(limit) || limit < 0) return "api_monthly_limit_usd";
  if (
    claude.api_keys.some((ref) => secretRefProblem(ref) !== undefined) ||
    new Set(claude.api_keys).size !== claude.api_keys.length
  )
    return "api_keys";
  if (new Set(claude.accounts).size !== claude.accounts.length)
    return "accounts";
  return undefined;
}

function workspaceSourceFromTable(
  value: unknown,
  index: number,
): WorkspaceSource {
  const prefix = `workspace_sources[${String(index)}]`;
  const table = requireTable(value, prefix);
  const type = table["type"];
  if (type === "date") {
    checkKeys(table, ["id", "type", "path", "create_if_missing"], prefix);
    return {
      type: "date",
      id: optionalString(table, "id", prefix, ""),
      path: optionalString(table, "path", prefix, ""),
      create_if_missing: optionalBoolean(
        table,
        "create_if_missing",
        prefix,
        true,
      ),
    };
  }
  if (type === "command") {
    checkKeys(table, ["id", "type", "command", "timeout_ms"], prefix);
    return {
      type: "command",
      id: optionalString(table, "id", prefix, ""),
      command: optionalStringArray(table, "command", prefix, []),
      timeout_ms: optionalNumber(table, "timeout_ms", prefix, 2000),
    };
  }
  if (type === "filesystem") {
    checkKeys(
      table,
      [
        "id",
        "type",
        "path",
        "min_depth",
        "max_depth",
        "kinds",
        "include_hidden",
        "exclude_names",
      ],
      prefix,
    );
    const maxDepth = table["max_depth"];
    if (maxDepth !== undefined && typeof maxDepth !== "number") {
      fail("invalid_type", `${prefix}.max_depth`);
    }
    const kinds = optionalStringArray(table, "kinds", prefix, ["directory"]);
    for (const kind of kinds) {
      if (
        kind !== "directory" &&
        kind !== "git_repository" &&
        kind !== "git_worktree"
      ) {
        fail("invalid_workspace_kind", `${prefix}.kinds`);
      }
    }
    return {
      type: "filesystem",
      id: optionalString(table, "id", prefix, ""),
      path: optionalString(table, "path", prefix, ""),
      min_depth: optionalNumber(table, "min_depth", prefix, 0),
      max_depth: maxDepth as number | undefined,
      kinds: kinds as WorkspaceKind[],
      include_hidden: optionalBoolean(table, "include_hidden", prefix, false),
      exclude_names: optionalStringArray(
        table,
        "exclude_names",
        prefix,
        DEFAULT_EXCLUDE_NAMES,
      ),
    };
  }
  return fail("invalid_type", `${prefix}.type`);
}

/**
 * The actions, as the file spells them, over the ones DevHub ships.
 *
 * `[agent_actions.<trigger>.<id>]`, a table two deep. Tables and not an array
 * of tables, and that is the whole point of the shape: an array is a list a
 * file states in full, so a file that had ever saved one action was a file
 * that had deleted every other — including the three DevHub added afterwards,
 * which is why nobody had commit, push or pull-request buttons. Keyed tables
 * cannot do that: a key somebody writes is a key somebody wrote, and
 * everything else is still there.
 *
 * Built-ins are the starting set rather than a list the file has to repeat.
 * A file that mentions none has all of them; a file that mentions one changes
 * that one; `enabled = false` is how one is taken away.
 */
/**
 * The actions, back out as `[agent_actions.<trigger>.<id>]`.
 *
 * Every action is written in full, including the ones DevHub ships unchanged.
 * Writing an unchanged action out as an absence instead would put back the "a
 * file that predates an action deletes it" bug in a new place: the next DevHub
 * would read that absence as a considered answer rather than as silence.
 */
function agentActionsToTable(
  actions: readonly ConfiguredAgentAction[],
): Record<string, TomlValue> {
  const table: Record<string, TomlValue> = {};
  for (const action of actions) {
    const group = (table[action.trigger] ??= {}) as Record<string, TomlValue>;
    // Counted before the entry is added, because the entry being written is
    // not one of the ones already there: reading the length inside the literal
    // below numbered the first action in every group -1.
    const position = Object.keys(group).length;
    group[action.id] = {
      display_name: action.display_name,
      template: action.template,
      confirm_before_send: action.confirm_before_send,
      ...(isSmartButtonTrigger(action.trigger)
        ? { button: action.button }
        : {}),
      enabled: action.enabled,
      // The position within its trigger, which is the only thing `order` ever
      // means. Writing the index in this flat list instead would make a file
      // that parsed back to a different arrangement than it was written from.
      order: position,
    };
  }
  return table;
}

function agentActionsFromValue(
  value: unknown,
  defaults: readonly ConfiguredAgentAction[],
): ConfiguredAgentAction[] {
  if (value === undefined) return [...defaults];
  const table = requireTable(value, "agent_actions");
  checkKeys(table, [...ACTION_TRIGGERS], "agent_actions");
  const written: ConfiguredAgentAction[] = [];
  for (const trigger of ACTION_TRIGGERS) {
    const raw = table[trigger];
    if (raw === undefined) continue;
    const group = requireTable(raw, `agent_actions.${trigger}`);
    for (const id of Object.keys(group)) {
      written.push(agentActionFromTable(group[id], trigger, id));
    }
  }
  return overlay(defaults, written);
}

/**
 * The shipped set, with the file's word over it, in a stable order.
 *
 * An id the file names that DevHub also ships is one action, changed. An id it
 * does not is one added, and it goes after everything with its trigger that was
 * there already — a new button appears at the end of the row rather than in the
 * middle of it. `order` moves either of them.
 */
function overlay(
  defaults: readonly ConfiguredAgentAction[],
  written: readonly ConfiguredAgentAction[],
): ConfiguredAgentAction[] {
  const merged = [...defaults];
  const taken = new Set<number>();
  for (const mine of written) {
    const at = merged.findIndex(
      (shipped, index) =>
        !taken.has(index) &&
        shipped.id === mine.id &&
        shipped.trigger === mine.trigger,
    );
    if (at === -1) {
      // Appended, not merged onto whatever happens to share its name. Two
      // entries with one id is a file that has to be refused, and an overlay
      // that quietly folded the second into the first would swallow the very
      // thing validation exists to catch.
      merged.push(mine);
      continue;
    }
    taken.add(at);
    merged[at] = mine;
  }
  // Grouped by trigger, and ordered within each group. Two separate facts, so
  // two separate steps: a single sort over the whole list would be comparing
  // positions that only mean anything within one group, which is not an
  // ordering at all and does not survive `Array.sort`.
  return ACTION_TRIGGERS.flatMap((trigger) =>
    merged
      .filter((action) => action.trigger === trigger)
      .map((action, index) => ({ action, index }))
      .sort((left, right) =>
        left.action.order === right.action.order
          ? left.index - right.index
          : left.action.order - right.action.order,
      )
      // Normalised, so `order` is always the position it means: the number a
      // file wrote is a request about where to sit, and what is kept is where
      // it ended up. Without this the same configuration would compare
      // unequal to itself across a save.
      .map((entry, position) => ({ ...entry.action, order: position })),
  );
}

function agentActionFromTable(
  value: unknown,
  trigger: AgentActionTrigger,
  id: string,
): ConfiguredAgentAction {
  const prefix = `agent_actions.${trigger}.${id}`;
  const table = requireTable(value, prefix);
  // `button` only where there is a button: an Issue action that says one is
  // a file that means something DevHub does not do, and is refused as such.
  const smart = isSmartButtonTrigger(trigger);
  checkKeys(
    table,
    [
      "display_name",
      "template",
      "confirm_before_send",
      ...(smart ? ["button"] : []),
      "enabled",
      "order",
    ],
    prefix,
  );
  const shipped = BUILT_IN_ACTIONS.find((one) => one.id === id);
  return {
    trigger,
    id,
    // A built-in that is only being switched off, or reordered, does not have
    // to restate its own wording. Anything DevHub did not ship has no wording
    // to fall back on, so an empty name is a name and validation refuses it.
    display_name: optionalString(
      table,
      "display_name",
      prefix,
      shipped?.displayName ?? "",
    ),
    template: optionalString(
      table,
      "template",
      prefix,
      shipped?.template ?? "",
    ),
    // Absent means whatever DevHub ships for that action, and for anything
    // DevHub does not ship it means "show me the wording": a template somebody
    // wrote has never been seen going out, and nobody is surprised by a sheet
    // they did not ask to be rid of.
    confirm_before_send: optionalBoolean(
      table,
      "confirm_before_send",
      prefix,
      shipped?.confirmBeforeSend ?? true,
    ),
    button: smart && optionalBoolean(table, "button", prefix, true),
    enabled: optionalBoolean(table, "enabled", prefix, true),
    // An action DevHub ships keeps its shipped position; one somebody wrote
    // goes after everything shipped under that trigger, which is where a new
    // button belongs — at the end of the row, not in the middle of it.
    order: optionalNumber(
      table,
      "order",
      prefix,
      shipped === undefined
        ? BUILT_IN_ACTIONS.length
        : BUILT_IN_ACTIONS.filter(
            (one) => one.trigger === trigger && one !== shipped,
          ).length,
    ),
  };
}

function agentProfileFromTable(
  value: unknown,
  index: number,
): ConfiguredAgentProfile {
  const prefix = `agent_profiles[${String(index)}]`;
  const table = requireTable(value, prefix);
  checkKeys(
    table,
    [
      "id",
      "display_name",
      "kind",
      "command",
      "args",
      "env",
      "secret_env",
      "hidden",
      "description",
      "advisor",
      "bare",
    ],
    prefix,
  );
  const named = table["kind"];
  if (
    typeof named !== "string" ||
    !(AGENT_PROFILE_KINDS as readonly string[]).includes(named)
  ) {
    fail("invalid_profile_kind", `${prefix}.kind`);
  }
  const kind = named as AgentProfileKind;
  const rawEnv = table["env"];
  const env: Record<string, string> = {};
  if (rawEnv !== undefined) {
    const envTable = requireTable(rawEnv, `${prefix}.env`);
    for (const [key, entry] of Object.entries(envTable)) {
      if (typeof entry !== "string") {
        fail("invalid_type", `${prefix}.env.${key}`);
      }
      env[key] = entry;
    }
  }
  const secretEnv = stringTable(table["secret_env"], `${prefix}.secret_env`);
  return {
    id: optionalString(table, "id", prefix, ""),
    display_name: optionalString(table, "display_name", prefix, ""),
    kind,
    // A known kind's command defaults to the program that kind runs — see
    // `defaultCommandForKind`, which is not always the kind's own name.
    // `custom` and `acp` have no such program: the whole of what they say
    // is "run this", so they have to say it.
    command:
      kind === "custom" || kind === "acp"
        ? requiredString(table, "command", prefix)
        : optionalString(table, "command", prefix, defaultCommandForKind(kind)),
    args: optionalStringArray(table, "args", prefix, []),
    env,
    ...(Object.keys(secretEnv).length === 0 ? {} : { secret_env: secretEnv }),
    ...(optionalBoolean(table, "hidden", prefix, false)
      ? { hidden: true }
      : {}),
    ...(table["description"] === undefined ||
    optionalString(table, "description", prefix, "").trim() === ""
      ? {}
      : {
          description: optionalString(table, "description", prefix, "").trim(),
        }),
    ...(table["advisor"] === undefined
      ? {}
      : { advisor: optionalString(table, "advisor", prefix, "").trim() }),
    ...(optionalBoolean(table, "bare", prefix, false) ? { bare: true } : {}),
  };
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

/**
 * The file's text with `change` made to what it literally says, its
 * comments and order kept (`updateTomlDocument`): for a rewrite of keys the
 * settings no longer accept, which `interpretConfig` would refuse
 * (`secrets migrate`). `change` says whether it changed anything; undefined
 * when it did not. Throws the `parse` ConfigError when the text is not TOML.
 */
export function rewriteConfigText(
  input: string,
  change: (document: Record<string, unknown>) => boolean,
): string | undefined {
  const document = structuredClone(parseConfigText(input));
  return change(document)
    ? updateTomlDocument(input, document as Record<string, TomlValue>)
    : undefined;
}

/** One step of a path into a document: a table's key, or an array's index. */
type Segment = string | number;

/**
 * What a document says, read entry by entry: the settings from every entry
 * DevHub can use, and each entry it cannot, with its key and why.
 */
export interface ConfigReading {
  readonly config: Config;
  readonly problems: readonly ConfigDiagnostic[];
}

/**
 * The entries a whole-file diagnostic is about: none. These are not one
 * entry's fault, so no entry left out makes the file readable (a schema
 * version this build does not know is refused rather than half-understood).
 */
const WHOLE_FILE_CODES: ReadonlySet<ValidationCode> = new Set([
  "io",
  "state_unavailable",
  "invalid_utf8",
  "parse",
  "unsupported_version",
]);

/**
 * `path` (a diagnostic's: keys joined by `.`, indices as `[n]`, maybe a
 * remark after it) as the steps into `document` it names, as far as the
 * document has them, and how much of `path` those steps spell. A key may
 * hold a dot (an extension's `owner/repo.x`), so each step is the longest
 * key of the table that the rest of the path starts with. A key the
 * document does not have (a required one that is missing) ends the walk at
 * the table that should have held it.
 */
function documentSegments(
  document: unknown,
  path: string,
): { readonly segments: Segment[]; readonly spelt: number } {
  const segments: Segment[] = [];
  let node = document;
  let spelt = 0;
  for (;;) {
    const rest = path.slice(spelt);
    if (Array.isArray(node)) {
      const index = /^\[(\d+)\]/u.exec(rest);
      const at = index === null ? undefined : Number(index[1]);
      if (index === null || at === undefined || at >= node.length) break;
      segments.push(at);
      node = node[at];
      spelt += index[0].length;
      continue;
    }
    if (!isPlainObject(node)) break;
    const dot = spelt > 0 && rest.startsWith(".") ? 1 : 0;
    const after = rest.slice(dot);
    const key = Object.keys(node)
      .filter(
        (one) =>
          after === one ||
          after.startsWith(`${one}.`) ||
          after.startsWith(`${one}[`) ||
          after.startsWith(`${one} `),
      )
      .sort((a, b) => b.length - a.length)[0];
    if (key === undefined) break;
    segments.push(key);
    node = node[key];
    spelt += dot + key.length;
  }
  return { segments, spelt };
}

/**
 * The entry a problem at `segments` costs: an element of an array of tables
 * (a profile, a workspace source, a key binding) whole, since such an entry
 * half-read is not the one the person wrote; a list of values whole, for the
 * same reason; a key of a table itself.
 */
function entryOf(document: unknown, segments: readonly Segment[]): Segment[] {
  let node = document;
  for (let at = 0; at < segments.length; at += 1) {
    const step = segments[at] as Segment;
    if (typeof step === "number")
      return isPlainObject((node as unknown[])[step])
        ? segments.slice(0, at + 1)
        : segments.slice(0, at);
    node = (node as Record<string, unknown>)[step];
  }
  return [...segments];
}

/**
 * Read `document` entry by entry: the settings from every entry that
 * `interpretConfig` takes, each one it does not left out and said, with its
 * key (in the file's own numbering) and why. The rest still applies: a
 * misspelt key, a value of the wrong kind or a profile that does not make
 * sense costs that entry, never the file. Only a problem that is no entry's
 * (`WHOLE_FILE_CODES`, or one at the document's root) throws, as before.
 *
 * One mechanism for every key: the strict reading is asked again without
 * the entry it refused, until it takes what is left. Each round takes an
 * entry out, so it ends.
 */
export function readConfig(document: Record<string, unknown>): ConfigReading {
  const rest = structuredClone(document);
  // Each array's elements' places in the file, once one is taken out.
  const places = new WeakMap<unknown[], number[]>();
  const problems: ConfigDiagnostic[] = [];
  /** `segments` of `rest` as the file spells and numbers them. */
  const inFile = (segments: readonly Segment[]): string => {
    let node: unknown = rest;
    let text = "";
    for (const step of segments) {
      if (typeof step === "number") {
        const array = node as unknown[];
        text += `[${String(places.get(array)?.[step] ?? step)}]`;
        node = array[step];
      } else {
        text += text === "" ? step : `.${step}`;
        node = (node as Record<string, unknown>)[step];
      }
    }
    return text;
  };
  const leaveOut = (segments: readonly Segment[]): void => {
    let parent: unknown = rest;
    for (const step of segments.slice(0, -1))
      parent = (parent as Record<Segment, unknown>)[step];
    const last = segments[segments.length - 1] as Segment;
    if (Array.isArray(parent) && typeof last === "number") {
      const order = places.get(parent) ?? parent.map((_, index) => index);
      order.splice(last, 1);
      places.set(parent, order);
      parent.splice(last, 1);
    } else delete (parent as Record<string, unknown>)[last as string];
  };
  for (;;) {
    let error: ConfigError;
    try {
      return { config: interpretConfig(rest), problems };
    } catch (caught) {
      if (!(caught instanceof ConfigError)) throw caught;
      error = caught;
    }
    const { diagnostic } = error;
    if (diagnostic.code === "retired_key") {
      // Every retired key at once, said once, as the strict reading says
      // them. Only the key: it does nothing now, so what holds it (a
      // profile) is as the person meant without it. A key is never an
      // array's element, so taking one out moves no other.
      const found = refusedKeysIn(rest);
      if (found.length === 0) throw error;
      problems.push(diagnostic);
      for (const one of found) {
        const segments: Segment[] = [];
        let node: unknown = rest;
        for (const step of one.segments) {
          const next: Segment = Array.isArray(node) ? Number(step) : step;
          segments.push(next);
          node = (node as Record<Segment, unknown>)[next];
        }
        leaveOut(segments);
      }
      continue;
    }
    if (WHOLE_FILE_CODES.has(diagnostic.code) || diagnostic.path === undefined)
      throw error;
    const named = documentSegments(rest, diagnostic.path);
    const entry = entryOf(rest, named.segments);
    if (entry.length === 0) throw error;
    // In the file's numbering: an element taken out before does not move
    // what is said of a later one.
    const path = inFile(named.segments) + diagnostic.path.slice(named.spelt);
    const left = inFile(entry);
    // A key left out that its table cannot do without (a profile's `kind`,
    // an extension's `version`) comes back as missing: one problem still,
    // the first, which now costs the table.
    const earlier = problems.findIndex(
      (one) => one.path === path && one.code !== "retired_key",
    );
    const said = earlier < 0 ? undefined : problems[earlier];
    if (said !== undefined) problems[earlier] = { ...said, entry: left };
    else
      problems.push({
        ...diagnostic,
        path,
        ...(left === path ? {} : { entry: left }),
      });
    leaveOut(entry);
  }
}

/** Decode one config document. Anything the shape does not allow throws. */
export function parseConfig(input: string): Config {
  return interpretConfig(parseConfigText(input));
}

/** The same, from a table that has already been read (and possibly merged). */
export function interpretConfig(document: unknown): Config {
  const table = requireTable(document, "");
  // Every key refused by name at once, before any other key is looked at.
  const refused = refusedKeysIn(table);
  if (refused.length > 0) throw refusal(refused);
  checkKeys(table, TOP_LEVEL_KEYS, "");

  const defaults = defaultConfig();
  // What the file says it is, which is not what it comes back as: it is read
  // as the current shape and written forward as the current version. A
  // version this build does not know is refused rather than half-understood.
  const fileVersion = optionalNumber(table, "version", "", 0);
  if (
    fileVersion < OLDEST_READABLE_VERSION ||
    fileVersion > CONFIG_SCHEMA_VERSION
  ) {
    fail("unsupported_version", "version");
  }

  const generalTable = requireTable(table["general"] ?? {}, "general");
  const scratchTable = requireTable(table["scratch"] ?? {}, "scratch");
  checkKeys(scratchTable, ["daily"], "scratch");
  const projectsTable = requireTable(table["projects"] ?? {}, "projects");
  checkKeys(projectsTable, ["directory"], "projects");
  const orchestratorTable = requireTable(
    table["orchestrator"] ?? {},
    "orchestrator",
  );
  checkKeys(orchestratorTable, ORCHESTRATOR_KEYS, "orchestrator");
  const orchestratorText = (key: string): string | undefined => {
    const value = orchestratorTable[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string") fail("invalid_type", `orchestrator.${key}`);
    return value;
  };
  const orchestratorGitHub = requireTable(
    orchestratorTable["github"] ?? {},
    "orchestrator.github",
  );
  checkKeys(
    orchestratorGitHub,
    ORCHESTRATOR_GITHUB_KEYS,
    "orchestrator.github",
  );
  const purposesTable = requireTable(
    orchestratorTable["purposes"] ?? {},
    "orchestrator.purposes",
  );
  checkKeys(purposesTable, PURPOSES, "orchestrator.purposes");
  const orchestratorPurposes: Partial<Record<Purpose, readonly string[]>> = {};
  for (const purpose of PURPOSES) {
    const value = purposesTable[purpose];
    if (value === undefined) continue;
    // One profile id, or an ordered list of them (the first usable wins).
    const list = typeof value === "string" ? [value] : value;
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      list.some((one) => typeof one !== "string" || one.trim() === "")
    )
      fail("invalid_orchestrator_purpose", `orchestrator.purposes.${purpose}`);
    orchestratorPurposes[purpose] = (list as string[]).map((one) => one.trim());
  }
  const orchestratorAutoOff = requireTable(
    orchestratorTable["auto_off"] ?? {},
    "orchestrator.auto_off",
  );
  checkKeys(
    orchestratorAutoOff,
    ORCHESTRATOR_AUTO_OFF_KEYS,
    "orchestrator.auto_off",
  );
  const orchestratorTimersValue = orchestratorTable["timers"] ?? [];
  if (!Array.isArray(orchestratorTimersValue))
    fail("invalid_type", "orchestrator.timers");
  const orchestratorTimers: OrchestratorTimerConfig[] = (
    orchestratorTimersValue as unknown[]
  ).map((entry, index) => {
    const path = `orchestrator.timers[${String(index)}]`;
    const timer = requireTable(entry, path);
    checkKeys(timer, ORCHESTRATOR_TIMER_KEYS, path);
    return {
      name: requiredString(timer, "name", path),
      interval: requiredString(timer, "interval", path),
    };
  });
  const projectDirectory = projectsTable["directory"];
  if (projectDirectory !== undefined && typeof projectDirectory !== "string") {
    fail("invalid_type", "projects.directory");
  }
  checkKeys(
    generalTable,
    [
      "import_login_environment",
      "notify_on_idle",
      "notify_sound",
      "notice_seconds",
      "terminal_idle_seconds",
    ],
    "general",
  );
  const agentsTable = requireTable(table["agents"] ?? {}, "agents");
  checkKeys(
    agentsTable,
    [
      "resume_after_limit",
      "resume_after_limit_message",
      "auto_compact_before_cache_expiry",
      "auto_compact_lead_seconds",
      "auto_compact_min_tokens",
      "sleep_idle_after_seconds",
      "group_budget",
      ...CLI_NAMES,
    ],
    "agents",
  );
  const cliStart = (cli: CliName): CliStart => {
    const path = `agents.${cli}`;
    const cliTable = requireTable(agentsTable[cli] ?? {}, path);
    checkKeys(cliTable, ["model", "effort", "mode"], path);
    return {
      model: optionalString(
        cliTable,
        "model",
        path,
        defaults.agents[cli].model,
      ),
      effort: optionalString(
        cliTable,
        "effort",
        path,
        defaults.agents[cli].effort,
      ),
      mode: optionalString(cliTable, "mode", path, defaults.agents[cli].mode),
    };
  };

  const runtimesTable = requireTable(table["runtimes"] ?? {}, "runtimes");
  checkKeys(
    runtimesTable,
    ["shell", "git", "op", "tmux_socket_name", "tmux_args"],
    "runtimes",
  );

  const appearanceTable = requireTable(table["appearance"] ?? {}, "appearance");
  checkKeys(
    appearanceTable,
    [
      "mode",
      "theme",
      "title_bar",
      "terminal_font_family",
      "terminal_font_size",
      "terminal_line_height",
      "terminal_font_thicken",
      "terminal_scroll_sensitivity",
      "sidebar_density",
      "terminal_margin",
    ],
    "appearance",
  );

  const terminalTable = requireTable(table["terminal"] ?? {}, "terminal");
  checkKeys(
    terminalTable,
    ["mac_option_is_meta", "remote_clipboard_read", "agent_access"],
    "terminal",
  );
  const agentAccess = optionalString(
    terminalTable,
    "agent_access",
    "terminal",
    "text",
  );
  if (!(TERMINAL_ACCESSES as readonly string[]).includes(agentAccess)) {
    fail("invalid_type", "terminal.agent_access");
  }
  const macOptionIsMeta =
    terminalTable["mac_option_is_meta"] ?? DEFAULT_MAC_OPTION_IS_META;
  if (!isMacOptionIsMeta(macOptionIsMeta)) {
    // A string other than "left" is not the wrong *kind* of value — "right"
    // and "both" are the guesses a person makes — so it gets the rule that
    // names the three it can be, not "wrong type".
    fail(
      typeof macOptionIsMeta === "string"
        ? "invalid_mac_option_is_meta"
        : "invalid_type",
      "terminal.mac_option_is_meta",
    );
  }

  const editorTable = requireTable(table["editor"] ?? {}, "editor");
  checkEditorSettingKeys(editorTable, FILE_SETTINGS, "editor", [
    "language_servers",
  ]);
  const editorSettings = editorSettingValues(
    editorTable,
    FILE_SETTINGS,
    "editor",
  );
  const editorLanguages = editorLanguagesFromValue(table[LANGUAGE_SECTION]);

  const claudeTable = requireTable(table["claude"] ?? {}, "claude");
  checkKeys(claudeTable, CLAUDE_CONFIG_KEYS, "claude");
  const claudeList = (key: string): readonly string[] => {
    const value = claudeTable[key] ?? [];
    if (
      !Array.isArray(value) ||
      !value.every((one): one is string => typeof one === "string")
    )
      fail("invalid_type", `claude.${key}`);
    return value as string[];
  };
  const claudeLimit = claudeTable["api_monthly_limit_usd"] ?? 0;
  if (typeof claudeLimit !== "number")
    fail("invalid_type", "claude.api_monthly_limit_usd");
  const claude: ClaudeConfig = {
    api_switch: optionalBoolean(claudeTable, "api_switch", "claude", false),
    api_switch_five_hour:
      claudeTable["api_switch_five_hour"] === undefined
        ? "ask"
        : claudeTable["api_switch_five_hour"] === "ask" ||
            claudeTable["api_switch_five_hour"] === "auto" ||
            claudeTable["api_switch_five_hour"] === "never"
          ? claudeTable["api_switch_five_hour"]
          : fail("invalid_type", "claude.api_switch_five_hour"),
    api_switch_weekly_percent:
      claudeTable["api_switch_weekly_percent"] === undefined
        ? 100
        : typeof claudeTable["api_switch_weekly_percent"] === "number"
          ? (claudeTable["api_switch_weekly_percent"] as number)
          : fail("invalid_type", "claude.api_switch_weekly_percent"),
    api_before_extra_usage: optionalBoolean(
      claudeTable,
      "api_before_extra_usage",
      "claude",
      true,
    ),
    api_monthly_limit_usd: claudeLimit as number,
    accounts: claudeList("accounts"),
    api_keys: claudeList("api_keys"),
  };

  const secretsTable = requireTable(table["secrets"] ?? {}, "secrets");
  checkKeys(secretsTable, SECRETS_CONFIG_KEYS, "secrets");
  const secretsAccess = optionalStringArray(
    secretsTable,
    "agent_access",
    "secrets",
    [],
  );
  if (!secretsAccess.every(isProgramGrant)) {
    fail("invalid_type", "secrets.agent_access");
  }
  const secrets: SecretsConfig = {
    for_agents: optionalStringArray(secretsTable, "for_agents", "secrets", []),
    remember_until_quit: optionalStringArray(
      secretsTable,
      "remember_until_quit",
      "secrets",
      [],
    ),
    agent_access: grantsOf(secretsAccess as ProgramGrant[]),
  };

  const credentialsTable = requireTable(
    table["credentials"] ?? {},
    "credentials",
  );
  checkKeys(credentialsTable, CREDENTIALS_CONFIG_KEYS, "credentials");
  const credentials: CredentialsConfig = {
    sources: optionalStringArray(
      credentialsTable,
      "sources",
      "credentials",
      DEFAULT_CREDENTIALS_CONFIG.sources,
    ),
  };

  const ssh = sshFromTable(table["ssh"]);

  const browserTable = requireTable(table["browser"] ?? {}, "browser");
  checkKeys(browserTable, ["agent_access"], "browser");
  const browserAccess = optionalStringArray(
    browserTable,
    "agent_access",
    "browser",
    [],
  );
  if (!browserAccess.every(isBrowserGrant)) {
    fail("invalid_type", "browser.agent_access");
  }
  const voiceTable = requireTable(table["voice"] ?? {}, "voice");
  checkKeys(voiceTable, ["enabled", "model"], "voice");
  const voiceModel = optionalString(
    voiceTable,
    "model",
    "voice",
    DEFAULT_VOICE_MODEL,
  );
  if (!isVoiceModelId(voiceModel)) fail("invalid_voice_model", "voice.model");

  const webTable = requireTable(table["web"] ?? {}, "web");
  checkKeys(webTable, ["enabled", "host", "port", "url"], "web");
  const webUrl = optionalString(webTable, "url", "web", "");
  const web: WebConfig = {
    enabled: optionalBoolean(webTable, "enabled", "web", false),
    host: optionalString(webTable, "host", "web", "127.0.0.1"),
    port: optionalNumber(webTable, "port", "web", 8787),
    ...(webUrl === "" ? {} : { url: webUrl }),
  };
  validateWeb(web);

  const keybindings = keybindingsFromValue(table["keybindings"]);

  const rawSources = table["workspace_sources"];
  if (rawSources !== undefined && !Array.isArray(rawSources)) {
    fail("invalid_type", "workspace_sources");
  }
  const rawProfiles = table["agent_profiles"];
  if (rawProfiles !== undefined && !Array.isArray(rawProfiles)) {
    fail("invalid_type", "agent_profiles");
  }

  const config: Config = {
    version: CONFIG_SCHEMA_VERSION,
    general: {
      import_login_environment: optionalBoolean(
        generalTable,
        "import_login_environment",
        "general",
        true,
      ),
      notify_on_idle: optionalBoolean(
        generalTable,
        "notify_on_idle",
        "general",
        true,
      ),
      notify_sound: optionalBoolean(
        generalTable,
        "notify_sound",
        "general",
        true,
      ),
      notice_seconds: generalDuration(
        generalTable,
        "notice_seconds",
        DEFAULT_NOTICE_SECONDS,
      ),
      terminal_idle_seconds: generalDuration(
        generalTable,
        "terminal_idle_seconds",
        DEFAULT_TERMINAL_IDLE_SECONDS,
      ),
    },
    runtimes: {
      shell: optionalString(runtimesTable, "shell", "runtimes", DEFAULT_SHELL),
      git: optionalString(runtimesTable, "git", "runtimes", DEFAULT_GIT),
      op: optionalString(runtimesTable, "op", "runtimes", DEFAULT_OP),
      tmux_socket_name: optionalString(
        runtimesTable,
        "tmux_socket_name",
        "runtimes",
        DEFAULT_TMUX_SOCKET,
      ),
      tmux_args: optionalStringArray(
        runtimesTable,
        "tmux_args",
        "runtimes",
        [],
      ),
    },
    appearance: {
      terminalFontFamily: optionalString(
        appearanceTable,
        "terminal_font_family",
        "appearance",
        DEFAULT_FONT_FAMILY,
      ),
      terminalFontSize: optionalNumber(
        appearanceTable,
        "terminal_font_size",
        "appearance",
        13,
      ),
      terminalLineHeight: optionalNumber(
        appearanceTable,
        "terminal_line_height",
        "appearance",
        1,
      ),
      terminalFontThicken: optionalBoolean(
        appearanceTable,
        "terminal_font_thicken",
        "appearance",
        false,
      ),
      terminalScrollSensitivity: optionalNumber(
        appearanceTable,
        "terminal_scroll_sensitivity",
        "appearance",
        3,
      ),
      mode: optionalString(appearanceTable, "mode", "appearance", "auto"),
      theme: optionalString(
        appearanceTable,
        "theme",
        "appearance",
        DEFAULT_THEME_SELECTION,
      ).trim(),
      titleBar: optionalString(
        appearanceTable,
        "title_bar",
        "appearance",
        DEFAULT_TITLE_BAR,
      ),
      sidebarDensity: optionalString(
        appearanceTable,
        "sidebar_density",
        "appearance",
        "compact",
      ),
      terminalMargin: optionalNumber(
        appearanceTable,
        "terminal_margin",
        "appearance",
        DEFAULT_TERMINAL_MARGIN,
      ),
    },
    themes: customThemesFromValue(table["themes"]),
    terminal: {
      macOptionIsMeta,
      remoteClipboardRead: optionalBoolean(
        terminalTable,
        "remote_clipboard_read",
        "terminal",
        true,
      ),
      agentAccess: agentAccess as TerminalAccess,
    },
    web,
    editor: {
      settings: editorSettings,
      languages: editorLanguages,
      languageServers: languageServersFromValue(
        editorTable["language_servers"],
      ),
    },
    extensions: extensionsFromValue(table["extensions"]),
    voice: {
      enabled: optionalBoolean(voiceTable, "enabled", "voice", false),
      model: voiceModel as VoiceModelId,
    },
    browser: { agentAccess: grantsOf(browserAccess as BrowserGrant[]) },
    keybindings,
    scratch: {
      daily: optionalString(
        scratchTable,
        "daily",
        "scratch",
        defaults.scratch.daily,
      ),
    },
    projects: { directory: projectDirectory },
    orchestrator: {
      root: orchestratorText("root") ?? DEFAULT_ORCHESTRATOR.root,
      model: orchestratorText("model"),
      effort: orchestratorText("effort"),
      env: stringTable(orchestratorTable["env"], "orchestrator.env"),
      secret_env: stringTable(
        orchestratorTable["secret_env"],
        "orchestrator.secret_env",
      ),
      event_prompt:
        orchestratorText("event_prompt") ?? DEFAULT_ORCHESTRATOR.event_prompt,
      init_prompt: orchestratorText("init_prompt"),
      worker_guide: (() => {
        const guide = orchestratorText("worker_guide");
        return guide === undefined || guide.trim() === "" ? undefined : guide;
      })(),
      texts: (() => {
        const table = requireTable(
          orchestratorTable["texts"] ?? {},
          "orchestrator.texts",
        );
        const texts: Record<string, string> = {};
        for (const [key, value] of Object.entries(table)) {
          if (typeof value !== "string")
            fail("invalid_type", `orchestrator.texts.${key}`);
          texts[key] = value;
        }
        return texts;
      })(),
      events: optionalStringArray(
        orchestratorTable,
        "events",
        "orchestrator",
        DEFAULT_ORCHESTRATOR_EVENTS,
      ).map((pattern) => {
        // A pattern naming a retired type is refused, as a retired key is.
        if (retiredEventPattern(pattern))
          throw new ConfigError({
            code: "invalid_orchestrator",
            path: "orchestrator.events",
            hint: `${JSON.stringify(pattern)} は DevHub にもうないイベントの種類です: ${RETIRED_EVENT_TYPES[pattern.replace(/^!/u, "")] ?? "その種類はなくなりました"}。このパターンを消してください。`,
          });
        return pattern;
      }),
      permissions: optionalStringArray(
        orchestratorTable,
        "permissions",
        "orchestrator",
        DEFAULT_ORCHESTRATOR.permissions,
      ),
      saving_threshold: optionalNumber(
        orchestratorTable,
        "saving_threshold",
        "orchestrator",
        DEFAULT_ORCHESTRATOR.saving_threshold,
      ),
      max_running: optionalNumber(
        orchestratorTable,
        "max_running",
        "orchestrator",
        DEFAULT_ORCHESTRATOR.max_running,
      ),
      fork_deliveries: optionalBoolean(
        orchestratorTable,
        "fork_deliveries",
        "orchestrator",
        DEFAULT_ORCHESTRATOR.fork_deliveries,
      ),
      purposes: orchestratorPurposes,
      usage_limit_percent: (() => {
        const value = orchestratorTable["usage_limit_percent"];
        if (value === undefined)
          return DEFAULT_ORCHESTRATOR.usage_limit_percent;
        if (typeof value !== "number")
          fail("invalid_type", "orchestrator.usage_limit_percent");
        return value;
      })(),
      github: {
        projects: optionalStringArray(
          orchestratorGitHub,
          "projects",
          "orchestrator.github",
          [],
        ),
        interval: optionalString(
          orchestratorGitHub,
          "interval",
          "orchestrator.github",
          DEFAULT_ORCHESTRATOR.github.interval,
        ),
        ...(orchestratorGitHub["workflows"] === undefined
          ? {}
          : {
              workflows: parseProjectWorkflows(
                orchestratorGitHub["workflows"],
                (path, hint) => {
                  const at =
                    path === ""
                      ? "orchestrator.github.workflows"
                      : `orchestrator.github.workflows.${path}`;
                  if (hint !== undefined)
                    throw new ConfigError({
                      code: "invalid_type",
                      path: at,
                      hint,
                    });
                  if (path.endsWith(".primary_entry_point"))
                    throw new ConfigError({
                      code: "invalid_type",
                      path: at,
                      hint: PRIMARY_ENTRY_POINT_RULE,
                    });
                  if (path.endsWith(".drop"))
                    throw new ConfigError({
                      code: "invalid_type",
                      path: at,
                      hint: DROP_RULE,
                    });
                  if (path.endsWith(".approval"))
                    throw new ConfigError({
                      code: "invalid_type",
                      path: at,
                      hint: 'approval = "<step>" は、タスクがこの状態に入る前にマスターが許す工程 (それを名指すエスカレーション: --step) の名前です。空でない文字列で、primary_entry_point の状態や drop の状態には付けられません。',
                    });
                  if (path.endsWith(".exit_approval"))
                    throw new ConfigError({
                      code: "invalid_type",
                      path: at,
                      hint: 'exit_approval = "<step>" は、タスクがこの状態を出る前にマスターが許す工程 (それを名指すエスカレーション: --step) の名前です。許しなく出たことはメンバーとリーダーに伝え、書き戻しません。空でない文字列で、done = "auto" の状態や drop の状態には付けられません。',
                    });
                  return fail("invalid_type", at);
                },
              ),
            }),
        ...(() => {
          const named = orchestratorGitHub["default_workflow"];
          if (named === undefined) return {};
          const workflows = orchestratorGitHub["workflows"];
          if (
            typeof named !== "string" ||
            typeof workflows !== "object" ||
            workflows === null ||
            !Object.hasOwn(workflows, named)
          )
            throw new ConfigError({
              code: "invalid_type",
              path: "orchestrator.github.default_workflow",
              hint: 'default_workflow は [[orchestrator.github.workflows."OWNER/N"]] のどれか (その OWNER/N) を指します: ワークフローのある Project にない Issue のタスクが使うワークフローです。',
            });
          return { default_workflow: named };
        })(),
      },
      auto_off: {
        enabled: optionalBoolean(
          orchestratorAutoOff,
          "enabled",
          "orchestrator.auto_off",
          DEFAULT_ORCHESTRATOR.auto_off.enabled,
        ),
        from: optionalString(
          orchestratorAutoOff,
          "from",
          "orchestrator.auto_off",
          DEFAULT_ORCHESTRATOR.auto_off.from,
        ),
        until: optionalString(
          orchestratorAutoOff,
          "until",
          "orchestrator.auto_off",
          DEFAULT_ORCHESTRATOR.auto_off.until,
        ),
      },
      timers: orchestratorTimers,
    },
    agents: {
      resume_after_limit: optionalBoolean(
        agentsTable,
        "resume_after_limit",
        "agents",
        defaults.agents.resume_after_limit,
      ),
      resume_after_limit_message: optionalString(
        agentsTable,
        "resume_after_limit_message",
        "agents",
        defaults.agents.resume_after_limit_message,
      ),
      auto_compact_before_cache_expiry: optionalBoolean(
        agentsTable,
        "auto_compact_before_cache_expiry",
        "agents",
        defaults.agents.auto_compact_before_cache_expiry,
      ),
      auto_compact_lead_seconds: positiveNumber(
        agentsTable,
        "auto_compact_lead_seconds",
        defaults.agents.auto_compact_lead_seconds,
        false,
      ),
      auto_compact_min_tokens: positiveNumber(
        agentsTable,
        "auto_compact_min_tokens",
        defaults.agents.auto_compact_min_tokens,
        true,
      ),
      sleep_idle_after_seconds: positiveNumber(
        agentsTable,
        "sleep_idle_after_seconds",
        defaults.agents.sleep_idle_after_seconds,
        true,
      ),
      group_budget: (() => {
        const value = positiveNumber(
          agentsTable,
          "group_budget",
          defaults.agents.group_budget,
          true,
        );
        if (!Number.isInteger(value))
          fail("invalid_type", "agents.group_budget");
        return value;
      })(),
      claude: cliStart("claude"),
      codex: cliStart("codex"),
    },
    claude,
    secrets,
    credentials,
    ssh,
    workspaceSources:
      rawSources === undefined
        ? defaults.workspaceSources
        : rawSources.map(workspaceSourceFromTable),
    agentProfiles:
      rawProfiles === undefined
        ? defaults.agentProfiles
        : rawProfiles.map(agentProfileFromTable),
    // The file's word over the actions DevHub ships, rather than in place of
    // them. See `agentActionsFromValue` for why that is the difference between
    // a configuration that keeps working when DevHub adds an action and one
    // that silently loses it.
    agentActions: agentActionsFromValue(
      table["agent_actions"],
      defaults.agentActions,
    ),
  };

  validateConfig(config, "load");
  return config;
}

/**
 * One workspace source, as the file spells it.
 *
 * A function with a switch rather than a chain of conditionals in the middle of
 * `configDocument`: each kind's keys are written out in one place, and adding a
 * fourth kind is a case rather than another branch nested inside two others.
 */
function sourceToTable(source: WorkspaceSource): Record<string, TomlValue> {
  switch (source.type) {
    case "date":
      return {
        type: source.type,
        id: source.id,
        path: source.path,
        create_if_missing: source.create_if_missing,
      };
    case "command":
      return {
        type: source.type,
        id: source.id,
        command: [...source.command],
        timeout_ms: source.timeout_ms,
      };
    case "filesystem":
      return {
        type: source.type,
        id: source.id,
        path: source.path,
        min_depth: source.min_depth,
        ...(source.max_depth === undefined
          ? {}
          : { max_depth: source.max_depth }),
        kinds: [...source.kinds],
        include_hidden: source.include_hidden,
        exclude_names: [...source.exclude_names],
      };
  }
}

/** The on-disk shape of a config: what the file is expected to say. */
export function configDocument(config: Config): Record<string, TomlValue> {
  return {
    version: config.version,
    general: {
      import_login_environment: config.general.import_login_environment,
      notify_on_idle: config.general.notify_on_idle,
      notify_sound: config.general.notify_sound,
      notice_seconds: config.general.notice_seconds,
      terminal_idle_seconds: config.general.terminal_idle_seconds,
    },
    runtimes: {
      shell: config.runtimes.shell,
      git: config.runtimes.git,
      op: config.runtimes.op,
      tmux_socket_name: config.runtimes.tmux_socket_name,
      tmux_args: [...config.runtimes.tmux_args],
    },
    appearance: {
      mode: config.appearance.mode,
      theme: config.appearance.theme,
      title_bar: config.appearance.titleBar,
      terminal_font_family: config.appearance.terminalFontFamily,
      terminal_font_size: config.appearance.terminalFontSize,
      terminal_line_height: config.appearance.terminalLineHeight,
      terminal_font_thicken: config.appearance.terminalFontThicken,
      terminal_scroll_sensitivity: config.appearance.terminalScrollSensitivity,
      sidebar_density: config.appearance.sidebarDensity,
      terminal_margin: config.appearance.terminalMargin,
    },
    // Absent rather than an empty table when the file has none of its own.
    ...(config.themes.length === 0
      ? {}
      : {
          themes: Object.fromEntries(
            config.themes.map((theme) => [
              theme.name,
              customThemeToTable(theme),
            ]),
          ),
        }),
    terminal: {
      mac_option_is_meta: config.terminal.macOptionIsMeta,
      remote_clipboard_read: config.terminal.remoteClipboardRead,
      agent_access: config.terminal.agentAccess,
    },
    editor: {
      ...editorSettingsTable(config.editor.settings),
      ...(Object.keys(config.editor.languageServers).length === 0
        ? {}
        : {
            language_servers: Object.fromEntries(
              Object.entries(config.editor.languageServers).map(
                ([name, server]) => [
                  name,
                  {
                    ...(server.command.length === 0
                      ? {}
                      : { command: [...server.command] }),
                    ...(server.package === undefined
                      ? {}
                      : { package: server.package }),
                    ...(server.version === undefined
                      ? {}
                      : { version: server.version }),
                    languages: [...server.languages],
                    root_markers: [...server.rootMarkers],
                    ...(server.rootRequired ? { root_required: true } : {}),
                    ...(server.disable.length === 0
                      ? {}
                      : { disable: [...server.disable] }),
                    ...(server.initOptionsSection === undefined
                      ? {}
                      : { init_options_section: server.initOptionsSection }),
                    ...(server.personOnly.length === 0
                      ? {}
                      : { person_only: [...server.personOnly] }),
                  },
                ],
              ),
            ),
          }),
    },
    // `[language.<id>.editor]`: absent when no language has a value.
    ...(Object.keys(config.editor.languages).length === 0
      ? {}
      : {
          [LANGUAGE_SECTION]: Object.fromEntries(
            Object.entries(config.editor.languages).map(
              ([language, values]) => [
                language,
                { editor: editorSettingsTable(values) },
              ],
            ),
          ),
        }),
    ...(Object.keys(config.extensions).length === 0
      ? {}
      : {
          extensions: Object.fromEntries(
            Object.entries(config.extensions).map(([name, extension]) => [
              name,
              {
                version: extension.version,
                enabled: extension.enabled,
                secrets: { ...extension.secrets },
                hosts: Object.fromEntries(
                  Object.entries(extension.hosts).map(([host, grants]) => [
                    host,
                    [...grants],
                  ]),
                ),
              },
            ]),
          ),
        }),
    voice: {
      enabled: config.voice.enabled,
      model: config.voice.model,
    },
    browser: {
      agent_access: [...config.browser.agentAccess],
    },
    web: {
      enabled: config.web.enabled,
      host: config.web.host,
      port: config.web.port,
      ...(config.web.url === undefined ? {} : { url: config.web.url }),
    },
    ...(config.keybindings.length === 0
      ? {}
      : { keybindings: config.keybindings.map(keybindingToTable) }),
    workspace_sources: config.workspaceSources.map(sourceToTable),
    scratch: { daily: config.scratch.daily },
    // Absent rather than empty when unset: an absent key is the person's "derive
    // it from the sources", and an empty string is a refused value.
    ...(config.projects.directory === undefined
      ? {}
      : { projects: { directory: config.projects.directory } }),
    orchestrator: orchestratorDocument(config.orchestrator),
    agents: {
      resume_after_limit: config.agents.resume_after_limit,
      resume_after_limit_message: config.agents.resume_after_limit_message,
      auto_compact_before_cache_expiry:
        config.agents.auto_compact_before_cache_expiry,
      auto_compact_lead_seconds: config.agents.auto_compact_lead_seconds,
      auto_compact_min_tokens: config.agents.auto_compact_min_tokens,
      sleep_idle_after_seconds: config.agents.sleep_idle_after_seconds,
      group_budget: config.agents.group_budget,
      claude: { ...config.agents.claude },
      codex: { ...config.agents.codex },
    },
    // Absent while every key is its default; each unset key is left out.
    ...(claudeIsDefault(config.claude)
      ? {}
      : {
          claude: Object.fromEntries(
            Object.entries(config.claude)
              .filter(
                ([key, value]) =>
                  value !== undefined && !claudeKeyIsDefault(key, value),
              )
              .map(([key, value]) => [
                key,
                Array.isArray(value) ? [...(value as string[])] : value,
              ]),
          ),
        }),
    // Absent while every list is empty.
    ...(config.secrets.for_agents.length === 0 &&
    config.secrets.remember_until_quit.length === 0 &&
    config.secrets.agent_access.length === 0
      ? {}
      : {
          secrets: {
            ...(config.secrets.for_agents.length === 0
              ? {}
              : { for_agents: [...config.secrets.for_agents] }),
            ...(config.secrets.remember_until_quit.length === 0
              ? {}
              : {
                  remember_until_quit: [...config.secrets.remember_until_quit],
                }),
            ...(config.secrets.agent_access.length === 0
              ? {}
              : { agent_access: [...config.secrets.agent_access] }),
          },
        }),
    // Absent while it is the default.
    ...(config.credentials.sources.join("\n") ===
    DEFAULT_CREDENTIALS_CONFIG.sources.join("\n")
      ? {}
      : { credentials: { sources: [...config.credentials.sources] } }),
    // Absent while nothing is set.
    ...(config.ssh.keys.length === 0 && config.ssh.agent === undefined
      ? {}
      : {
          ssh: {
            ...(config.ssh.agent === undefined
              ? {}
              : { agent: config.ssh.agent }),
            ...(config.ssh.keys.length === 0
              ? {}
              : {
                  keys: config.ssh.keys.map((entry) => ({
                    ...entry,
                    ...(entry.hosts === undefined
                      ? {}
                      : { hosts: [...entry.hosts] }),
                  })),
                }),
          },
        }),
    agent_actions: agentActionsToTable(config.agentActions),
    agent_profiles: config.agentProfiles.map((profile) => ({
      id: profile.id,
      display_name: profile.display_name,
      kind: profile.kind,
      command: profile.command,
      args: [...profile.args],
      env: { ...profile.env },
      ...(profile.secret_env === undefined ||
      Object.keys(profile.secret_env).length === 0
        ? {}
        : { secret_env: { ...profile.secret_env } }),
      ...(profile.hidden === true ? { hidden: true } : {}),
      ...(profile.description === undefined
        ? {}
        : { description: profile.description }),
      ...(profile.advisor === undefined ? {} : { advisor: profile.advisor }),
      ...(profile.bare === true ? { bare: true } : {}),
    })),
  } as Record<string, TomlValue>;
}

/** A whole document, for when there is no file to preserve. */
export function configToToml(config: Config): string {
  validateConfig(config);
  return renderTomlDocument(configDocument(config));
}

/**
 * The same config, written over the document that is already on disk.
 *
 * Only the values that differ are replaced. A config the person hand-wrote
 * comes back looking like the one they hand-wrote.
 */
export function configOntoDocument(source: string, config: Config): string {
  validateConfig(config);
  return updateTomlDocument(source, configDocument(config));
}

// -------------------------------------------------------------------- store

/**
 * `loaded`, if it is the whole file; refused otherwise. A write is the
 * document the settings say and nothing else (`tomlDocument.ts`), so one made
 * over a file with entries left out would take those entries out of the
 * file, or put defaults in their place, for good: the damage a read that
 * leaves them out exists to avoid. The refusal names the first and says
 * what to do.
 */
function whole(loaded: LoadedConfig): LoadedConfig {
  const [first, ...more] = loaded.problems;
  if (first === undefined) return loaded;
  throw new ConfigError({
    ...first,
    hint: `${first.hint === undefined ? "" : `${first.hint}${/[。.]$/u.test(first.hint) ? "" : "。"}`}DevHub は${more.length === 0 ? "この項目" : `この項目を含む ${String(more.length + 1)} か所`}を読み取れないまま使わずにいるため、${CONFIG_FILE_NAME} への書き込みはしません（書くとその項目が消えます）。${CONFIG_FILE_NAME} で直すか消してから、もう一度してください。`,
  });
}

function ioError(error: unknown): ConfigError {
  if (
    error instanceof Error &&
    "code" in error &&
    (error as { code: unknown }).code === "ENOENT"
  ) {
    return new ConfigError({ code: "io", path: "ENOENT" });
  }
  return new ConfigError({ code: "io" });
}

/**
 * The one owner of DevHub's settings file in this process.
 *
 * `load` adopts it; `reload` adopts a newer one, or keeps the
 * last good config and records the diagnostic; `save` writes it atomically and
 * only over the revision it was given, so an edit made underneath an open
 * Settings window is a refusal rather than a silent overwrite.
 */
/**
 * The parts of a configuration a screen can be put back to its defaults.
 *
 * Named by their `Config` property, because that is what a reset acts on. The
 * mapping from a screen to the names it owns lives with the screens; nothing
 * here knows what a "section" is.
 */
export type ConfigScopeKey =
  | "general"
  | "runtimes"
  | "appearance"
  | "terminal"
  | "keybindings"
  | "workspaceSources"
  | "scratch"
  | "projects"
  | "orchestrator"
  | "agents"
  | "agentProfiles"
  | "agentActions"
  | "editor"
  | "extensions";

export class ConfigStore {
  private active: LoadedConfig | undefined;
  private diagnostic: ConfigDiagnostic | undefined;

  constructor(readonly paths: ConfigPaths) {}

  async load(): Promise<LoadedConfig> {
    try {
      return await this.loadOnce();
    } catch (error) {
      // Recorded, not swallowed: `load` still throws, and the caller still
      // decides whether to start. But a failure on the *first* read used to
      // leave `lastDiagnostic()` empty, so the Settings window had nothing to
      // show and the person was told only that DevHub was not configured.
      if (error instanceof ConfigError) {
        this.diagnostic = error.diagnostic;
      }
      throw error;
    }
  }

  private async loadOnce(): Promise<LoadedConfig> {
    let text: string;
    try {
      text = await this.read();
    } catch (error) {
      if (
        !(
          error instanceof ConfigError &&
          error.code === "io" &&
          error.diagnostic.path === "ENOENT"
        )
      ) {
        throw error;
      }
      // A link whose target is not there (a dotfiles folder not mounted
      // yet) is a file that cannot be read now, not a first launch: writing
      // the defaults would put a file in the link's place for good.
      if (await this.isLink())
        throw new ConfigError({
          code: "io",
          path: "ENOENT",
          hint: "リンク先のファイルがないため読み取れませんでした。リンクは書き換えません。リンク先が読めるようになったら、設定ウィンドウの再読み込みか DevHub の再起動で読み込みます。",
        });
      // No file yet. Write the defaults down, so that the first thing a person
      // opens is a document stating what DevHub is actually doing.
      text = renderTomlDocument(configDocument(defaultConfig()));
      await this.atomicWrite(text);
    }
    const loaded = this.decode(text);
    this.active = loaded;
    this.diagnostic = undefined;
    return loaded;
  }

  async reload(): Promise<ReloadOutcome> {
    let text: string;
    try {
      text = await this.read();
    } catch (error) {
      if (error instanceof ConfigError) {
        this.diagnostic = error.diagnostic;
      }
      throw error;
    }
    const revision = contentRevision(text);
    if (this.active?.revision === revision) {
      // Back to the bytes last accepted: whatever was wrong is not now.
      this.diagnostic = undefined;
      return { kind: "unchanged", revision };
    }
    let loaded: LoadedConfig;
    try {
      loaded = this.decode(text);
    } catch (error) {
      if (error instanceof ConfigError) {
        this.diagnostic = error.diagnostic;
      }
      throw error;
    }
    this.active = loaded;
    this.diagnostic = undefined;
    return { kind: "applied", loaded };
  }

  current(): LoadedConfig | undefined {
    return this.active;
  }

  lastDiagnostic(): ConfigDiagnostic | undefined {
    return this.diagnostic;
  }

  /**
   * Refuse, as a save would, while what the settings are written over is
   * not the whole file: a file that does not read now, or entries of it
   * DevHub leaves out. For what acts before it saves (a socket move).
   */
  checkWritable(): void {
    if (this.diagnostic !== undefined) throw new ConfigError(this.diagnostic);
    const active = this.active;
    if (active !== undefined) whole(active);
  }

  /**
   * Write a whole configuration down.
   *
   * Written over the document that is there, not in place of it: the file keeps
   * its comments, its grouping and its order, and only the spans whose values
   * changed are rewritten.
   */
  async save(
    expectedRevision: ContentRevision,
    config: Config,
  ): Promise<LoadedConfig> {
    const text = await this.read();
    const actual = contentRevision(text);
    if (actual !== expectedRevision) {
      throw new ConfigError({ code: "conflict" }, expectedRevision, actual);
    }
    // The revision is one that loaded, so this text decodes; but only a file
    // read whole is written over (`whole`).
    const written = whole(this.decode(text)).config;
    // A key of the file the Settings window was sent as a mark is the
    // file's value again; one it was not, the save refuses.
    const unmasked = unmaskConfig(config, written);
    validateConfig(unmasked, "save", written);
    const output = updateTomlDocument(text, configDocument(unmasked));
    const loaded = whole(this.decode(output));
    await this.atomicWrite(output, actual);
    this.active = loaded;
    this.diagnostic = undefined;
    return loaded;
  }

  /**
   * Put part of the configuration back to DevHub's defaults.
   *
   * "Reset this screen" means one thing, and this is it: write the defaults for
   * the keys the screen owns into `settings.toml`, keeping everything else the
   * file says. It is an ordinary save with some of the values replaced, so
   * there is one path that writes settings and one place that decides what a
   * refused value does.
   */
  async resetScope(
    expectedRevision: ContentRevision,
    keys: readonly ConfigScopeKey[],
  ): Promise<LoadedConfig> {
    const current = this.decode(await this.read()).config;
    const defaults = defaultConfig();
    const reset = { ...current };
    for (const key of keys) {
      // One assignment per key rather than a switch: every scope key names a
      // property of `Config` with the same name, which is what makes "reset
      // this screen" a list of names instead of a method per screen.
      (reset as Record<string, unknown>)[key] = defaults[key];
    }
    return this.save(expectedRevision, reset);
  }

  /** The file as text. A missing file is the `ENOENT` io error. */
  private async read(): Promise<string> {
    try {
      return decodeUtf8(await readFile(this.paths.file));
    } catch (error) {
      throw error instanceof ConfigError ? error : ioError(error);
    }
  }

  private decode(text: string): LoadedConfig {
    const reading = readConfig(parseConfigText(text));
    return {
      config: reading.config,
      revision: contentRevision(text),
      problems: reading.problems,
    };
  }

  /** Whether the file is a symbolic link (whatever its target). */
  private async isLink(): Promise<boolean> {
    return lstat(this.paths.file).then(
      (stats) => stats.isSymbolicLink(),
      () => false,
    );
  }

  /**
   * Write through a temporary file in the same directory and rename over the
   * target, so a crash mid-write leaves the previous config intact rather than
   * a half-written one that will not parse.
   */
  private async atomicWrite(
    text: string,
    expectedRevision?: ContentRevision,
  ): Promise<void> {
    const parent = dirname(this.paths.file);
    await mkdir(parent, { recursive: true });
    if (expectedRevision !== undefined) {
      const current = await readFile(this.paths.file);
      const actual = contentRevision(current);
      if (actual !== expectedRevision) {
        throw new ConfigError({ code: "conflict" }, expectedRevision, actual);
      }
    }
    const existingMode = await stat(this.paths.file).then(
      (stats) => stats.mode & 0o777,
      () => undefined,
    );
    const temporary = join(
      parent,
      `.${this.paths.file.split("/").at(-1) ?? CONFIG_FILE_NAME}.devhub-${String(process.pid)}-${String(Date.now())}.tmp`,
    );
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      if (existingMode !== undefined) {
        await chmod(temporary, existingMode);
      }
      await rename(temporary, this.paths.file);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw ioError(error);
    }
  }
}

// ------------------------------------------------------------------ check

/*
 * `devhub --tell settings check`: a settings file, loaded through this parser,
 * and what it says about it. The safety net for an agent that has just edited
 * `settings.toml` (the `/devhub-config` skill). Here, because this module is
 * the file's one parser (`runningSettings.guard.test.ts`).
 */

export interface SettingsCheck {
  /** The file loads whole: DevHub would adopt every entry of it. */
  readonly ok: boolean;
  /**
   * Why the file would not be read at all, when it would not: the code, the
   * line. DevHub then keeps the settings it runs on.
   */
  readonly problem?: string;
  /**
   * The entries DevHub would leave out, each with its code and key; the
   * rest of the file it would adopt.
   */
  readonly leftOut?: readonly string[];
}

export function checkSettingsText(text: string): SettingsCheck {
  let reading: ConfigReading;
  try {
    reading = readConfig(parseConfigText(text));
  } catch (error) {
    return {
      ok: false,
      problem:
        error instanceof ConfigError
          ? diagnosticText(error.diagnostic)
          : String(error),
    };
  }
  return reading.problems.length === 0
    ? { ok: true }
    : { ok: false, leftOut: reading.problems.map(diagnosticText) };
}

/** A diagnostic as the check prints it: the code, the key (and what was left out for it), the line. */
export function diagnosticText(diagnostic: ConfigDiagnostic): string {
  const { code, path, hint, location, entry } = diagnostic;
  return [
    code,
    ...(path === undefined
      ? []
      : [`(${path})${hint === undefined ? "" : `: ${hint}`}`]),
    ...(entry === undefined ? [] : [`[${entry} ごと使わない]`]),
    ...(location === undefined
      ? []
      : [`(${String(location.line)} 行目、${String(location.column)} 列目)`]),
  ].join(" ");
}

/** The check as the command prints it. */
export function settingsCheckMessage(
  file: string,
  check: SettingsCheck,
): string {
  if (check.ok) return `${file}: OK。DevHub はこのまま読み込めます。`;
  if (check.leftOut !== undefined)
    return `${file}: 次の項目は読み込めないため使いません。ほかの設定はそのまま読み込みます:\n${check.leftOut.map((one) => `- ${one}`).join("\n")}`;
  return `${file}: 読み込めません: ${check.problem ?? "理由不明"}\nDevHub は最後に読み込めた設定 (この起動でまだなければデフォルト) で動き続けます。ファイルは書き換えません。`;
}

/** Re-exported so `writeFile` stays a single import for callers that need it. */
export { writeFile };

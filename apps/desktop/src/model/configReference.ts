import {
  PLAINTEXT_KEPT,
  reservedProfileIdRule,
  secretRuleSentence,
} from "./domain.js";
import { DEFAULT_TERMINAL_MARGIN } from "./config.js";
import { FILE_SETTINGS, LANGUAGE_FILE_SETTINGS } from "./editorSettings.js";
import { DEFAULT_ORCHESTRATOR_PERMISSIONS } from "./orchestratorPermissions.js";
import { DEFAULT_SCREENER_MODEL } from "./orchestratorSettings.js";
import { describeSchema } from "./schema.js";
import { LANGUAGE_SECTION, type SettingDeclaration } from "./settingLayers.js";
import { settingsFilesWhere } from "./workspaceSettings.js";

/**
 * Every key `settings.toml` takes, as the `/devhub-config` skill states it
 * (`main/agent/configSkill.ts`).
 *
 * Kept beside the parser rather than generated from it, because what a key
 * *means* is not in the parser. `configReference.test.ts` holds the two to
 * each other: every key `interpretConfig` checks for has an entry here and
 * every entry is a key it takes (it watches the parser's own `checkKeys`
 * lists, `observeConfigKeys`); every example loads through the real parser;
 * and every stated default, set explicitly, loads as `defaultConfig()`.
 *
 * Paths: `a.b` a key, `a[].b` a key of each entry of the array of tables
 * `[[a]]`, `a.*.b` a key of a table whose name is the person's (a theme, an
 * action id).
 */

export interface ConfigKeyReference {
  /** Its path, as above. */
  readonly key: string;
  /** Its TOML type and what it may be. */
  readonly type: string;
  /** The default, as TOML; absent: unset (what that means is in `means`). */
  readonly default?: string;
  /** One or two sentences. */
  readonly means: string;
  /** A value it may take, as TOML. */
  readonly example: string;
  /** True of this machine only (a path, a program): check it after copying the file to another. */
  readonly machine?: true;
}

export interface ConfigSectionReference {
  /** The table as the file spells its header, e.g. `[general]`, `[[agent_profiles]]`. */
  readonly header: string;
  /** Where the longer explanation is, relative to the repository root. */
  readonly docs?: string;
  /** A line said once under the header, before the keys. */
  readonly note?: string;
  readonly keys: readonly ConfigKeyReference[];
}

export const CONFIG_REFERENCE: readonly ConfigSectionReference[] = [
  {
    header: "(top level)",
    keys: [
      {
        key: "version",
        type: "int 1-4 (required)",
        default: "4",
        means:
          "The file's shape. DevHub reads a file of version 1 to 4 as the current shape (nothing is re-read the way an older DevHub read it) and writes 4; leave it as it is.",
        example: "4",
      },
    ],
  },
  {
    header: "[general]",
    docs: "README.md#configuration",
    keys: [
      {
        key: "general.import_login_environment",
        type: "bool",
        default: "true",
        means:
          "Start terminals and Agents with a login shell's environment (PATH and the rest), not the bare one a GUI app gets.",
        example: "false",
      },
      {
        key: "general.notify_on_idle",
        type: "bool",
        default: "true",
        means:
          "A desktop notification when an Agent of yours you are not looking at finishes its turn or needs you, and each time an escalation reaches you. The orchestrator's own agents (it, its forks, the agents it manages) are not notified turn by turn.",
        example: "false",
      },
      {
        key: "general.notify_sound",
        type: "bool",
        default: "true",
        means: "Play a sound with those notifications.",
        example: "false",
      },
      {
        key: "general.notice_seconds",
        type: "number >= 0 (seconds)",
        default: "8",
        means:
          "DevHub's own notices hide into Notifications after this long; 0: they stay.",
        example: "15",
      },
      {
        key: "general.terminal_idle_seconds",
        type: "number >= 0 (seconds)",
        default: "5",
        means:
          "A Workspace row shows working while a command in its terminal's panes prints, and unread once it exits or is quiet this long; 0: only exiting counts.",
        example: "10",
      },
    ],
  },
  {
    header: "[runtimes]",
    keys: [
      {
        key: "runtimes.shell",
        type: "string: absolute, ~/..., or a bare name on PATH",
        default: '"/bin/zsh"',
        means: "The shell terminals and Agents run in.",
        example: '"/opt/homebrew/bin/fish"',
        machine: true,
      },
      {
        key: "runtimes.git",
        type: "string: absolute, ~/..., or a bare name on PATH",
        default: '"git"',
        means: "The git DevHub runs.",
        example: '"/usr/bin/git"',
        machine: true,
      },
      {
        key: "runtimes.tmux_socket_name",
        type: "string: [A-Za-z0-9_.-]",
        default: '"devhub"',
        means:
          "The tmux socket DevHub's sessions live on. A non-default DevHub profile always uses its own.",
        example: '"devhub-work"',
      },
      {
        key: "runtimes.tmux_args",
        type: "string array (no -S/-L/-f)",
        default: "[]",
        means: "Extra arguments for every tmux DevHub runs.",
        example: '["-2"]',
      },
    ],
  },
  {
    header: "[appearance]",
    docs: "docs/themes.md",
    keys: [
      {
        key: "appearance.mode",
        type: '"auto" | "light" | "dark"',
        default: '"auto"',
        means: "Light or dark; auto follows the OS.",
        example: '"dark"',
      },
      {
        key: "appearance.theme",
        type: 'string: "<name>" or "light:<name>,dark:<name>"',
        default: '"light:DevHub Light,dark:DevHub Dark"',
        means:
          "The colour theme of the window, terminals and the Editor: a built-in theme or a [themes.<name>] table.",
        example: '"light:Catppuccin Latte,dark:Catppuccin Mocha"',
      },
      {
        key: "appearance.title_bar",
        type: '"shown" | "hidden"',
        default: '"shown"',
        means: "Whether the window draws its title bar.",
        example: '"hidden"',
      },
      {
        key: "appearance.terminal_font_family",
        type: "string (CSS font family list)",
        default: '"ui-monospace"',
        means: "The terminals' font.",
        example: '"JetBrains Mono, ui-monospace"',
        machine: true,
      },
      {
        key: "appearance.terminal_font_size",
        type: "number 9-24",
        default: "13",
        means: "The terminals' font size in px.",
        example: "14",
      },
      {
        key: "appearance.terminal_line_height",
        type: "number 1-2",
        default: "1",
        means: "Line height, as a multiple of the font size.",
        example: "1.2",
      },
      {
        key: "appearance.terminal_font_thicken",
        type: "bool",
        default: "false",
        means: "Draw terminal text slightly bolder.",
        example: "true",
      },
      {
        key: "appearance.terminal_scroll_sensitivity",
        type: "number 0.1-20",
        default: "3",
        means: "How far one wheel step scrolls a terminal.",
        example: "1.5",
      },
      {
        key: "appearance.sidebar_density",
        type: '"compact" | "comfortable"',
        default: '"compact"',
        means: "The Sidebar's row spacing.",
        example: '"comfortable"',
      },
      {
        key: "appearance.terminal_margin",
        type: "number 0-64 (px)",
        default: String(DEFAULT_TERMINAL_MARGIN),
        means: "Space around a terminal's text.",
        example: "12",
      },
    ],
  },
  {
    header: '[themes."<name>"]',
    docs: "docs/themes.md",
    keys: [
      {
        key: "themes.*.background",
        type: 'string "#rrggbb" (required)',
        means: "The theme's background.",
        example: '"#1e1e2e"',
      },
      {
        key: "themes.*.foreground",
        type: 'string "#rrggbb" (required)',
        means: "The theme's text colour.",
        example: '"#cdd6f4"',
      },
      {
        key: "themes.*.palette",
        type: "array of 16 hex strings (required)",
        means: "ANSI colours 0-15.",
        example:
          '["#45475a","#f38ba8","#a6e3a1","#f9e2af","#89b4fa","#f5c2e7","#94e2d5","#bac2de","#585b70","#f38ba8","#a6e3a1","#f9e2af","#89b4fa","#f5c2e7","#94e2d5","#a6adc8"]',
      },
      {
        key: "themes.*.cursor",
        type: "hex string",
        means: "Cursor colour; unset: the foreground.",
        example: '"#f5e0dc"',
      },
      {
        key: "themes.*.cursor_text",
        type: "hex string",
        means: "Text under the cursor; unset: the background.",
        example: '"#1e1e2e"',
      },
      {
        key: "themes.*.selection_background",
        type: "hex string",
        means: "Selection colour; unset: derived from the two above.",
        example: '"#585b70"',
      },
      {
        key: "themes.*.selection_foreground",
        type: "hex string",
        means: "Selected text colour; unset: unchanged.",
        example: '"#cdd6f4"',
      },
    ],
  },
  {
    header: "[terminal]",
    docs: "docs/terminal-mode.md",
    keys: [
      {
        key: "terminal.mac_option_is_meta",
        type: 'false | true | "left"',
        default: "false",
        means:
          'macOS Option in terminals: false types the layout\'s characters, true sends ESC+key, "left" only the left Option.',
        example: '"left"',
      },
      {
        key: "terminal.remote_clipboard_read",
        type: "bool",
        default: "true",
        means:
          "Programs on SSH hosts may read this Mac's clipboard (docs/clipboard.md).",
        example: "false",
      },
    ],
  },
  {
    header: "[editor]",
    docs: "docs/editor.md",
    keys: [
      ...FILE_SETTINGS.map(editorSettingReference),
      {
        key: "editor.language_servers.*.command",
        type: "array of strings (required without `package`)",
        means:
          "A language server's argv, one `[editor.language_servers.<name>]` table per server; the program is resolved in the toolchain, as the person's own programs are. There are no built-in servers. A change reaches every running host at once: a server whose definition changed is restarted, and `:lsp info` shows each one's state.",
        example: '["rust-analyzer"]',
        machine: true,
      },
      {
        key: "editor.language_servers.*.package",
        type: "string (a mason-registry package name)",
        means:
          "A package of mason-registry (Neovim Mason's registry) that provides the server. DevHub downloads it on this Mac, locks each file by sha256, and delivers it to the server's place (an SSH host, a container), which needs no internet. `command` may then be left out when the package has one bin; when given, its first word names one of the package's bins. github, generic and npm packages are installed; pypi, cargo, golang and the others are refused with a sentence.",
        example: '"lua-language-server"',
      },
      {
        key: "editor.language_servers.*.version",
        type: "string",
        means:
          "The package's version. Absent: the version DevHub locked at the first install, else the pinned registry's. Writing it is how a package is updated.",
        example: '"3.19.2"',
      },
      {
        key: "editor.language_servers.*.languages",
        type: "array of language ids (required)",
        means:
          "The languages the server serves, by the Editor's language ids (the `editor.language` of a buffer): every language Monaco ships (`c`, `cpp`, `csharp`, `java`, `kotlin`, `lua`, `python`, `ruby`, `shell`, …) and DevHub's own `json`, `jsonc`, `toml`, `nim`, `terraform` (`.tf`), `terraform-vars` (`.tfvars`) and `hcl`. The id is also the `languageId` the server is told.",
        example: '["rust"]',
      },
      {
        key: "editor.language_servers.*.root_markers",
        type: "array of file names or globs",
        means:
          "The nearest ancestor of a file holding one is the server's root; none given or found: the Workspace's folder. A marker with `*`, `?`, `[` or `{` is a glob of one name (no `/`), matched against each directory's entries.",
        example: '["*.csproj", "*.sln", ".git"]',
      },
      {
        key: "editor.language_servers.*.root_required",
        type: "bool",
        means:
          "Start the server only for a file under one of its `root_markers` (lspconfig's `workspace_required`): no marker found, no server, rather than one at the Workspace's folder. Needs `root_markers`. Absent: false.",
        example: "true",
      },
      {
        key: "editor.language_servers.*.disable",
        type: "array of LSP feature names",
        means:
          "Features never asked of this server: left out of the capabilities it is told DevHub has, never requested and never taken from its registrations. The names are LSP's `textDocument` client capabilities: `semanticTokens`, `inlayHint`, `codeLens`, `documentHighlight`, `hover`, `completion`, `signatureHelp`, `definition`, `declaration`, `typeDefinition`, `implementation`, `references`, `documentSymbol`, `codeAction`, `formatting`, `rangeFormatting`, `rename`, `inlineCompletion`, and the ones DevHub asks of no server yet (`callHierarchy`, `colorProvider`, `documentLink`, `foldingRange`, `inlineValue`, `linkedEditingRange`, `moniker`, `onTypeFormatting`, `selectionRange`, `typeHierarchy`).",
        example:
          '["semanticTokens", "inlayHint", "codeLens", "documentHighlight"]',
      },
      {
        key: "editor.language_servers.*.init_options_section",
        type: "string",
        means: `The section of the settings tree the server takes as its \`initializationOptions\`; empty: all of them. Absent: none. The tree (${settingsFilesWhere()}) is where a server's options are written, by VS Code's setting ids as TOML keys (\`rust-analyzer.check.command = "clippy"\`), and what its \`workspace/configuration\` requests are answered from; an \`init_options\` or \`settings\` key here is refused.`,
        example: '"rust-analyzer"',
      },
      {
        key: "editor.language_servers.*.person_only",
        type: "array of settings keys",
        means:
          "Keys of the settings tree (dotted) with which this server runs another program or connects elsewhere: set only in editor-settings.toml, or in a Workspace's own files when its folder is trusted (Settings ▸ Trust); a repository's file setting one, or anything under it, has it left out and said. As an extension's `servers[].personOnly`. It limits what a repository's settings choose; a server that builds the project (cargo, go) still runs the repository's own code. docs/editor-extensions.md lists the keys of the common servers.",
        example:
          '["rust-analyzer.check.overrideCommand", "rust-analyzer.cargo.extraEnv"]',
      },
    ],
  },
  {
    header: "[language.<id>.editor]",
    docs: "docs/editor.md",
    note: "One table per language, by the Editor's language id (`editor.language`: `go`, `markdown`, `gitcommit`): the values for that language's buffers of the [editor] settings that admit the language scope, before [editor]'s (`:setlanguage --persist` writes here). An extension's settings take the same shape in the settings tree: `[language.markdown.copilot] enabled = false`.",
    keys: LANGUAGE_FILE_SETTINGS.map((setting) => ({
      ...editorSettingReference(setting),
      key: `${LANGUAGE_SECTION}.*.${setting.key}`,
      means: `${setting.description} For this language's buffers; absent: [editor]'s.`,
    })),
  },
  {
    header: '[extensions."owner/repo"]',
    docs: "docs/editor-extensions.md",
    note: `One table per extension, named for its GitHub repository. DevHub fetches it with the person's \`gh\` and locks its sha256; this table only says which release and how it is set. Its settings are in the settings tree (${settingsFilesWhere()}) under the name in its manifest (\`[docker] interval = 3000\`), each \`person\` one only in the person's file or a trusted folder's; a \`settings\` key here is refused.`,
    keys: [
      {
        key: "extensions.*.version",
        type: "string (required)",
        means: 'The release tag to run. There is no "latest".',
        example: '"v1.2.0"',
      },
      {
        key: "extensions.*.enabled",
        type: "bool",
        means:
          "False keeps it installed and loads none of its parts. Absent: true.",
        example: "false",
      },
      {
        key: "extensions.*.secrets",
        type: "table of slot = secret name",
        means:
          "Which secret in DevHub's store (`devhub --tell secrets set <name>`) fills each slot the extension declares. The value is never in the file.",
        example: '{ token = "docker-hub-token" }',
      },
      {
        key: "extensions.*.hosts",
        type: "table of host = array of capabilities",
        means:
          "Host-sensitive capabilities granted to the extension's parts on a remote host (`local` or an SSH host's name, plus `/toolchain` for its containers); none by default.",
        example: '{ "build-box" = ["clipboard.read"] }',
      },
    ],
  },
  {
    header: "[voice]",
    keys: [
      {
        key: "voice.enabled",
        type: "bool",
        default: "false",
        means:
          "Voice input. Turning it on downloads the model after the person agrees.",
        example: "true",
      },
      {
        key: "voice.model",
        type: '"small" | "large-v3-turbo"',
        default: '"small"',
        means: "The speech recognition model.",
        example: '"large-v3-turbo"',
      },
    ],
  },
  {
    header: "[browser]",
    keys: [
      {
        key: "browser.mode",
        type: "string",
        default: '"off"',
        means:
          'What Agents may do with the built-in browser, as each Workspace starts — a new one, and every one whenever DevHub starts: "full" (every tab, the full-session container, DevHub\'s kept profile, included), "secret" (secret containers 1, 2, 3 … only — the incognito tabs) or "off". You can always open any container yourself. Each Workspace may change its own (Full · Secret Only · Off in the status bar while a browser pane has the keys), for this run.',
        example: '"secret"',
      },
    ],
  },
  {
    header: "[web]",
    keys: [
      {
        key: "web.enabled",
        type: "bool",
        default: "false",
        means:
          "Serve DevHub's page for a phone (docs/web-ui.md). A phone signs in by reading the QR code Settings → Phone shows.",
        example: "true",
      },
      {
        key: "web.host",
        type: "string",
        default: '"127.0.0.1"',
        means:
          "The address it listens on. The loopback keeps it on this machine (put it on the tailnet with `tailscale serve`); a Tailscale address (100.x) listens on the tailnet directly. Anything wider is the person's own risk.",
        example: '"127.0.0.1"',
      },
      {
        key: "web.port",
        type: "number",
        default: "8787",
        means: "The port it listens on, 1 to 65535.",
        example: "8787",
      },
      {
        key: "web.url",
        type: "string",
        means:
          "The address the sign-in QR code opens on the phone, e.g. the `https://<machine>.<tailnet>.ts.net` of `tailscale serve`. None: `http://<host>:<port>`.",
        example: '"https://devbox.example.ts.net"',
      },
    ],
  },
  {
    header: "[[keybindings]]",
    docs: "docs/keybindings.md",
    keys: [
      {
        key: "keybindings[].keys",
        type: "string: a key sequence in Vim notation",
        means:
          "The keys: `<D-q>N` (⌘Q then N), `<D-[>`, `gd`, `<C-w>n`. One binding per sequence per place: none is a prefix of another.",
        example: '"<D-q><D-j>"',
      },
      {
        key: "keybindings[].in",
        type: "string or list: global, a region (shell sidebar agents conversations terminal side editor modal), an Editor mode (normal visual operator insert replace)",
        means:
          "Where the keys are taken. Main's layer takes global and the focused region's first; the Editor's engine its modes'.",
        example: '["normal", "visual"]',
      },
      {
        key: "keybindings[].command",
        type: 'string: a command id, or "" to remove the default on these keys there',
        means:
          "DevHub's (`devhub --tell commands`), `ext:<owner/repo>:<id>`, `user:<id>` (your `commands.ts`), the Editor's `<kind>:<id>`, or `keys`.",
        example: '"show_terminal"',
      },
      {
        key: "keybindings[].args",
        type: "list of strings",
        means:
          "The command's arguments (none when absent): an extension's or yours get them as words; `keys` takes one, the keys to type (`<Cmd>cmd args<CR>` runs a command among them).",
        example: '[">gv"]',
      },
    ],
  },
  {
    header: "[scratch]",
    docs: "README.md",
    keys: [
      {
        key: "scratch.daily",
        type: "string path with date tokens (YYYY MM DD)",
        default: '"~/junk/YYYYMMDD"',
        means: "Today's Scratch folder.",
        example: '"~/scratch/YYYY-MM-DD"',
        machine: true,
      },
    ],
  },
  {
    header: "[projects]",
    keys: [
      {
        key: "projects.directory",
        type: "string: absolute or ~/ path",
        means:
          "Where New Project starts and the first folder Clone offers; unset: the first filesystem source's path (or ~).",
        example: '"~/dev/new"',
        machine: true,
      },
    ],
  },
  {
    header: "[agents]",
    docs: "docs/agent-gui.md",
    keys: [
      {
        key: "agents.default_presentation",
        type: '"tui" | "gui"',
        default: '"tui"',
        means:
          "How an Agent is shown when its profile does not say: the CLI in a terminal, or DevHub's conversation view.",
        example: '"gui"',
      },
      {
        key: "agents.resume_after_limit",
        type: "bool",
        default: "true",
        means:
          "When a GUI Agent stops on a plan limit, send it a message once the limit resets.",
        example: "false",
      },
      {
        key: "agents.resume_after_limit_message",
        type: "string",
        default: '"続けて"',
        means: "That message.",
        example: '"continue"',
      },
      {
        key: "agents.auto_compact_before_cache_expiry",
        type: "bool",
        default: "true",
        means:
          "Compact an idle GUI Agent's context shortly before its prompt cache expires.",
        example: "false",
      },
      {
        key: "agents.auto_compact_lead_seconds",
        type: "number > 0 (seconds)",
        default: "60",
        means: "How long before the expiry.",
        example: "120",
      },
      {
        key: "agents.auto_compact_min_tokens",
        type: "int > 0",
        default: "100000",
        means: "Only contexts at least this large are compacted.",
        example: "150000",
      },
      {
        key: "agents.sleep_idle_after_seconds",
        type: "number >= 0 (seconds)",
        default: "3600",
        means:
          "Stop a GUI Agent's CLI, and what it started, after it sat this long with nothing going on; the next message starts it again. 0: never.",
        example: "1800",
      },
      {
        key: "agents.group_budget",
        type: "int >= 0",
        default: "2",
        means:
          "How many turns a Workspace's group chat members may start by group ask in one round, before the person decides; the group's control starts here and keeps the last value chosen.",
        example: "4",
      },
      {
        key: "agents.claude.model",
        type: "string (an alias or a full model id)",
        default: '"opus"',
        means:
          "The --model every new Claude Code session starts on; DevHub always names one, so nothing is left to Claude's own default. A profile whose args give --model (or an Agent started with one) keeps its own. A composer model picker's Make default writes it.",
        example: '"sonnet"',
      },
      {
        key: "agents.claude.effort",
        type: '"low" | "medium" | "high" | "xhigh" | "max"',
        default: '"medium"',
        means:
          "The --effort every new Claude Code session starts on, unless its profile's args give one. A resumed session keeps its own model and starts on this effort.",
        example: '"high"',
      },
      {
        key: "agents.codex.model",
        type: "string",
        default: '"gpt-6.2-sol"',
        means:
          "The model every new Codex session starts on (passed as -c model=…), unless its profile's args give -c model=.",
        example: '"gpt-6.1-sol"',
      },
      {
        key: "agents.codex.effort",
        type: "string (a reasoning effort Codex takes)",
        default: '"medium"',
        means:
          "Its reasoning effort (-c model_reasoning_effort=…), unless its profile's args give one.",
        example: '"high"',
      },
    ],
  },
  {
    header: "[claude]",
    docs: "docs/claude-billing.md",
    note: "Never a key here: these name where the keys are (DevHub's secret store — the Keychain on macOS, a 0600 file elsewhere — filled with `devhub --tell secrets set <name>`, or an environment variable DevHub is started with). The order is the subscription first, then the API key (the Agent SDK backend, which the plan's monthly API credits cover) while DevHub's tracked spend is below the monthly limit, then the plan's extra usage, then the API key again. Getting the keys: there is no OAuth or CLI path that hands a third-party app an API key (Claude Code's own Console login is internal to Claude Code and not for reuse), so the person makes them in the Claude Console. First link a Console organization to the plan on claude.ai (Settings > Billing > API credits) so the monthly credits land there. API key (api_key_secret): Console > Settings > API keys (platform.claude.com/settings/keys), in that linked organization. Then `pbpaste | devhub --tell secrets set anthropic-api-key`; the value is read from stdin and never echoed.",
    keys: [
      {
        key: "claude.api_switch",
        type: "bool",
        default: "false",
        means:
          "While Claude's 5-hour or weekly window is full (or an Agent stopped at the limit), run Claude GUI Agents on this Mac on their Agent SDK backend with the API key, between turns, on the same session; back on the CLI and the subscription once the window resets, while idle. New Claude sessions start on the SDK meanwhile. The Agent shows an API tag. Needs api_key_secret or api_key_env.",
        example: "true",
      },
      {
        key: "claude.api_switch_five_hour",
        type: '"ask" | "auto" | "never"',
        default: '"ask"',
        means:
          "What a stop at Claude's 5-hour limit does, with api_switch on and a key named. ask: the Agents stopped at it carry 「API で続ける」 (switch them all to the API key now and go on) and 「待つ」 (wait for the reset), with one notice for all of them; unanswered, it goes away at the reset and the subscription's own resume goes on as before. auto: switch at once. never: always wait. The weekly window switches by itself at api_switch_weekly_percent whatever this says.",
        example: '"auto"',
      },
      {
        key: "claude.api_switch_weekly_percent",
        type: "integer 1–100",
        default: "100",
        means:
          "The weekly window's usage at which a Claude Agent switches to the API key (with api_switch on); the 5-hour window switches only when it is exhausted (100). Lower it to keep some of the weekly quota for your own interactive work. It switches back, while idle, once the weekly reading falls below this again (and the 5-hour below 100). 100: only when the week is exhausted.",
        example: "80",
      },
      {
        key: "claude.api_before_extra_usage",
        type: "bool",
        default: "true",
        means:
          "While DevHub's tracked API spend this month is below api_monthly_limit_usd, use the API key before the plan's extra usage. false: extra usage first, the API key once it is off or used up, still only below the limit.",
        example: "true",
      },
      {
        key: "claude.api_key_secret",
        type: "string",
        means:
          "The name of the Console API key in DevHub's secret store (the key piped in: `devhub --tell secrets set <name> < key.txt`). Read by the Agent SDK backend into the SDK's env option only (ANTHROPIC_API_KEY). Preferred over api_key_env. Billed as Agent SDK usage, which the plan's monthly API credits of the linked Console organization cover.",
        example: '"anthropic-api-key"',
        machine: true,
      },
      {
        key: "claude.api_key_env",
        type: "string (a variable name, not ANTHROPIC_API_KEY)",
        means:
          "The environment variable holding the API key, when no secret is named; it must be in the environment DevHub (and so each Agent's host) starts with.",
        example: '"DEVHUB_ANTHROPIC_API_KEY"',
        machine: true,
      },
      {
        key: "claude.api_monthly_limit_usd",
        type: "number >= 0 (USD)",
        default: "0",
        means:
          "A hard monthly limit on DevHub's tracked API spend: the requests DevHub's own Agents ran on the API backend this calendar month (UTC), at list price. It counts only DevHub's own use of the key; use elsewhere is not counted. 0: DevHub never runs Claude on the API, even with api_switch on and a key registered. Above 0: the API key is chosen (weekly switch, 5-hour auto and ask, new sessions) only while the tracked spend is below it, and not while the API reports the credit balance too low. At the limit Agents on the API go back to the subscription when idle, with one notice. Set it to what your plan's credits or your budget allow; nothing is assumed.",
        example: "50",
      },
      {
        key: "claude.accounts",
        type: "array of agent profile ids (kind claude)",
        default: "[]",
        means:
          'Several Claude subscriptions, one profile each (its own CLAUDE_CONFIG_DIR, signed in), in the order to use them. When the account a GUI Agent on this Mac is on runs out (a window at its switch point, or a turn stopped at the limit), the Agent goes on on the next account with room, between turns, on the same conversation: its session file is copied to that account\'s config directory and the CLI resumes it. Only when every account is out does api_switch (the API key) or waiting for the reset take over. Each switch is one notice and one log line. Empty, or one account: no switching between accounts. Each id must be an agent profile of kind claude, e.g. ["claude", "claude-b"] with a second profile whose env sets CLAUDE_CONFIG_DIR to its own directory (an absolute path). See docs/multi-account.md.',
        example: '["claude"]',
      },
      {
        key: "claude.api_keys",
        type: "array of labels (lower case letters, digits, _ -)",
        default: "[]",
        means:
          "A pool of API keys for the API backend, in the order to use them. Label work is the secret anthropic-api-key.work (devhub --tell secrets set anthropic-api-key.work; on macOS the Keychain item devhub.anthropic-api-key.work). When the API refuses the key in use for want of credit, Agents on the API go on with the next key; only when every key is refused is the API out. Independent of claude.accounts: credit belongs to a key's Console organization, not to a subscription. Empty: api_key_secret / api_key_env alone.",
        example: '["work", "personal"]',
      },
    ],
  },
  {
    header: "[[agent_profiles]]",
    docs: "docs/agent-gui.md",
    keys: [
      {
        key: "agent_profiles[].id",
        type: "string slug, unique (required)",
        means: `The profile's id (\`--profile\`). ${reservedProfileIdRule()} A file that has such a profile still loads; that profile is not used, and a notice says so.`,
        example: '"claude-work"',
      },
      {
        key: "agent_profiles[].display_name",
        type: "string (required)",
        means: "Its name in pickers.",
        example: '"Claude (work)"',
      },
      {
        key: "agent_profiles[].kind",
        type: '"codex" | "claude" | "cursor" | "opencode" | "acp" | "custom" (required)',
        means:
          "Which CLI it is. acp: any agent that speaks the Agent Client Protocol on stdio, started by command and args alone (GUI only).",
        example: '"claude"',
      },
      {
        key: "agent_profiles[].command",
        type: "string",
        means:
          "The program; unset: the kind's (claude, codex, cursor-agent, opencode). Required for acp and custom.",
        example: '"~/.local/bin/claude"',
        machine: true,
      },
      {
        key: "agent_profiles[].args",
        type: "string array",
        means:
          "Arguments added to every start. Never a key: a profile with --api-key or --token is not started (a file that has one still loads, with a notice); name the key in secrets.",
        example: '["--model", "opus"]',
      },
      {
        key: "agent_profiles[].env",
        type: "table NAME = string",
        means: `Environment for the CLI. Never a key: ${secretRuleSentence()} One with a value is not saved, and a profile the file gives one is not started, with a notice saying so, while the rest of the settings work. Settings shows such a value as "${PLAINTEXT_KEPT}" and never sends it to its window; left as it is, the save keeps the file's value, and anything typed in its place is refused. An empty value is fine: it takes away a key the CLI would inherit.`,
        example: '{ CLAUDE_CONFIG_DIR = "~/.claude-work" }',
      },
      {
        key: "agent_profiles[].secrets",
        type: "table NAME = secret name",
        means:
          "Variables whose values are in DevHub's secret store (`devhub --tell secrets set <name>`), each by its name there. The launch reads each just before the CLI starts (a GUI Agent's host before each start of its CLI, so a restart takes a key put in the store since); the value is never in the settings, an argv or a log. On a host, DevHub first writes a copy over the connection's stdin into ~/.devhub/secrets/<name> there (0600, in a 0700 directory of that login's own), and the launch reads that; it writes it again at each launch, restart and session listing there. DevHub never removes that copy: it stays on the host, in a container's writable layer (and in an image committed from it) until you remove it (rm ~/.devhub/secrets/<name> there). A variable is in env or here, not both.",
        example: '{ CURSOR_API_KEY = "cursor-api-key" }',
      },
      {
        key: "agent_profiles[].presentation",
        type: '"tui" | "gui" (gui: claude, codex, opencode, cursor and acp; acp: gui only)',
        means: "Overrides [agents] default_presentation.",
        example: '"gui"',
      },
      {
        key: "agent_profiles[].hidden",
        type: "boolean (default false)",
        means:
          "Kept out of the New Agent pickers and menus; [orchestrator.purposes] and the orchestrator can still use it.",
        example: "true",
      },
      {
        key: "agent_profiles[].description",
        type: "string (at most 300)",
        means:
          "What work it suits, shown to the orchestrator in devhub --tell profiles.",
        example: '"cheap and fast: mechanical edits, lookups"',
      },
      {
        key: "agent_profiles[].advisor",
        type: "string (kind claude only)",
        means:
          "The model Claude's advisor tool consults, as --advisor <model> after the profile's args (an --advisor in args wins). For a Sonnet agent that asks Opus.",
        example: '"opus"',
      },
      {
        key: "agent_profiles[].bare",
        type: 'boolean (kind claude or codex; not with presentation = "tui")',
        means:
          "Start its sessions bare: GUI only, no tools, a one-line system prompt in place of the CLI's, no settings, CLAUDE.md / AGENTS.md, MCP servers, skills, plugins or hooks, and none of DevHub's own instructions or skills. Model and effort stay the profile's (its args, [agents.<cli>]). For questions that need only words, fastest and cheapest — the quick_text purpose's profile for DevHub's quick questions. Never an agent that works: with no tools it has no devhub CLI and could never report, so a member, a gate checker or a reopened agent picked by purpose skips it (the next profile of the purpose, then its fallbacks), and --profile naming it for a task or from the orchestrator's side is refused. The person's own GUI Agent may start on one. Absent: false.",
        example: "true",
      },
    ],
  },
  {
    header: "[agent_actions.<trigger>.<id>]",
    docs: "README.md#agent-actions-and-smart-buttons",
    keys: [
      {
        key: "agent_actions.*.*.display_name",
        type: "string",
        means:
          "The action's label. Triggers: issue, commit, push, pull_request, draft_pull_request, unresolved_review_comments, ci_failing, always; a built-in id changes it, a new id adds one.",
        example: '"Answer the reviewers"',
      },
      {
        key: "agent_actions.*.*.template",
        type: "string with {{VARS}}",
        means: "The wording sent to the Agent.",
        example: '"{{PR_URL}} のレビューに対応して"',
      },
      {
        key: "agent_actions.*.*.confirm_before_send",
        type: "bool",
        means:
          "Show the wording for review first (default false for Smart Buttons, true for issue and your own).",
        example: "true",
      },
      {
        key: "agent_actions.*.*.button",
        type: "bool (not for issue)",
        means: "Drawn as a Smart Button (default true).",
        example: "false",
      },
      {
        key: "agent_actions.*.*.enabled",
        type: "bool",
        means: "false hides a built-in without deleting it.",
        example: "false",
      },
      {
        key: "agent_actions.*.*.order",
        type: "int",
        means: "Its place among the trigger's actions.",
        example: "1",
      },
    ],
  },
  {
    header: "[[workspace_sources]]",
    docs: "README.md",
    keys: [
      {
        key: "workspace_sources[].type",
        type: '"filesystem" | "command" | "date" (required)',
        means: "Where the Workspace picker's folders come from.",
        example: '"filesystem"',
      },
      {
        key: "workspace_sources[].id",
        type: "string slug, unique (required)",
        means: "The source's id.",
        example: '"src"',
      },
      {
        key: "workspace_sources[].path",
        type: "string path (filesystem, date)",
        means:
          "filesystem: the folder searched; date: a path with date tokens.",
        example: '"~/src"',
        machine: true,
      },
      {
        key: "workspace_sources[].min_depth",
        type: "int (filesystem)",
        means: "Shallowest level listed.",
        example: "1",
      },
      {
        key: "workspace_sources[].max_depth",
        type: "int (filesystem)",
        means: "Deepest level searched.",
        example: "3",
      },
      {
        key: "workspace_sources[].kinds",
        type: 'array of "directory" | "git_repository" | "git_worktree" (filesystem)',
        means: "What is listed; default directory.",
        example: '["git_repository", "git_worktree"]',
      },
      {
        key: "workspace_sources[].include_hidden",
        type: "bool (filesystem)",
        means: "Descend into dot-folders.",
        example: "true",
      },
      {
        key: "workspace_sources[].exclude_names",
        type: "string array (filesystem)",
        means: "Folder names never descended into.",
        example: '["node_modules", "target"]',
      },
      {
        key: "workspace_sources[].create_if_missing",
        type: "bool (date)",
        means: "Make today's folder when it is not there (default true).",
        example: "false",
      },
      {
        key: "workspace_sources[].command",
        type: "string array (command)",
        means: "A program printing one folder per line.",
        example: '["ghq", "list", "-p"]',
        machine: true,
      },
      {
        key: "workspace_sources[].timeout_ms",
        type: "int (command)",
        means: "How long it may run (default 2000).",
        example: "5000",
      },
    ],
  },
  {
    header: "[orchestrator]",
    docs: "docs/orchestrator.md#settings-orchestrator",
    note: "DevHub owns how the orchestrator works (its charter). The root's own skill (make-progress, or whatever it is called) only adds domain knowledge, such as how the team's lanes and columns are handled; it never restates event handling, escalation, gates or delivery. To write it, see the /devhub-orchestrator skill.",
    keys: [
      {
        key: "orchestrator.root",
        type: "string: absolute or ~/ path",
        default: '"~/orchestrator"',
        means:
          "The folder the orchestrator runs in; its skills are this folder's.",
        example: '"~/work/orchestrator"',
        machine: true,
      },
      {
        key: "orchestrator.model",
        type: "string",
        means:
          "The orchestrator session's --model; unset: agents.claude.model.",
        example: '"opus"',
      },
      {
        key: "orchestrator.effort",
        type: '"low" | "medium" | "high" | "xhigh" | "max"',
        means: "Its --effort; unset: agents.claude.effort.",
        example: '"high"',
      },
      {
        key: "orchestrator.screener_model",
        type: "string",
        default: JSON.stringify(DEFAULT_SCREENER_MODEL),
        means:
          "The screener's --model: the light model that reads each member's escalation first, from its text alone, and sends it back, to the person or to the leader. It runs on the quick_text profile, this model over it when that profile is Claude's (another kind runs its own).",
        example: '"sonnet"',
      },
      {
        key: "orchestrator.env",
        type: "table NAME = string",
        default: "{}",
        means: `Environment of every orchestrator session. Never a key, by the profiles' rule: ${secretRuleSentence()} One with a value is not saved, and while the file gives one no orchestrator session starts, with a standing notice saying so.`,
        example: '{ CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000" }',
      },
      {
        key: "orchestrator.usage_limit_percent",
        type: "number 1–100",
        default: "90",
        means:
          "A provider whose usage window is at or over this percent is skipped by [orchestrator.purposes] until it resets.",
        example: "85",
      },
      {
        key: "orchestrator.event_prompt",
        type: "string containing {EVENT} (or {EVENT_JSON})",
        means:
          "What each delivery of events says; unset: DevHub's default. May invoke a skill.",
        example: '"/make-progress {EVENT}"',
      },
      {
        key: "orchestrator.init_prompt",
        type: "string containing {EVENT}",
        means: "The first delivery's wording; unset: event_prompt.",
        example: '"/start-orchestrating {EVENT}"',
      },
      {
        key: "orchestrator.worker_guide",
        type: "string (multi-line)",
        means:
          "Your policy, in natural language, for choosing each member's purpose or profile: put into the leader's charter; the leader then picks --purpose (or --profile when the guide says so) per agent. Unset: a short built-in default. [orchestrator.purposes] stays the recommended profiles per purpose.",
        example:
          '"""\n実装は通常は Sonnet、重ければ Opus。レビュー系は Codex が得意。調査は安いモデルで。\n"""',
      },
      {
        key: "orchestrator.plan_first",
        type: "array of profile ids",
        default: "[]",
        means:
          'The profiles whose members settle their plan with the leader before a large change (several files, the design): a member started on one for a task is told, in its first message, to raise its plan as an escalation and start only on the leader\'s LGTM; the leader answers it itself, never the person. List the weaker models you would not leave to themselves, e.g. ["claude-haiku", "claude-sonnet", "codex-luna-low", "codex-luna-medium", "codex-terra"]; every other profile works on by itself. Each id is an [[agent_profiles]] id.',
        example: '["claude"]',
      },
      {
        key: "orchestrator.texts",
        type: "table NAME = string",
        default: "{}",
        means:
          "DevHub's injected texts (what members and the leader are told: speaker prefixes, answers, nudges, a fork's framing), replaced by name. Each takes only its own {PLACEHOLDER}s; an unknown name or placeholder is refused. Names and defaults: \"Injected texts\" below.",
        example: '{ leader_prefix = "リーダー: " }',
      },
      {
        key: "orchestrator.events",
        type: 'string array of type patterns ("*", "task.*", "!timer.*")',
        default: '["*"]',
        means: "Which event types reach it.",
        example: '["*", "!timer.*"]',
      },
      {
        key: "orchestrator.permissions",
        type: 'string array of devhub --tell command prefixes ("agent stop", "task")',
        default: JSON.stringify(DEFAULT_ORCHESTRATOR_PERMISSIONS),
        means:
          "What the orchestrator may run without asking you: DevHub says this permission in your place in the first message of every orchestrator session, for auto mode's classifier to take as your words (not as --allowedTools rules, so each call is still judged). Irreversible operations (delete, force, push, merge, release, deploy, publish) are never granted.",
        example: '["agent new", "agent stop", "escalation screen", "task"]',
      },
      {
        key: "orchestrator.saving_threshold",
        type: "number 1-100 (percent)",
        default: "80",
        means:
          "Full switches to saving at this percent of any account window (a per-model week such as 7-day Opus does not count), back after it resets. Saving is full with lower concurrency (at most 2 leader turns and 2 running tasks); nothing else differs.",
        example: "70",
      },
      {
        key: "orchestrator.max_running",
        type: "int 1-20",
        default: "5",
        means:
          "Tasks running at once in full mode (saving and off: at most 2).",
        example: "3",
      },
      {
        key: "orchestrator.fork_deliveries",
        type: "bool",
        default: "true",
        means:
          "DevHub forks the orchestrator's session for each delivery; false: it forks itself.",
        example: "false",
      },
    ],
  },
  {
    header: '[orchestrator.purposes] <purpose> = ["<profile id>", …]',
    docs: "docs/orchestrator.md#purposes-orchestratorpurposes",
    note: 'Each purpose is an ordered list of profile ids (one id is fine too). A new session takes the first usable profile of the purpose\'s list (never a bare one, except for DevHub\'s own quick_text questions), then of each fallback\'s, on its plan; only when no plan is usable does it take a paid route (Claude\'s API key or extra usage). Every chain ends at solver. These are members\' recommended profiles (plus the gate checker\'s); the leader and its forks run on [orchestrator] model / effort, and orchestrator.worker_guide says in words how the leader picks a member\'s purpose or profile. The old `[orchestrator.tiers]`, `purposes.handler` and `purposes.screener` (the screener runs on quick_text, its model `orchestrator.screener_model`) are refused.\n\n```toml\n[orchestrator.purposes]\nquick_text = ["quick-bare", "claude-haiku"]  # the quick questions: the bare one; text-only members: claude-haiku\ngate_checker = ["claude-haiku", "codex-mini"]\nchore = ["claude-sonnet", "codex-mini"]\nresearch = ["claude-max"]\nsolver = ["claude-max", "codex-pro"]\nreview_light = ["codex-pro", "claude-sonnet"]\nreview_deep = ["claude-max", "codex-pro"]\n\n[[agent_profiles]]\nid = "quick-bare"\ndisplay_name = "Quick (bare)"\nkind = "claude"\nargs = ["--model", "haiku", "--effort", "low"]  # a small model, low effort\nbare = true\nhidden = true\n```',
    keys: [
      {
        key: "orchestrator.purposes.quick_text",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "DevHub's short text steps, each a fresh GUI session on this profile (mark it bare = true): picking the open escalations a worded answer touches when more than 5 are open, after the answer has gone (unset: all are listed; no fallback for that step), summarising each of the master's decisions for the decision log (unset: their words are kept as written), judging a member's long turn for the 10-minute wait audit (unset: no check), and text-only agents (--purpose quick_text). The quick questions take this list's first usable profile, bare or not, and nothing else; a text-only agent skips bare profiles (it needs the devhub CLI to report), so for those agents list a second profile that is not bare: [\"quick-bare\", \"claude-haiku\"]. Falls back to chore, then solver (for those agents). The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.gate_checker",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "A lightweight model that only checks whether each gate's condition is met (a delivery of gate.check events): a short fresh session, not a fork, any kind. Falls back to chore, then solver; none: the orchestrator's own profile. The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.chore",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Agents on a simple, mechanical chore (--purpose chore). Falls back to solver. The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.research",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Agents that investigate and report, changing no code (--purpose research). Falls back to solver. The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.solver",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Agents that implement (--purpose solver); also an agent started without --purpose or --profile. The end of every chain; none: the orchestrator's own profile. The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.review_light",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Agents reviewing a change for plain mistakes (--purpose review_light). Falls back to review_deep, then solver. The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.review_deep",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Agents reviewing at the level of analysis and design (--purpose review_deep). Falls back to solver. The first usable profile (subscriptions first, then paid routes; not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
    ],
  },
  {
    header: "[orchestrator.github]",
    note: 'A lane or an assignee means something only through a Project workflow: DevHub has no rule of its own about either (an open Issue someone else is assigned to is worked on unless a state says otherwise; the facts issue.assigned_to_me, issue.assigned and issue.assignees say it). blocked_lanes and quiet_lanes are gone (refused, naming this). A lane where work waits on its gates is a state with work = "waiting"; one where the person parks cards, work = "paused". States must not overlap (several full matches are a choice, not first-wins):\n\n```toml\n[orchestrator.github]\nprojects = ["my-org/7"]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "work"\nwork = "active"\nprimary_entry_point = true\nentry = { assign_to_me = true }\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Blocked", not = true },\n  { fact = "issue.lane", equals = "Parked", not = true },\n]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "blocked"\nwork = "waiting"\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Blocked" },\n]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "parked"\nwork = "paused"\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Parked" },\n]\n\n# What an assignment means is the workflow\'s to say (nothing built in reads it):\n# here an open Issue not assigned to me waits, nobody nudged, as 待機 (担当が他の人).\n[[orchestrator.github.workflows."my-org/7"]]\nname = "担当が他の人"\nwork = "paused"\nmute = ["ci_failing", "review_comments"]  # its failing CI and unresolved review threads are not said while it is someone else\'s\nwhen = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = false }]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "done"\ndone = "auto"\nwhen = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = true }]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "closed, pull request open"\nwork = "paused"\nwhen = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = false }]\n```\n\nA state the task may enter only with the person\'s permission says so with approval = "<step>" (e.g. a "merge" state with approval = "merge"): it is entered only once the member\'s proceed escalation for that step was answered 「すすめてよい」 on the task\'s premise then (an escalation that names the step, --step); staying there is never gated, and leaving it consumes the permission. A state the task may leave only with the person\'s permission says so with exit_approval = "<step>" (asked and recorded as approval is). A move on GitHub across either guard without its step — by an agent or by the person, whom DevHub cannot tell apart — is never written back: it is told, once per move, to the member (move it back, or ask for the step), the leader and the person, and meanwhile it counts as no state. Another state says the step is not proceeded yet with { fact = "approved", contains = "<step>", not = true } — two states in one lane, before and after; the step must be some state\'s approval. done on a state says how the task is done there: done = "confirm" lets task done declare the work done for the master to confirm (the done escalation); done = "self" lets task done close the task at once, unconfirmed; done = "auto" has DevHub close the task by rule as soon as it is in the state (no agent turn; nobody works there, so it takes no work, no entry, no drop and needs conditions of its own; task done there closes it at once too). Without done, task done is refused in the state. The fact cards.all_closed is true once the task\'s Issue and every pull request of it are read closed or merged. work = "complete", done_allowed and done_confirm are gone (refused, naming done). A task whose Issue is on no workflow (and with no default_workflow) has no workflow: its work is free and task done is allowed. requires_review and the fact report.accepted are gone (refused, naming approval).',
    keys: [
      {
        key: "orchestrator.github.projects",
        type: 'string array "OWNER/NUMBER"',
        default: "[]",
        means:
          "Projects (v2) boards whose open items assigned to the person are the population. Optional: with none the population is empty, and the items the tasks link (and their pull requests' details) are read all the same.",
        example: '["my-org/7"]',
      },
      {
        key: "orchestrator.github.interval",
        type: "duration string >= 30s",
        default: '"90s"',
        means: "The base interval between GitHub passes; it only backs off.",
        example: '"3m"',
      },
      {
        key: "orchestrator.github.default_workflow",
        type: 'string "OWNER/NUMBER", one of workflows',
        means:
          "The workflow of a task whose controlling Issue is on no Project with a workflow. Absent: such a task has none, and its work is free.",
        example: '"my-org/7"',
      },
      {
        key: "orchestrator.github.workflows",
        type: "table of Project references to arrays of workflow states",
        means:
          'Classifies a task from its linked Issue and the observed facts of the registered Project. Each state declares its conditions, work mode and optional entry placement. Exactly one state per Project is primary_entry_point = true, with an entry: at DevHub\'s start every task whose Issue matches no state is entered there (logged, and the leader told). A state with approval = "<step>" is entered only with the person\'s 「すすめてよい」 on the member\'s escalation for that step (--step) (staying is never gated; leaving consumes it); one with exit_approval = "<step>" is left only with it; a move on GitHub across either without the step is said (once per move) to the member, the leader and the person, never written back; the fact approved (contains = "<step>", with not = true) matches a state only while that step is not proceeded, for two states in one lane. done says how the task is done in the state: "confirm" (task done raises done; the master\'s 完了 closes it), "self" (task done closes it at once, unconfirmed, as 完了 would: the decision log and the main leader have it) or "auto" (DevHub closes it by rule as soon as it is in the state — its own when says when, e.g. { fact = "cards.all_closed", equals = true }: its agents stopped, its worktrees removed; such a state has no work and no entry); without done, task done is refused there. A state marked drop = true (never with an entry or as the primary entry point) has its tasks dropped by rule: DevHub stops tracking them and tells the leader; GitHub is not touched. mute = ["ci_failing", "review_comments", …] on a state lists the events observed on the task\'s cards (ci_failing, review_comments, conflict, comment, mention, pr_closed, pr_under_closed_issue) that are not said while the task is in it. See Project workflows in docs/orchestrator.md.',
        example:
          '{ "my-org/7" = [{ name = "open", work = "active", primary_entry_point = true, entry = { assign_to_me = true }, when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = true }] }, { name = "担当が他の人", work = "paused", when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = false }] }, { name = "closed", done = "auto", when = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = true }] }] }',
      },
    ],
  },
  {
    header: "[orchestrator.auto_off]",
    keys: [
      {
        key: "orchestrator.auto_off.enabled",
        type: "bool",
        default: "false",
        means:
          "Switch the orchestrator off by itself at every hour in the window (never on).",
        example: "true",
      },
      {
        key: "orchestrator.auto_off.from",
        type: '"HH:MM" local',
        default: '"20:00"',
        means: "The window's start.",
        example: '"22:00"',
      },
      {
        key: "orchestrator.auto_off.until",
        type: '"HH:MM" local, may wrap midnight',
        default: '"05:00"',
        means: "Its end, not included.",
        example: '"06:00"',
      },
    ],
  },
  {
    header: "[[orchestrator.timers]]",
    keys: [
      {
        key: "orchestrator.timers",
        type: "array of tables",
        default: "[]",
        means: "Timers that wake the orchestrator with timer.elapsed.",
        example: '[{ name = "sweep", interval = "30m" }]',
      },
      {
        key: "orchestrator.timers[].name",
        type: "string (required)",
        means: "What timer.elapsed carries.",
        example: '"sweep"',
      },
      {
        key: "orchestrator.timers[].interval",
        type: "duration string >= 10s (required)",
        means: "How often.",
        example: '"30m"',
      },
    ],
  },
];

/** Every entry, in the order above. */
export function configKeyReferences(): ConfigKeyReference[] {
  return CONFIG_REFERENCE.flatMap((section) => section.keys);
}

/** A value of an Editor setting as TOML writes it. */
function toml(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/**
 * An Editor setting's entry, from its declaration (`model/editorSettings.ts`).
 * Its default is said in `means`, not as `default`: a value written in the
 * file is the file's even when it equals the default (`:set` says
 * `settings.toml` as its source).
 */
function editorSettingReference(
  setting: SettingDeclaration,
): ConfigKeyReference {
  const scopes = setting.scopes.filter((s) => s !== "global");
  return {
    key: setting.key,
    type: describeSchema(setting.schema),
    means: `${setting.description} Default ${toml(setting.default)}.${
      scopes.length > 0
        ? ` A ${scopes.join(" or ")} value set by \`:set\` in the Editor goes before it.`
        : ""
    }`,
    example: toml(
      typeof setting.default === "boolean" ? !setting.default : setting.default,
    ),
  };
}

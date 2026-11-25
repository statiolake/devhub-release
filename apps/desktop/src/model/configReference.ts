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
          "The file's shape. DevHub reads older ones and writes 4; leave it as it is.",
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
          "A desktop notification when an Agent you are not looking at finishes its turn or needs you.",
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
          "A Workspace row shows working while a command in its tmux panes prints, and unread once it exits or is quiet this long; 0: only exiting counts.",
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
          "The colour theme of the window, terminals and Neovims: a built-in theme or a [themes.<name>] table.",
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
        key: "appearance.editor_fast_scroll_speed",
        type: "number 1-2000 (lines/s)",
        default: "60",
        means:
          "An editor wheel faster than this sends Neovim its lines at once and glides on Neovim's own scrolls; slower, the editor follows the wheel pixel for pixel, a line at a time.",
        example: "100",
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
        default: "4",
        means: "Space around a terminal's text.",
        example: "8",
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
      {
        key: "themes.*.neovim_colorscheme",
        type: "string: a :colorscheme name",
        means: "The colorscheme DevHub's Neovims use with this theme.",
        example: '"catppuccin-mocha"',
      },
      {
        key: "themes.*.neovim_plugin",
        type: 'string "owner/repo"',
        means: "The plugin that provides that colorscheme.",
        example: '"catppuccin/nvim"',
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
    header: "[keybindings]",
    keys: [
      {
        key: "keybindings.prefix",
        type: 'string key, e.g. "Cmd+q"',
        default: '"Cmd+q"',
        means: "The chord prefix every DevHub chord starts with.",
        example: '"Ctrl+a"',
      },
      {
        key: "keybindings.chords",
        type: 'table "<second key>" = "<command id>" ("" unbinds)',
        default: "{}",
        means:
          "Your chords over the shipped ones; command ids: `devhub --tell commands`.",
        example: '{ "n" = "next_agent" }',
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
    ],
  },
  {
    header: "[[agent_profiles]]",
    docs: "docs/agent-gui.md",
    keys: [
      {
        key: "agent_profiles[].id",
        type: "string slug, unique (required)",
        means: "The profile's id (`--profile`).",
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
        type: '"codex" | "claude" | "cursor" | "opencode" | "custom" (required)',
        means: "Which CLI it is.",
        example: '"claude"',
      },
      {
        key: "agent_profiles[].command",
        type: "string",
        means:
          "The program; unset: the kind's (claude, codex, cursor-agent, opencode).",
        example: '"~/.local/bin/claude"',
        machine: true,
      },
      {
        key: "agent_profiles[].args",
        type: "string array",
        means: "Arguments added to every start.",
        example: '["--model", "opus"]',
      },
      {
        key: "agent_profiles[].env",
        type: "table NAME = string",
        means: "Environment for the CLI.",
        example: '{ CLAUDE_CONFIG_DIR = "~/.claude-work" }',
      },
      {
        key: "agent_profiles[].presentation",
        type: '"tui" | "gui" (gui: claude, codex and opencode only)',
        means: "Overrides [agents] default_presentation.",
        example: '"gui"',
      },
      {
        key: "agent_profiles[].hidden",
        type: "boolean (default false)",
        means:
          "Kept out of the New Agent pickers and menus; [orchestrator.tiers] and the orchestrator can still use it.",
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
          "The model Claude's advisor tool consults, as --advisor <model> after the profile's args (an --advisor in args wins). For a Sonnet worker that asks Opus.",
        example: '"opus"',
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
        key: "orchestrator.env",
        type: "table NAME = string",
        default: "{}",
        means: "Environment of every orchestrator session.",
        example: '{ CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000" }',
      },
      {
        key: "orchestrator.tier_limit_percent",
        type: "number 1–100",
        default: "90",
        means:
          "A provider whose usage window is at or over this percent is skipped by the tiers until it resets.",
        example: "85",
      },
      {
        key: "orchestrator.blocking_lanes",
        type: "array of string (Project Status names)",
        default: "[]",
        means:
          'The lanes in which the orchestrator may make a task wait. A gate (task gate new) may be added only for a task whose linked Issues and pull requests are all in one of these lanes or in a quiet lane ([orchestrator.github] quiet_lanes); otherwise it is refused, and the orchestrator keeps working or escalates instead of waiting. A card in a blocking lane takes cmd: and external: gates only, so that what is waited for is clear (no time: clock gate, no lane-left:); a card in a quiet lane takes cmd:, external:, time: and lane-left:. A change to an Issue or pull request (changed:, checks-*:) is not waited on: it is notified as it is. A lane is the item\'s Status on a GitHub Project (the column it sits in on the board, or the Status field\'s option in the table view), as DevHub reads it for the Projects in [orchestrator.github] projects; to find the names, open the board and copy the column titles. Matched by name, ignoring case and surrounding space, on any Project the item is on. A card GitHub has not been read for yet is refused. Checked only when the gate is added: a gate already there stays when the card leaves the lane. Example: blocking_lanes = ["Waiting on review", "Blocked"].',
        example: '["Waiting on review", "Blocked"]',
      },
      {
        key: "orchestrator.in_progress_lane",
        type: "string (a Project Status name)",
        means:
          "Where DevHub moves an Issue or pull request before work on its task starts or resumes while the item is in one of blocking_lanes: no worker works on an item in a blocking lane, so every start (agent new / issue assign --task, agent resume, agent send to an idle worker, a queued start, your own resume) first sets the item's Status on that Project to this lane, which meets the gates that waited on it leaving the lane, logs the move, and then starts. Unset, or the move fails, the start is refused, saying why. The option is matched by name, ignoring case, on the item's Project. Needs the gh token to have the project scope (gh auth refresh -s project); read:project only reads. Example: in_progress_lane = \"In Progress\".",
        example: '"In Progress"',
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
        key: "orchestrator.events",
        type: 'string array of type patterns ("*", "task.*", "!timer.*")',
        default: '["*"]',
        means: "Which event types reach it.",
        example: '["*", "!timer.*"]',
      },
      {
        key: "orchestrator.saving_interval",
        type: 'duration string >= 10s ("90s", "5m", "10m")',
        default: '"5m"',
        means:
          "In saving mode, the event queue's top delivery (by plan order) goes every this.",
        example: '"10m"',
      },
      {
        key: "orchestrator.saving_threshold",
        type: "number 1-100 (percent)",
        default: "80",
        means:
          "Full switches to saving at this percent of any plan window, back after it resets.",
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
      {
        key: "orchestrator.delivery",
        type: '"fork" | "scratch"',
        default: '"fork"',
        means:
          "Each delivery a fork of the router's session, or a fresh session that searches the decision log.",
        example: '"scratch"',
      },
      {
        key: "orchestrator.review",
        type: '"on" | "off"',
        default: '"off"',
        means:
          'With delivery = "scratch": the main session reviews each handler\'s decisions.',
        example: '"on"',
      },
    ],
  },
  {
    header: '[orchestrator.tiers] <trait> = "<profile id>" or ["<id>", …]',
    docs: "docs/orchestrator.md#traits-orchestratortiers",
    keys: [
      {
        key: "orchestrator.tiers.ultralight",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Trivial text steps with no tools: DevHub picks the open escalations a worded answer touches (skipped when unset), and text-only workers. Falls back to light for workers. The first usable profile (not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.tiers.light",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Bounded agent work with tools: every gate.check delivery, light workers. Unset: standard. The first usable profile (not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.tiers.standard",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "The floor for anything acting for the person: every other handler, and a worker without --tier/--profile. Unset: [orchestrator] model. The first usable profile (not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
      {
        key: "orchestrator.tiers.deep",
        type: "a GUI profile's id, or a list of them by priority",
        means:
          "Design and hard investigation workers (--tier deep). Unset: standard. The first usable profile (not near its limit, installed) starts each new session.",
        example: '["claude"]',
      },
    ],
  },
  {
    header: "[orchestrator.github]",
    keys: [
      {
        key: "orchestrator.github.projects",
        type: 'string array "OWNER/NUMBER"',
        default: "[]",
        means:
          "Projects (v2) boards whose open items assigned to the person are the population.",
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
        key: "orchestrator.github.quiet_lanes",
        type: "array of { project, status, option? }",
        default: "[]",
        means: 'Lanes where the person parks cards ("Lane gates").',
        example: '[{ project = "my-org/7", status = "ほぼ完了" }]',
      },
      {
        key: "orchestrator.github.quiet_lanes[].project",
        type: 'string "OWNER/NUMBER" (required)',
        means: "The board.",
        example: '"my-org/7"',
      },
      {
        key: "orchestrator.github.quiet_lanes[].status",
        type: "string (required)",
        means: "The Status option's name.",
        example: '"Parked"',
      },
      {
        key: "orchestrator.github.quiet_lanes[].option",
        type: "string",
        means: "The option's id, when picked in Settings.",
        example: '"f75ad846"',
      },
    ],
  },
  {
    header: "[orchestrator.auto_off]",
    keys: [
      {
        key: "orchestrator.auto_off.enabled",
        type: "bool",
        default: "true",
        means:
          "Switch the orchestrator off by itself at every hour in the window (never on).",
        example: "false",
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

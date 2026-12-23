/**
 * A Claude GUI Agent's argv, as the Agent SDK's `query()` options.
 *
 * The SDK backend (`sdkBridge.ts`, `docs/claude-billing.md`) is started with
 * the very argv the CLI backend would be (`guiAgentCli`): the profile's
 * arguments, the session a launch, rewind, `/resume` or restart picks
 * (`withSession`), and DevHub's structured flags. This turns that argv into
 * the SDK's public options, so both backends run the same session the same
 * way:
 *
 * - the session: `--resume` → `resume`, `--resume-session-at` →
 *   `resumeSessionAt`, `--resume-drops-turn` → `resumeDropsTurn`,
 *   `--fork-session` → `forkSession`, `--continue` → `continue`,
 *   `--session-id` → `sessionId`;
 * - the settings: `--model`, `--effort`, `--permission-mode`
 *   (`--dangerously-skip-permissions` too), `--add-dir` (the devhub skill's
 *   folder among them) → `additionalDirectories`, `--settings`,
 *   `--allowedTools`/`--disallowedTools`, `--tools` → `tools` (`""`: `[]`,
 *   no built-in tool), `--setting-sources` → `settingSources` (`""`: `[]`),
 *   `--strict-mcp-config` → `strictMcpConfig`, `--plugin-dir` → `plugins`,
 *   `--max-turns` → `maxTurns`, `--no-session-persistence` →
 *   `persistSession` (`false`),
 *   `--append-system-prompt` → Claude Code's own system prompt with DevHub's
 *   instructions appended, `--system-prompt` → a custom one;
 * - DevHub's structured flags are the SDK's own business (`-p`, the formats,
 *   `--verbose`, `--permission-prompt-tool`), or its options
 *   (`--include-partial-messages` → `includePartialMessages`,
 *   `--forward-subagent-text` → `forwardSubagentText`);
 * - anything else goes on as the SDK's documented `extraArgs`.
 *
 * Nothing here names an environment variable: the environment is
 * `sdkEnvironment`'s.
 */

import {
	CLAUDE_EFFORTS,
	CLAUDE_MODES,
	CLAUDE_SKIP_PERMISSIONS,
} from "../../../../model/cliDefaults.js";

/** The options this argv sets; the rest (`canUseTool`, `env`, …) are the bridge's. */
export interface SdkArgvOptions {
	resume?: string;
	resumeSessionAt?: string;
	resumeDropsTurn?: string;
	forkSession?: boolean;
	continue?: boolean;
	sessionId?: string;
	model?: string;
	effort?: (typeof CLAUDE_EFFORTS)[number];
	permissionMode?: (typeof CLAUDE_MODES)[number]["id"];
	allowDangerouslySkipPermissions?: boolean;
	additionalDirectories?: string[];
	settings?: string;
	allowedTools?: string[];
	disallowedTools?: string[];
	tools?: string[];
	settingSources?: ("user" | "project" | "local")[];
	strictMcpConfig?: boolean;
	persistSession?: boolean;
	maxTurns?: number;
	plugins?: { type: "local"; path: string }[];
	systemPrompt?:
		| string
		| { type: "preset"; preset: "claude_code"; append?: string };
	includePartialMessages?: boolean;
	forwardSubagentText?: boolean;
	extraArgs?: Record<string, string | null>;
}

/** DevHub's structured flags that the SDK sets by itself, each with whether it takes a value. */
const SDK_OWN: Readonly<Record<string, boolean>> = {
	"-p": false,
	"--print": false,
	"--input-format": true,
	"--output-format": true,
	"--verbose": false,
	"--permission-prompt-tool": true,
};

const SOURCES = new Set(["user", "project", "local"]);

const EFFORTS = new Set<string>(CLAUDE_EFFORTS);
const MODES: ReadonlySet<string> = new Set(CLAUDE_MODES.map((mode) => mode.id));

function list(value: string): string[] {
	return value
		.split(/[,\s]+/u)
		.map((each) => each.trim())
		.filter((each) => each !== "");
}

export function sdkOptionsFromArgv(argv: readonly string[]): SdkArgvOptions {
	const options: SdkArgvOptions = {};
	const extra: Record<string, string | null> = {};
	const directories: string[] = [];
	const plugins: { type: "local"; path: string }[] = [];
	let append: string | undefined;
	let custom: string | undefined;
	for (let at = 0; at < argv.length; at += 1) {
		const word = argv[at]!;
		const equals = word.startsWith("--") ? word.indexOf("=") : -1;
		const flag = equals === -1 ? word : word.slice(0, equals);
		const next = argv[at + 1];
		/** The flag's value: after `=`, or the next word. */
		const value = (): string => {
			if (equals !== -1) return word.slice(equals + 1);
			if (next === undefined)
				throw new Error(`${flag} is given no value in the Agent's arguments`);
			at += 1;
			return next;
		};
		/** A flag of several words' values: after `=`, or every word up to the next flag, as Claude reads them. */
		const values = (): string[] => {
			const words = [value()];
			while (
				equals === -1 &&
				argv[at + 1] !== undefined &&
				!argv[at + 1]!.startsWith("-")
			) {
				at += 1;
				words.push(argv[at]!);
			}
			return words;
		};
		if (Object.hasOwn(SDK_OWN, flag)) {
			if (SDK_OWN[flag] === true && equals === -1) at += 1;
			continue;
		}
		switch (flag) {
			case "--resume":
			case "-r":
				options.resume = value();
				continue;
			case "--resume-session-at":
				options.resumeSessionAt = value();
				continue;
			case "--resume-drops-turn":
				// A value when one follows; the flag alone otherwise.
				if (equals !== -1 || (next !== undefined && !next.startsWith("-")))
					options.resumeDropsTurn = value();
				else extra["resume-drops-turn"] = null;
				continue;
			case "--fork-session":
				options.forkSession = true;
				continue;
			case "--continue":
			case "-c":
				options.continue = true;
				continue;
			case "--session-id":
				options.sessionId = value();
				continue;
			case "--model":
				options.model = value();
				continue;
			case "--effort": {
				const effort = value();
				if (!EFFORTS.has(effort))
					throw new Error(`--effort ${effort} is not an effort Claude has`);
				options.effort = effort as SdkArgvOptions["effort"];
				continue;
			}
			case "--permission-mode": {
				const mode = value();
				if (!MODES.has(mode))
					throw new Error(`--permission-mode ${mode} is not a mode Claude has`);
				options.permissionMode = mode as SdkArgvOptions["permissionMode"];
				if (mode === "bypassPermissions")
					options.allowDangerouslySkipPermissions = true;
				continue;
			}
			case CLAUDE_SKIP_PERMISSIONS:
				options.permissionMode = "bypassPermissions";
				options.allowDangerouslySkipPermissions = true;
				continue;
			case "--allow-dangerously-skip-permissions":
				options.allowDangerouslySkipPermissions = true;
				continue;
			case "--add-dir":
				directories.push(...values());
				continue;
			case "--settings":
				options.settings = value();
				continue;
			case "--allowedTools":
			case "--allowed-tools":
				options.allowedTools = [
					...(options.allowedTools ?? []),
					...values().flatMap(list),
				];
				continue;
			case "--disallowedTools":
			case "--disallowed-tools":
				options.disallowedTools = [
					...(options.disallowedTools ?? []),
					...values().flatMap(list),
				];
				continue;
			case "--tools":
				options.tools = values().flatMap(list);
				continue;
			case "--setting-sources": {
				const sources = list(value());
				for (const source of sources)
					if (!SOURCES.has(source))
						throw new Error(
							`--setting-sources ${source} is not a setting source Claude has`,
						);
				options.settingSources = sources as SdkArgvOptions["settingSources"];
				continue;
			}
			case "--strict-mcp-config":
				options.strictMcpConfig = true;
				continue;
			case "--no-session-persistence":
				options.persistSession = false;
				continue;
			case "--max-turns": {
				const turns = Number(value());
				if (!Number.isSafeInteger(turns) || turns < 1)
					throw new Error("--max-turns is given no number of turns");
				options.maxTurns = turns;
				continue;
			}
			case "--plugin-dir":
				plugins.push({ type: "local", path: value() });
				continue;
			case "--append-system-prompt":
				append = value();
				continue;
			case "--system-prompt":
				custom = value();
				continue;
			case "--include-partial-messages":
				options.includePartialMessages = true;
				continue;
			case "--forward-subagent-text":
				options.forwardSubagentText = true;
				continue;
		}
		if (!word.startsWith("-")) {
			throw new Error(
				`${JSON.stringify(word)} in the Agent's arguments is not a flag the Agent SDK backend can pass on`,
			);
		}
		const name = flag.replace(/^-+/u, "");
		if (equals !== -1) extra[name] = word.slice(equals + 1);
		else if (next !== undefined && !next.startsWith("-")) {
			extra[name] = next;
			at += 1;
		} else extra[name] = null;
	}
	if (directories.length > 0) options.additionalDirectories = directories;
	if (plugins.length > 0) options.plugins = plugins;
	options.systemPrompt =
		custom !== undefined
			? custom
			: {
					type: "preset",
					preset: "claude_code",
					...(append === undefined ? {} : { append }),
				};
	if (Object.keys(extra).length > 0) options.extraArgs = extra;
	return options;
}

/** What makes DevHub's Electron a Node, for the bridge alone. */
export const AS_NODE = "ELECTRON_RUN_AS_NODE";

/**
 * Variables never handed on to the SDK's Claude Code from the Agent's own
 * environment. DevHub sets none of them anywhere; one inherited (DevHub run
 * from inside another Claude Code, say) is not passed on either:
 *
 * - how a Claude Code process is identified: those are the SDK's own
 *   business, set by it if at all;
 * - credentials: the SDK backend bills the API key it is given, and nothing
 *   else may decide that;
 * - `ELECTRON_RUN_AS_NODE`, which only makes the bridge a Node.
 */
export const NOT_PASSED_ON: readonly string[] = [
	"CLAUDE_CODE_ENTRYPOINT",
	"CLAUDE_AGENT_SDK_VERSION",
	"CLAUDECODE",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"CLAUDE_CODE_OAUTH_TOKEN",
	AS_NODE,
];

/**
 * The SDK's `env` option: the Agent's environment (its PATH with the `devhub`
 * command, `DEVHUB_ORIGIN`, `DEVHUB_CONTEXT`, its shell) less `NOT_PASSED_ON`,
 * and the API key as the documented `ANTHROPIC_API_KEY`. The one place the key
 * is put anywhere.
 */
export function sdkEnvironment(
	inherited: Readonly<Record<string, string | undefined>>,
	apiKey: string,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(inherited))
		if (value !== undefined && !NOT_PASSED_ON.includes(name)) env[name] = value;
	env.ANTHROPIC_API_KEY = apiKey;
	return env;
}

/** The bridge flag before where the API key is (`sdkBridgeMain.ts`). */
export const KEY_FLAG = "--devhub-api-key";

/** The bridge flag before the Claude CLI it runs in its place without a key. */
export const CLI_FLAG = "--devhub-cli";

/** The bridge flag before the file it writes when it fell back to the CLI. */
export const FALLBACK_FLAG = "--devhub-fallback";

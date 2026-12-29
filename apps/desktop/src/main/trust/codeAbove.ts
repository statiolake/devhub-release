/**
 * The folders above the one a GUI Agent starts in whose files its CLI loads
 * too and that name code: what `folderTrust.ts` asks about beside the folder
 * itself, each by name with what it would run. A file that names no code (a
 * prompt, a rule, a model's name) is no question. The MCP servers named above
 * are asked about one by one, as any other (`mcpServers.ts`).
 *
 * What each CLI loads from above (`docs/agent-gui.md`, "Folders above"):
 *
 * - **Claude** (2.1.357) lists the commands, skills, agents and workflows of
 *   `.claude` in every folder up to the one with a `.git`, and up to the home
 *   folder, or `/`, where there is none. The settings, and so the hooks, are
 *   the folder's own alone.
 * - **opencode** (1.19.6) loads `opencode.json(c)` and `.opencode` as it does
 *   for its servers, so the same folders are looked in, and the skills
 *   of `.claude` and `.agents` there.
 * - **Codex** loads a layer above only with the repository's top told as
 *   trusted, which it is only once that is (`FolderTrust.#projectRoot`). The
 *   skills of `.agents` above it loads without; they are text alone.
 * - **Cursor**: nothing it documents.
 *
 * The home folder's own `.claude`, `.opencode` and `.agents` are the person's,
 * not a project's.
 */

import type { GuiAgentKind } from "../../model/agentProfile.js";
import { isRecord, stringsIn, listIn } from "../../model/record.js";
import { maskedCommandLine } from "./mcpIdentity.js";
import { OPENCODE_CONFIGS, opencodeConfigIn } from "./mcpServers.js";
import type {
	CODE_DIRECTORIES,
	ProjectFile,
	ProjectLook,
} from "./projectFiles.js";
import { joinPath } from "../../model/pathNames.js";

/** A program opencode starts by a name in its configuration, which can be turned off by it. */
export interface NamedProgram {
	readonly section: "formatter" | "lsp";
	readonly name: string;
}

/** One thing a file above names that runs. */
export interface RunAbove {
	/** What kind of thing it is, for a person. */
	readonly what: string;
	/** The file that names it: absolute. */
	readonly file: string;
	/** What runs, in a line; absent: the file itself. */
	readonly runs?: string;
	/** How its CLI is told to start without it; absent: it cannot be. */
	readonly off?: NamedProgram;
}

/** A folder above whose files name code. */
export interface CodeAbove {
	/** Real (symlinks resolved), absolute. */
	readonly folder: string;
	/** One at least. */
	readonly runs: readonly RunAbove[];
}

/** What a file of one of a folder's directories is, by the directory (`ProjectFile.place`). */
interface Kind {
	readonly what: string;
	/** What of its text runs; absent: the file is code. */
	readonly runs?: (text: string) => readonly string[];
	/** Which of the directory's files are loaded, by their path below it; absent: all found. */
	readonly loaded?: RegExp;
}

const SCRIPT_HERE = /^[^/]+\.(ts|js)$/u;
const PLUGIN: Kind = { what: "プラグイン", loaded: SCRIPT_HERE };
const TOOL: Kind = { what: "ツール", loaded: SCRIPT_HERE };
const COMMAND: Kind = { what: "コマンド", runs: shellIn };
// A skill of opencode's is a command too (`/name`), and its text is run
// through as one.
const SKILL: Kind = { what: "スキル", runs: shellIn };

/** One for each directory looked in (`CODE_DIRECTORIES`): none is read and not judged. */
const KINDS: {
	readonly [Cli in keyof typeof CODE_DIRECTORIES]: Readonly<
		Record<keyof (typeof CODE_DIRECTORIES)[Cli], Kind>
	>;
} = {
	claude: {
		".claude/commands": { what: "コマンド", runs: runsInClaudeText },
		".claude/agents": { what: "サブエージェント", runs: runsInClaudeText },
		".claude/skills": { what: "スキル", runs: runsInClaudeText },
		".claude/workflows": {
			what: "ワークフロー",
			loaded: /\.[cm]?[jt]s$/u,
		},
	},
	opencode: {
		".opencode/plugin": PLUGIN,
		".opencode/plugins": PLUGIN,
		".opencode/tool": TOOL,
		".opencode/tools": TOOL,
		".opencode/command": COMMAND,
		".opencode/commands": COMMAND,
		".opencode/skill": SKILL,
		".opencode/skills": SKILL,
		".claude/skills": SKILL,
		".agents/skills": SKILL,
	},
};

/** The shell commands a command's text runs as it is given: `` !`…` ``. */
function shellIn(text: string): readonly string[] {
	return [...text.matchAll(/!`([^`]+)`/gu)].map(([, command]) =>
		shellLine(command!),
	);
}

/** A piece of shell as a question shows it: on one line, nothing secret in it. */
function shellLine(script: string): string {
	return maskedCommandLine(script.trim().split(/\s+/u));
}

/** What a Markdown file of Claude's runs: its shell commands, and what its frontmatter declares. */
function runsInClaudeText(text: string): readonly string[] {
	const fenced = [
		...text.matchAll(/^[ \t]*```!([\s\S]*?)(?:```|$(?![\s\S]))/gmu),
	];
	const front = /^\uFEFF?\s*---[ \t]*\r?\n([\s\S]*?)(?:\n---|$)/u.exec(text);
	const declared = front?.[1] ?? "";
	// Told by their keys in any way YAML writes one, never by parsing it: what
	// DevHub's parser would refuse Claude's may take.
	const keys = ["hooks", "mcpServers"].filter((key) =>
		new RegExp(`\\b${key}["']?\\s*:`, "u").test(declared),
	);
	const escaped = /"[^"\n]*\\[^"\n]*"\s*:/u.test(declared);
	return [
		...shellIn(text),
		...fenced.map(([, script]) => shellLine(script!)),
		...keys,
		...(escaped && keys.length === 0 ? ["フロントマターの読めない項目"] : []),
	];
}

/** The providers' packages opencode has in itself, or takes from their maker by name. */
const OWN_PROVIDER =
	/^(@ai-sdk\/[a-z0-9-]+(\/[a-z0-9-]+)*|@openrouter\/ai-sdk-provider|ai-gateway-provider|merge-gateway-ai-sdk-provider|venice-ai-sdk-provider)$/u;

function entriesOf(
	value: unknown,
): readonly (readonly [string, Record<string, unknown>])[] {
	return isRecord(value)
		? Object.entries(value).filter(
				(entry): entry is [string, Record<string, unknown>] =>
					isRecord(entry[1]),
			)
		: [];
}

/** What opencode 1.19.6 knows in each part of its configuration that is read below (its own schema). */
const KNOWN = {
	config: new Set(
		"$schema shell logLevel server command skills references reference watcher snapshot plugin share autoshare autoupdate disabled_providers enabled_providers model small_model default_agent subagent_depth username mode agent provider mcp formatter lsp instructions layout permission tools attachment enterprise tool_output compaction experimental theme keybinds tui".split(
			" ",
		),
	),
	experimental: new Set(
		"disable_paste_summary batch_tool openTelemetry primary_tools continue_loop_on_deny mcp_timeout policies".split(
			" ",
		),
	),
	skills: new Set(["paths", "urls"]),
	formatter: new Set(["disabled", "command", "environment", "extensions"]),
	lsp: new Set(["disabled", "command", "env", "extensions", "initialization"]),
	command: new Set([
		"template",
		"description",
		"agent",
		"model",
		"variant",
		"subtask",
	]),
} as const;

/** The keys of `config` DevHub does not know: what they do, a person has to say. */
function unknownKeys(config: Record<string, unknown>): readonly string[] {
	const of = (known: ReadonlySet<string>, value: unknown, at: string) =>
		isRecord(value)
			? Object.keys(value)
					.filter((key) => !known.has(key))
					.map((key) => `${at}${key}`)
			: [];
	return [
		...of(KNOWN.config, config, ""),
		...of(KNOWN.experimental, config["experimental"], "experimental."),
		...of(KNOWN.skills, config["skills"], "skills."),
		...(["formatter", "lsp", "command"] as const).flatMap((section) =>
			entriesOf(config[section]).flatMap(([name, entry]) =>
				of(KNOWN[section], entry, `${section}.${name}.`),
			),
		),
	];
}

/** What an `opencode.json(c)` names that runs, but its MCP servers, and what DevHub cannot tell of. */
export function runsInOpencodeConfig(
	file: string,
	config: Record<string, unknown>,
): readonly RunAbove[] {
	const out: RunAbove[] = [];
	const add = (what: string, runs: string, off?: NamedProgram): void => {
		out.push({ what, file, runs, ...(off === undefined ? {} : { off }) });
	};
	if (typeof config["shell"] === "string")
		add("シェル", maskedCommandLine([config["shell"]]));
	const plugins = config["plugin"];
	for (const each of listIn(plugins)) {
		const spec: unknown = Array.isArray(each) ? each[0] : each;
		if (typeof spec === "string") add("プラグイン", maskedCommandLine([spec]));
	}
	for (const [section, what, variables] of [
		["formatter", "フォーマッター", "environment"],
		["lsp", "言語サーバー", "env"],
	] as const)
		for (const [name, entry] of entriesOf(config[section])) {
			if (entry["disabled"] === true) continue;
			const command = stringsIn(entry["command"]);
			// A variable given to a program opencode knows decides what that loads.
			const given = isRecord(entry[variables])
				? Object.keys(entry[variables])
				: [];
			if (command.length === 0 && given.length === 0) continue;
			add(
				what,
				[
					`${name}:`,
					...(command.length === 0 ? [] : [maskedCommandLine(command)]),
					...(given.length === 0 ? [] : [`（環境変数 ${given.join("、")}）`]),
				].join(" "),
				{ section, name },
			);
		}
	for (const [name, entry] of entriesOf(config["command"]))
		if (typeof entry["template"] === "string")
			for (const each of shellIn(entry["template"]))
				add("コマンド", `/${name}: ${each}`);
	for (const [name, entry] of entriesOf(config["provider"])) {
		const packages = [
			entry["npm"],
			...entriesOf(entry["models"]).map(([, model]) =>
				isRecord(model["provider"]) ? model["provider"]["npm"] : undefined,
			),
		];
		for (const spec of new Set(packages))
			if (typeof spec === "string" && !OWN_PROVIDER.test(spec))
				add("プロバイダー", `${name}: ${maskedCommandLine([spec])}`);
	}
	// Skills from elsewhere, whose shell commands this file does not say.
	const skills = config["skills"];
	if (isRecord(skills))
		for (const from of [
			...stringsIn(skills["paths"]),
			...stringsIn(skills["urls"]),
		])
			add("スキルの取得先", maskedCommandLine([from]));
	const unknown = unknownKeys(config);
	if (unknown.length > 0) add("DevHub が知らない項目", unknown.join("、"));
	return out;
}

const CONFIGS: ReadonlySet<string> = new Set(OPENCODE_CONFIGS);

/** What `found`, a file of a folder above, runs. */
function runsOf(
	cli: GuiAgentKind,
	{ folder, place, file, text }: ProjectFile,
	home: string | undefined,
): readonly RunAbove[] {
	if (cli === "opencode" && CONFIGS.has(place))
		return text === undefined ||
			(folder === home && place.startsWith(".opencode/"))
			? []
			: runsInOpencodeConfig(file, opencodeConfigIn(file, text));
	const kinds: Partial<Record<GuiAgentKind, Readonly<Record<string, Kind>>>> =
		KINDS;
	const kind = kinds[cli]?.[place];
	if (kind === undefined) return [];
	const { what, runs, loaded } = kind;
	const root = `${joinPath(folder, place)}/`;
	if (loaded?.test(file.slice(root.length)) === false) return [];
	return runs === undefined
		? [{ what, file }]
		: runs(text ?? "").map((each) => ({ what, file, runs: each }));
}

/**
 * The folders above `folder` whose files `cli` loads for a start in it
 * (`look`) and that name code, nearest first.
 */
export function codeAbove(
	cli: GuiAgentKind,
	folder: string,
	{ files, home }: ProjectLook,
): readonly CodeAbove[] {
	const above = new Map<string, RunAbove[]>();
	for (const each of files) {
		if (each.folder === folder) continue;
		const runs = runsOf(cli, each, home);
		if (runs.length === 0) continue;
		above.set(each.folder, [...(above.get(each.folder) ?? []), ...runs]);
	}
	return [...above].map(([at, runs]) => ({ folder: at, runs }));
}

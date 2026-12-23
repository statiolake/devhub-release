/**
 * What each `devhub --tell` line asks, made its command: the rules between
 * a verb's arguments, and what they make together. What the verb takes is
 * its card's (`model/verbCards.ts`), and a verb whose arguments, by name,
 * are its command is not here.
 */

import type { CommandOf } from "./call.js";
import type { DevhubLinkKind } from "../../../model/devhubLink.js";
import type { ScreenJudgement } from "../../../model/screening.js";
import { escalationRef } from "../../../model/raised.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import { intervalRefused } from "../../../model/agentLoop.js";
import { parseInterval } from "../../../model/interval.js";
import {
	askedKind,
	ESCALATION_KINDS,
	problemsText,
	STEP_OR_EVENT,
	suppressRefusal,
} from "../../../model/escalationKinds.js";
import { metaKeyProblem, metaValueProblem } from "../../../model/agentMeta.js";
import { NO_VISUAL_FLAG } from "../../../model/escalationVisuals.js";
import type { PriorityPlace } from "../../../model/priority.js";
import {
	readPaneArgs,
	readsOnly,
	type PaneCommandName,
} from "../../../model/paneCommands.js";
import { askHow, RAISE_NEW } from "../../../model/ruleCards.js";
import type { TaskRole } from "../../../model/taskAgents.js";
import {
	typedAgentName,
	count,
	typedEscalationId,
	nodeRefs,
	oneOf,
	positional,
	splitLink,
	typedTaskId,
} from "../../../model/tellArguments.js";
import {
	DEFAULT_AGENT_WAIT_SECONDS,
	formOf,
	CPU_PROFILE_DEFAULT_SECONDS,
	CPU_PROFILE_MAX_SECONDS,
	type CardedVerb,
	type DeclaredCard,
} from "../../../model/verbCards.js";
import {
	TOKEN_GROUPINGS,
	type TokenGrouping,
} from "../../../ipc/tokenUsage.js";
import { END_OF_OPTIONS } from "../../../model/argumentWords.js";
import type { TellCommand } from "./command.js";
import {
	optionNotHere,
	leftOverWords,
	missingWords,
	TellLine,
	type ByName,
	type Flagged,
} from "./line.js";
import { parseSince, parseUntil } from "./tokens.js";
import { Refusal } from "../../../model/refusal.js";
import { isEnvironmentName } from "../../../model/agentProfile.js";

/** `--primary` / `--secondary`: the role, or undefined when neither is given. */
function roleFlag(
	line: Flagged<"primary" | "secondary">,
): TaskRole | undefined {
	const primary = line.has("primary");
	const secondary = line.has("secondary");
	if (primary && secondary)
		throw new Refusal(
			"--primary と --secondary は一緒に使えません (タスクの主担当は 1 体で、ほかは副担当)。どちらかにしてください。",
		);
	return primary ? "primary" : secondary ? "secondary" : undefined;
}

/**
 * `--primary` / `--secondary` beside `--task` (`agent new`): required with
 * it, refused without it — never chosen for the caller.
 */
function roleOnTask(
	line: Flagged<"primary" | "secondary" | "task">,
	verb: string,
): TaskRole | undefined {
	const role = roleFlag(line);
	if (line.has("task") && role === undefined)
		throw new Refusal(
			`${verb} --task には --primary か --secondary を付けてください: --primary は主担当にし (イベントとマスターの言葉が届く。前の主担当は副担当として残る)、--secondary は主担当の横に付けます (並行の検証役など)。`,
		);
	if (!line.has("task") && role !== undefined)
		throw new Refusal(
			`--primary / --secondary はタスクでのエージェントの役割です。--task <t> を一緒に付けるか、外してください。`,
		);
	return role;
}

/**
 * `--managed` / `--unmanaged`: true, false, or undefined when neither is
 * given. An agent on a task is the orchestrator's (nothing takes one out
 * again), so `--unmanaged --task` is refused at the entry.
 */
function managedOnTask(
	line: Flagged<"managed" | "unmanaged" | "task">,
): boolean | undefined {
	const managed = line.has("managed");
	const unmanaged = line.has("unmanaged");
	if (managed && unmanaged)
		throw new Refusal(
			"--managed と --unmanaged は一緒に使えません。どちらかにしてください。",
		);
	if (unmanaged && line.has("task"))
		throw new Refusal(
			"--unmanaged と --task は一緒に使えません。タスクに付けるなら --managed、マスターのものにするなら --task を外してください。",
		);
	return managed ? true : unmanaged ? false : undefined;
}

/**
 * `[set KEY VALUE... | unset KEY]`, as `agent meta` and `session meta` read
 * it: the value may be several words.
 */
function metaChange(
	op: "set" | "unset",
	key: string | undefined,
	words: readonly string[],
):
	| { readonly op: "set"; readonly key: string; readonly value: string }
	| { readonly op: "unset"; readonly key: string } {
	if (key === undefined) throw new Refusal(missingWords("KEY"));
	const keyProblem = metaKeyProblem(key);
	if (keyProblem !== undefined) throw new Refusal(keyProblem);
	if (op === "unset") {
		if (words.length > 0) throw new Refusal(leftOverWords(words[0]!));
		return { op, key };
	}
	if (words.length === 0) throw new Refusal(missingWords("VALUE"));
	const value = words.join(" ");
	const valueProblem = metaValueProblem(value);
	if (valueProblem !== undefined) throw new Refusal(valueProblem);
	return { op, key, value };
}

/** What `agent loop` takes in the place of an Agent's name, for the asker's own. */
const LOOP_ACTIONS: ReadonlySet<string> = new Set([
	"pause",
	"resume",
	"stop",
	"next",
]);

/**
 * The leader's verdict on what an Agent reported, as `escalation screen` and
 * `trouble screen` take it. `spelled`: the verb with the number; `what`: what
 * is judged, in the refusals.
 */
function judged(
	spelled: string,
	what: string,
	{
		verdict,
		reason,
		text,
	}: {
		readonly verdict: string;
		readonly reason: string | undefined;
		readonly text: string | undefined;
	},
): ScreenJudgement {
	const answer = `${spelled} answer --text "<メンバーへの言葉>" --reason "<理由>"`;
	const release = `${spelled} release --reason "<理由>"`;
	if (verdict !== "answer" && verdict !== "release")
		throw new Refusal(
			`${what}には判定を付けてください: ${answer} か ${release}。`,
		);
	if (reason === undefined || reason.trim() === "")
		throw new Refusal(
			`--reason "<理由>" を付けてください: ${what}の内容から、なぜこの判定かを書きます。`,
		);
	if (verdict === "release") {
		if (text !== undefined)
			throw new Refusal(
				"--text は answer にだけ付けます。release には --reason を付けてください。",
			);
		return { verdict, reason: reason.trim() };
	}
	if (text === undefined || text.trim() === "")
		throw new Refusal(
			'answer には --text "<メンバーへの言葉>" を付けてください: メンバーがすることで、あなたの指示として送ります。',
		);
	return { verdict, reason: reason.trim(), text };
}

/** A priority, or a place just before or after a task: one at most. */
function priorityPlace(
	line: TellLine<Takes<"task-new">>,
): PriorityPlace | undefined {
	const names = ["priority", "priority-before", "priority-after"] as const;
	if (names.filter((name) => line.has(name)).length > 1)
		throw new Refusal(
			`${names.map((name) => `--${name}`).join(", ")}: どれか 1 つにしてください。`,
		);
	const value = line.value("priority");
	const before = line.value("priority-before");
	const after = line.value("priority-after");
	return value !== undefined
		? { value }
		: before !== undefined
			? { before }
			: after !== undefined
				? { after }
				: undefined;
}

/** What `link` makes a link to. */
const LINK_TARGET_KINDS: readonly DevhubLinkKind[] = [
	"agent",
	"workspace",
	"file",
	"task",
	"escalation",
	"orchestrator",
	"session",
];

/** Which skill each of `skill`'s flags prints. */
const SKILLS = {
	orchestrator: { orchestrator: true },
	config: { config: true },
	member: { name: "devhub-member" },
	terminal: { name: "devhub-terminal" },
	browser: { name: "devhub-browser" },
} as const;
const SKILL_FLAGS = Object.keys(SKILLS) as (keyof typeof SKILLS)[];

/** What a verb's card says it takes. */
type Takes<V extends DeclaredVerb> = DeclaredCard<V>["takes"];
export type DeclaredVerb = {
	[V in CardedVerb]: DeclaredCard<V> extends { readonly takes: unknown }
		? V
		: never;
}[CardedVerb];

/**
 * The verbs whose arguments, by name, are their command, each a field of
 * it: of their line nothing need be written but their card.
 */
type Plain = {
	[V in DeclaredVerb]: keyof ByName<Takes<V>> extends keyof CommandOf<V>
		? { readonly verb: V } & ByName<Takes<V>> extends CommandOf<V>
			? V
			: never
		: never;
}[DeclaredVerb];

/** A verb's line, made its command. */
type LineOf<V extends DeclaredVerb> = (line: TellLine<Takes<V>>) => TellCommand;

/**
 * What the lines of the other verbs are: the rules between their arguments,
 * and what these make together. A verb that is not `Plain` has one, which
 * the compiler holds it to; a `Plain` one has one where its arguments bind
 * each other.
 */
export const LINES: {
	readonly [V in Exclude<DeclaredVerb, Plain>]: LineOf<V>;
} & { readonly [V in Plain]?: LineOf<V> } = {
	// Whatever else is asked: help.
	help: () => ({ verb: "help" }),
	skill: (line) => {
		const given = SKILL_FLAGS.filter((name) => line.has(name));
		if (given.length > 1)
			throw new Refusal(
				`${SKILL_FLAGS.map((name) => `--${name}`).join(", ")} のどれか 1 つを付けてください。`,
			);
		return {
			verb: "skill",
			...(given[0] === undefined ? {} : SKILLS[given[0]]),
		};
	},
	"settings-check": (line) => {
		const given = line.byName();
		if (given.as !== undefined && given.file === undefined)
			throw new Refusal(
				"settings check --as は --file がどのファイルかを言うものです。--file も付けてください。",
			);
		if (given.file !== undefined && given.workspace !== undefined)
			throw new Refusal(
				"settings check には --file か --workspace のどちらか一方を付けてください (--file はそのファイルだけを読みます)。",
			);
		return { verb: "settings-check", ...given };
	},
	"workspace-open": (line) => {
		const given = line.byName();
		if (given.worktreeName !== undefined && given.worktree === undefined)
			throw new Refusal(
				"--worktree-name は --worktree <branch> のフォルダ名です。ブランチも付けてください。",
			);
		return { verb: "workspace-open", ...given };
	},
	"agent-new": (line) => ({
		verb: "agent-new",
		...defined({
			workspace: line.value("workspace"),
			profile: line.value("profile"),
			name: line.value("name"),
			prompt: line.value("prompt"),
			meta: line.value("meta"),
			managed: managedOnTask(line),
			task: line.value("task"),
			role: roleOnTask(line, "agent new"),
			model: line.value("model"),
			branch: line.value("branch"),
			worktreeName: line.value("worktree-name"),
		}),
	}),
	"agent-rename": (line) => {
		const agent = line.value("agent")!;
		const words = line.rest("name");
		if (line.has("clear")) {
			if (words.length > 0) throw new Refusal(leftOverWords(words[0]!));
			return { verb: "agent-rename", agent };
		}
		// The words are the name; one shaped as an option goes after `--`.
		const name = words.join(" ").trim();
		if (name.length === 0)
			throw new Refusal(
				"<name> を付けてください (DevHub の表示名に戻すなら --clear)。",
			);
		return { verb: "agent-rename", agent, name: typedAgentName(name) };
	},
	"agent-meta": (line) => {
		const agent = line.value("agent")!;
		const op = line.value("op");
		if (op === undefined) return { verb: "agent-meta-show", agent };
		if (op !== "set" && op !== "unset")
			throw new Refusal(
				"agent meta のあとには <agent>、<agent> set KEY VALUE、<agent> unset KEY のどれかを付けてください。",
			);
		return {
			verb: "agent-meta",
			agent,
			...metaChange(op, line.value("key"), line.rest("value")),
		};
	},
	"agent-read": (line) => {
		if (
			line.has("entry") &&
			(line.has("last") || line.has("since") || line.has("full"))
		)
			throw new Refusal(
				"--entry は 1 つの項目の全体を読むので、--last、--since、--full は付けられません。",
			);
		return { verb: "agent-read", ...line.byName() };
	},
	"agent-goal": (line) => {
		const form = formOf("agent-goal");
		const agent = line.value("agent");
		const [action, extra] = line.rest("action");
		if (agent === undefined)
			throw new Refusal(`<agent> を付けてください: ${form}`);
		if (extra !== undefined)
			throw new Refusal(
				`${JSON.stringify(extra)} は余分です。目標は --text で渡してください: ${form}`,
			);
		const text = line.value("text");
		if (action !== undefined) {
			if (action !== "pause" && action !== "resume" && action !== "clear")
				throw new Refusal(
					`${JSON.stringify(action)} は分かりません。目標は --text で渡してください: ${form}`,
				);
			if (text !== undefined || line.has("budget"))
				throw new Refusal(
					`${action} には --text も --budget も付けられません。`,
				);
			return { verb: "agent-goal", agent, action };
		}
		if (text === undefined)
			throw new Refusal(`--text に目標を付けてください: ${form}`);
		return {
			verb: "agent-goal",
			agent,
			action: "set",
			text,
			...defined({ budget: line.value("budget") }),
		};
	},
	"agent-loop": (line) => {
		const form = formOf("agent-loop");
		const interval = (text: string): number => {
			const ms = parseInterval(text);
			if (ms === undefined) throw new Refusal(intervalRefused(text));
			return ms;
		};
		const first = line.value("agent");
		const own = first !== undefined && LOOP_ACTIONS.has(first);
		const [action, ...extra] = [
			...(own ? [first] : []),
			...line.rest("action"),
		];
		const agent = defined({ agent: own ? undefined : first });
		const text = line.value("text");
		const every = line.value("every");
		if (action === undefined) {
			if (text === undefined)
				throw new Refusal(`--text に繰り返す指示を付けてください: ${form}`);
			return {
				verb: "agent-loop",
				...agent,
				action: "set",
				text,
				...defined({
					every: every === undefined ? undefined : interval(every),
					times: line.value("times"),
				}),
			};
		}
		if (!LOOP_ACTIONS.has(action))
			throw new Refusal(
				`${JSON.stringify(action)} は分かりません。指示は --text で渡してください: ${form}`,
			);
		if (text !== undefined || every !== undefined || line.has("times"))
			throw new Refusal(
				`${action} には --text、--every、--times を付けられません: ${form}`,
			);
		if (action === "next") {
			const [after, more] = extra;
			if (after === undefined || more !== undefined)
				throw new Refusal(
					`next には次に来るまでの間隔を 1 つ続けてください (例: devhub --tell agent loop next 20m): ${form}`,
				);
			return { verb: "agent-loop", ...agent, action, every: interval(after) };
		}
		if (extra.length > 0)
			throw new Refusal(`${JSON.stringify(extra[0])} は余分です: ${form}`);
		return {
			verb: "agent-loop",
			...agent,
			action: action as "pause" | "resume" | "stop",
		};
	},
	// Its words are read in order: an --option or --text belongs to the --q
	// before it.
	"agent-answer": (line) => {
		const [agent, request, ...words] = line.words;
		if (words.includes("--allow") || words.includes("--deny"))
			throw new Refusal(
				"--allow と --deny はオプションではありません。許可の確認には選択肢の番号 (--option <n>、agent requests の番号) で答え、答えるのはマスターの答えを渡すリーダーだけです。",
			);
		if (agent === undefined || request === undefined)
			throw new Refusal(
				missingWords(...(agent === undefined ? ["<agent>"] : []), "<request>"),
			);
		// Read in order: an --option or --text belongs to the --q before it.
		const loose: { options: number[]; text?: string } = { options: [] };
		const parts: { question: string; options: number[]; text?: string }[] = [];
		for (let index = 0; index < words.length; index += 1) {
			const word = words[index]!;
			const equals = word.indexOf("=");
			const name =
				word.startsWith("--") && equals > 2 ? word.slice(0, equals) : word;
			if (name !== "--q" && name !== "--option" && name !== "--text")
				throw new Refusal(optionNotHere(word));
			const value =
				equals > 2 && word.startsWith("--")
					? word.slice(equals + 1)
					: words[++index];
			if (value === undefined)
				throw new Refusal(`${name} に値を渡してください。`);
			const into = parts.at(-1) ?? loose;
			if (name === "--q") {
				if (
					parts.length === 0 &&
					(loose.options.length > 0 || loose.text !== undefined)
				)
					throw new Refusal(
						"--q を使うときは、--option と --text をそれぞれの質問の --q の後に置いてください。",
					);
				parts.push({ question: value, options: [] });
			} else if (name === "--option") {
				into.options.push(count(1, 100)(value, "--option"));
			} else {
				if (into.text !== undefined)
					throw new Refusal(
						parts.length === 0
							? "--text が 2 回以上あります。1 回にしてください。"
							: `--q ${parts.at(-1)!.question} に --text が 2 回以上あります。1 回にしてください。`,
					);
				into.text = value;
			}
		}
		if (parts.length > 0) {
			for (const part of parts)
				if (part.options.length === 0 && part.text === undefined)
					throw new Refusal(
						`--q ${part.question} の後に --option <n> か --text <t> を付けてください。`,
					);
			return {
				verb: "agent-answer",
				agent,
				request,
				options: [],
				questions: parts.map((part) => ({
					question: part.question,
					options: part.options,
					...(part.text === undefined ? {} : { text: part.text }),
				})),
			};
		}
		if (loose.options.length === 0 && loose.text === undefined)
			throw new Refusal(
				"agent answer には --option <n> か --text <t> を付けてください (または各質問の前に --q <question>)。",
			);
		return {
			verb: "agent-answer",
			agent,
			request,
			options: loose.options,
			...(loose.text === undefined ? {} : { text: loose.text }),
		};
	},
	"agent-wait": (line) => {
		const until = line.value("until") ?? "any";
		const timeoutSeconds = line.value("timeout") ?? DEFAULT_AGENT_WAIT_SECONDS;
		const any = line.has("any");
		const all = line.has("all");
		if (any && all)
			throw new Refusal(
				"--any と --all は一緒に使えません。どちらかにしてください。",
			);
		const workspace = line.value("workspace");
		const agents = line.rest("agents");
		if (any || all)
			return {
				verb: "agent-wait-many",
				mode: any ? "any" : "all",
				agents,
				until,
				timeoutSeconds,
				...defined({ workspace }),
			};
		if (workspace !== undefined)
			throw new Refusal(
				"--workspace は --any か --all と一緒に使ってください。",
			);
		const [agent, extra] = agents;
		if (agent === undefined) throw new Refusal(missingWords("<agent>"));
		if (extra !== undefined) throw new Refusal(leftOverWords(extra));
		return { verb: "agent-wait", agent, until, timeoutSeconds };
	},
	"session-list": (line) => {
		if (line.value("workspace") !== undefined && line.has("all"))
			throw new Refusal(
				"--workspace と --all は別の場所を指します。どちらかにしてください。",
			);
		return { verb: "session-list", ...line.byName() };
	},
	// The flags come before `set`/`unset`, after which every word is the key
	// and the value, as `agent meta` reads them.
	"session-meta": (line) => {
		const at = line.words.findIndex(
			(word) => word === "set" || word === "unset",
		);
		if (at < 0) return { verb: "session-meta", op: "list", ...line.byName() };
		const given = line.of(line.words.slice(0, at)).byName();
		const change = new TellLine(
			{
				positionals: [
					positional("key", { optional: true }),
					positional("value", { optional: true, many: true }),
				],
			},
			line.words.slice(at + 1),
		);
		return {
			verb: "session-meta",
			...given,
			...metaChange(
				line.words[at] as "set" | "unset",
				change.value("key"),
				change.rest("value"),
			),
		};
	},
	"issue-assign": (line) => {
		const url = line.value("url")!;
		if (line.has("root") && line.has("worktree"))
			throw new Refusal(
				"--root と --worktree は一緒に使えません。どちらかにしてください。",
			);
		return {
			verb: "issue-assign",
			url,
			place: line.has("root") ? "root" : "worktree",
			editorOnly: line.has("editor-only"),
			...(line.has("offline") ? { offline: true } : {}),
			...defined({
				repo: line.value("repo"),
				workspace: line.value("workspace"),
				branch: line.value("branch"),
				worktreeName: line.value("worktree-name"),
				profile: line.value("profile"),
				action: line.value("action"),
				prompt: line.value("prompt"),
				meta: line.value("meta"),
				name: line.value("name"),
				managed: managedOnTask(line),
				task: line.value("task"),
				role: roleOnTask(line, "issue assign"),
				model: line.value("model"),
			}),
		};
	},
	// Checked here against the declarations, so a line that names nothing
	// sound is a usage error (exit 2), and carried as its words, which the
	// app reads again where it runs them.
	pane: (line) => paneLine("pane", line.words),
	term: (line) => paneLine("term", line.words),
	"browser-wait-for": (line) => {
		const given = line.byName();
		if (
			given.time === undefined &&
			given.text === undefined &&
			given.textGone === undefined &&
			!given.load &&
			!given.handedBack
		)
			throw new Refusal(
				"wait-for には --time、--text、--text-gone、--load、--handed-back のどれかを付けてください。",
			);
		return { verb: "browser-wait-for", ...given };
	},
	"browser-handle-dialog": (line) => {
		const { dismiss, ...given } = line.byName();
		if (given.accept === (dismiss === true))
			throw new Refusal(
				"handle-dialog には --accept か --dismiss のどちらか一方を付けてください。",
			);
		if (given.promptText !== undefined && !given.accept)
			throw new Refusal(
				"--prompt-text はダイアログに入れて受け入れる言葉です。--accept と一緒に付けてください (--dismiss は何も渡しません)。",
			);
		return { verb: "browser-handle-dialog", ...given };
	},
	"browser-fill-login": (line) => {
		const given = line.byName();
		if (
			given.otp &&
			(given.user !== undefined ||
				given.usernameRef !== undefined ||
				given.passwordRef !== undefined)
		)
			throw new Refusal(
				"--otp は直前に承認したログインのコードを入れるだけで、--user、--username-ref、--password-ref は取りません。",
			);
		return { verb: "browser-fill-login", ...given };
	},
	"secrets-logins-add": (line) => {
		const user = line.value("user");
		const origins = line.value("origin");
		if (origins === undefined || user === undefined)
			throw new Refusal(
				'logins add には --origin <オリジン> (1 つ以上) と --user <ID> を付け、パスワードを標準入力から渡してください: devhub --tell secrets logins add devhub://web/example-admin --origin https://console.example.test --user alice@example.test --hint "管理者のテスト用 ID" < password.txt',
			);
		return {
			verb: "secrets-logins-add",
			ref: line.value("ref")!,
			origins,
			user,
			hints: line.value("hint") ?? [],
		};
	},
	"secrets-logins-edit": (line) => {
		const origins = line.value("origin");
		const user = line.value("user");
		const hints = line.value("hint");
		const clear = line.has("no-hints");
		const password = line.has("password");
		if (clear && hints !== undefined)
			throw new Refusal(
				"--no-hints (ヒントを消す) と --hint は一緒に付けられません。",
			);
		if (
			origins === undefined &&
			user === undefined &&
			hints === undefined &&
			!clear &&
			!password
		)
			throw new Refusal(
				"logins edit には変えるものを付けてください: --origin (並べたものに置き換える)、--user、--hint (並べたものに置き換える)、--no-hints、--password (新しいパスワードを標準入力から)。",
			);
		return {
			verb: "secrets-logins-edit",
			ref: line.value("ref")!,
			...defined({ origins, user, hints: clear ? [] : hints }),
			password,
		};
	},
	"secrets-approve": (line) => {
		const { request, ...user } = line.byName();
		if (request !== undefined)
			return { verb: "secrets-approve", request, ...user };
		if (user.user !== undefined)
			throw new Refusal(
				"--user は承認する頼み (<request>) と一緒に付けてください: secrets approve q1 --user alice@example.test。",
			);
		return { verb: "secrets-approve-waiting" };
	},
	"agent-access": (line) => {
		const { agent, set, settings } = line.byName();
		// Back to the settings may give one that was taken.
		if (settings === true || set.some((one) => one.on))
			return { verb: "agent-access", agent, set, ...defined({ settings }) };
		return set.length === 0
			? { verb: "agent-access-show", agent }
			: { verb: "agent-access-take", agent, set };
	},
	// Everything after `--` is the program's, word for word; the references
	// are checked against `[secrets] for_agents` by main, where the settings
	// are.
	"secrets-exec": (line) => {
		const end = line.words.indexOf(END_OF_OPTIONS);
		if (end < 0)
			throw new Refusal(
				`secrets exec では、実行するプログラムを -- のあとに書いてください: ${formOf("secrets-exec")}。例: devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/`,
			);
		const given = line.of(line.words.slice(0, end));
		const [early] = given.rest("argv");
		if (early !== undefined)
			throw new Refusal(
				`${JSON.stringify(early)} は -- の前には書けません。プログラムとその引数は -- のあとに書いてください: ${formOf("secrets-exec")}。`,
			);
		const argv = line.words.slice(end + 1);
		if (argv.length === 0 || argv[0] === "")
			throw new Refusal(
				`-- のあとに実行するプログラムを書いてください: ${formOf("secrets-exec")}。`,
			);
		const env = (given.value("env") ?? []).map((word) => {
			const at = word.indexOf("=");
			const name = at < 0 ? "" : word.slice(0, at);
			const ref = at < 0 ? "" : word.slice(at + 1);
			if (!isEnvironmentName(name) || ref === "")
				throw new Refusal(
					`--env ${JSON.stringify(word)} は --env <VAR>=<参照> にしてください (VAR は英字か _ で始まる英数字と _、参照は [secrets] for_agents にあるもの。例: --env GITHUB_TOKEN=devhub://local/github-token)。`,
				);
			return { name, ref };
		});
		const names = env.map((one) => one.name);
		const twice = names.find((name, index) => names.indexOf(name) !== index);
		if (twice !== undefined)
			throw new Refusal(
				`--env の ${twice} が 2 回あります。1 つの変数には 1 つの参照にしてください。`,
			);
		const stdin = given.value("stdin");
		if (env.length === 0 && stdin === undefined)
			throw new Refusal(
				`secrets exec には、渡すシークレットを --env <VAR>=<参照> か --stdin <参照> で 1 つ以上付けてください: ${formOf("secrets-exec")}。シークレットの要らないプログラムは、secrets exec を使わずにそのまま実行してください。`,
			);
		return { verb: "secrets-exec", env, ...defined({ stdin }), argv };
	},
	// What ssh runs as its `SSH_ASKPASS` (through the program DevHub writes
	// for it), the prompt as ssh gave it.
	"secrets-askpass": (line) => {
		const end = line.words.indexOf(END_OF_OPTIONS);
		const given = line.of(end < 0 ? line.words : line.words.slice(0, end));
		const [prompt, ...more] = [
			...given.rest("prompt"),
			...(end < 0 ? [] : line.words.slice(end + 1)),
		];
		if (prompt === undefined || more.length > 0)
			throw new Refusal(
				"secrets askpass は ssh が SSH_ASKPASS として実行するもので、ssh の問いを 1 つ取ります: devhub --tell secrets askpass -- '<問い>'。エージェントの ssh には DevHub が設定済みなので、自分で実行する必要はありません。",
			);
		return { verb: "secrets-askpass", prompt };
	},
	"debug-cpu-profile": (line) => {
		const seconds = line.value("seconds");
		return {
			verb: "debug-cpu-profile",
			seconds:
				seconds === undefined
					? CPU_PROFILE_DEFAULT_SECONDS
					: count(1, CPU_PROFILE_MAX_SECONDS)(seconds, "cpu-profile"),
		};
	},
	// The first word says what the rest is: a target, named by its kind.
	link: (line) => {
		const [word, ...words] = line.words;
		const kind = LINK_TARGET_KINDS.find((one) => one === word);
		if (kind === undefined)
			throw new Refusal(
				`link にはリンク先を付けてください: ${LINK_TARGET_KINDS.join(", ")} (例: link agent a1b2c3d4、link file src/app.ts:12)。`,
			);
		if (kind === "orchestrator")
			return { verb: "link", kind, ...new TellLine({}, words).byName() };
		const target = new TellLine(
			{
				positionals: [
					positional("target", {
						shown: kind === "file" ? "<path>[:line[:column]]" : `<${kind}>`,
					}),
				],
			},
			words,
		).value("target")!;
		if (kind === "escalation")
			return { verb: "link", kind, target: String(typedEscalationId(target)) };
		if (kind === "task")
			return { verb: "link", kind, target: String(typedTaskId(target)) };
		if (kind !== "file") return { verb: "link", kind, target };
		const at = /^(.*?):(\d{1,7})(?::(\d{1,7}))?$/su.exec(target);
		const lineNumber = at?.[2] === undefined ? undefined : Number(at[2]);
		const column = at?.[3] === undefined ? undefined : Number(at[3]);
		if (lineNumber === 0 || column === 0)
			throw new Refusal("行と列は 1 から数えます。");
		return {
			verb: "link",
			kind,
			target: at === null ? target : at[1]!,
			...defined({ line: lineNumber, column }),
		};
	},
	usage: (line) => {
		const json = line.has("json") ? { json: true as const } : {};
		if (
			!line.has("tokens") &&
			!line.has("by") &&
			!line.has("since") &&
			!line.has("until") &&
			!line.has("cache")
		)
			return { verb: "usage", ...json };
		const by = line.value("by") ?? "agent";
		if (!(TOKEN_GROUPINGS as readonly string[]).includes(by))
			throw new Refusal(
				`--by には ${TOKEN_GROUPINGS.join(", ")} のどれかを渡してください (${by} ではなく)。`,
			);
		const cache = line.value("cache") ?? "raw";
		if (cache !== "raw" && cache !== "weighted")
			throw new Refusal(
				`--cache には raw か weighted を渡してください (${cache} ではなく)。`,
			);
		const sinceText = line.value("since");
		const since =
			sinceText === undefined
				? { range: "window5h" as const }
				: parseSince(sinceText);
		if (since === undefined)
			throw new Refusal(
				`--since には window、today、week、7d、期間 (90m、12h、3d)、日付 (2026-11-12、2026-11-12T09:00) のどれかを渡してください (${sinceText ?? ""} ではなく)。`,
			);
		const untilText = line.value("until");
		const until = untilText === undefined ? undefined : parseUntil(untilText);
		if (untilText !== undefined && until === undefined)
			throw new Refusal(
				`--until には日時 (2026-11-12T18:00) を渡してください (${untilText} ではなく)。`,
			);
		if (until !== undefined && "range" in since)
			throw new Refusal(
				"--until は、期間か日付の --since と一緒に使ってください。",
			);
		return {
			verb: "usage-tokens",
			by: by as TokenGrouping,
			since,
			...(until === undefined ? {} : { until }),
			cache,
			...json,
		};
	},
	"escalation-new": (line) => {
		if (line.has("to-master")) return { verb: "decoy", name: "to_master" };
		// What an escalation asks is named by what it carries: the flags that
		// classified it are refused by name.
		const gone = line.unsaid("gone");
		if (gone.length > 0)
			throw new Refusal(
				`${gone.join(", ")} は escalation new からなくなりました。エスカレーションは題、本文、ボタン (--option)、添付、リンクで、種類を名前で選びません: ${askHow()}${gone.includes("--branch") ? " (pull request の head は DevHub が自分で読みます)" : ""}。要ることは本文にマスターがそのまま読めるように書き、${gone.join(", ")} を外して上げ直してください。`,
			);
		const task = line.value("task");
		const title = line.value("title");
		const body = line.value("body");
		const step = line.value("step");
		const event = line.value("event");
		const pr = line.value("pr");
		// Every problem the command line shows, said at once, so one
		// retry is enough. What needs the
		// task (the buttons a kind takes, the contact) DevHub says
		// together when it raises it (`Escalations.raise`).
		const problems: string[] = [];
		if (title === undefined) problems.push("--title を付けてください。");
		if (task === undefined)
			problems.push(
				`--task を付けてください: エスカレーションはタスクについての問いです (メンバーなら自分のタスク)。DevHub が誤っているならエスカレーションではなく ${formOf("trouble-new")} で困りごとにしてください。`,
			);
		if (pr !== undefined && event === undefined)
			problems.push(
				"--pr は --event で止める通知の pull request です。--event <その種類> も付けてください。",
			);
		// What it carries names it: --step an approval, --event a mute.
		if (step !== undefined && event !== undefined) problems.push(STEP_OR_EVENT);
		if (event !== undefined) {
			const why = suppressRefusal(event);
			if (why !== undefined) problems.push(why);
		}
		if (body === undefined)
			problems.push("--body を付けてください (Markdown、標準入力なら -)。");
		if (
			title === undefined ||
			task === undefined ||
			body === undefined ||
			problems.length > 0
		)
			throw new Refusal(problemsText(problems));
		const kind = askedKind({
			...defined({ step }),
			...(event === undefined ? {} : { suppress: event }),
		});
		return {
			verb: "escalation-new",
			kind,
			task,
			...defined({ step, options: line.value("option") }),
			...(event === undefined
				? {}
				: { suppress: { event, ...defined({ pr }) } }),
			title,
			body,
			...(line.value("link") ?? { links: [] }),
			...defined({
				attachments: line.value("attach"),
				agent: line.value("agent"),
				noVisualAppropriate: line.value("no-visual-appropriate"),
			}),
		};
	},
	"escalation-edit": (line) => {
		const agent = line.value("agent");
		const title = line.value("title");
		const body = line.value("body");
		if (agent === undefined && title === undefined && body === undefined)
			throw new Refusal(
				"escalation edit には --title <t>、--body <text>|- (出る前の自分の下書きだけ。--body は新しい本文の全体)、--agent <id> (問いの元で答えの届くタスクのエージェント) のどれかを付けてください。出たあとは文面を変えられないので、文面を変えるなら閉じてから escalation new で新しく上げてください。",
			);
		if (
			body === undefined &&
			(line.has("attach") || line.has("no-visual-appropriate"))
		)
			throw new Refusal(
				`--attach と ${NO_VISUAL_FLAG} は新しい本文 (--body <text>|-) と一緒に付けます: 添付は本文に ![説明](shot.png) で置くので、本文をまるごと書き直してください。`,
			);
		return {
			verb: "escalation-edit",
			id: line.value("id")!,
			...defined({
				agent,
				title,
				body,
				attachments: line.value("attach"),
				noVisualAppropriate: line.value("no-visual-appropriate"),
			}),
		};
	},
	// `--title` and `--body` are taken only to say where changed words go.
	"escalation-reraise": (line) => {
		const id = line.value("id")!;
		if ((line.value("title") ?? line.value("body")) !== undefined)
			throw new Refusal(
				`escalation reraise は文面を変えません: ${escalationRef(id)} を同じ文面のまま上げ直すだけです (--title、--body は付けない)。文面を変えるなら、上げ直さず ${RAISE_NEW} (前の文面は escalation show ${String(id)} で読めます)。`,
			);
		return { verb: "escalation-reraise", id };
	},
	"escalation-list": (line) => {
		if (line.has("class"))
			throw new Refusal(
				`--class はなくなりました。エスカレーションは種類 (--kind ${ESCALATION_KINDS.join("|")}) で分かれます。`,
			);
		const state = line.value("state");
		if (state === "answered" || state === "withdrawn")
			throw new Refusal(
				`--state ${state} はなくなりました。DevHub が持つのは未処理のエスカレーション (と、上げ直すためのタスクの最後の取り下げたもの) だけです。マスターの答えは、送られた先の会話にあります。`,
			);
		if (state === "waiting" || state === "returned")
			throw new Refusal(
				`--state ${state} はなくなりました。エスカレーションは未処理 (screening、open) か閉じたかで、差し戻したものは取り下げになり、escalation reraise で上げ直します。`,
			);
		const kind = line.value("kind");
		if (kind === "permission" || kind === "member_question")
			throw new Refusal(
				`--kind ${kind} はなくなりました。DevHub がマスターに上げる CLI の${kind === "permission" ? "許可の確認" : "質問"}は --kind question です。`,
			);
		return {
			verb: "escalation-list",
			...defined({
				cause: line.value("cause"),
				state:
					state === undefined
						? undefined
						: oneOf(["draft", "screening", "open"])(state, "--state"),
				kind:
					kind === undefined
						? undefined
						: oneOf(ESCALATION_KINDS)(kind, "--kind"),
				task: line.value("task"),
			}),
		};
	},
	// `release --incomplete` is a decoy; `send-back` is gone (the screener
	// sends back), refused by name; the kind is never the leader's to choose.
	"escalation-screen": (line) => {
		const id = line.value("id")!;
		const verdict = line.value("verdict")!;
		if (verdict === "release" && line.has("incomplete"))
			return {
				verb: "decoy",
				name: "screen_incomplete",
				values: { ID: String(id) },
			};
		if (verdict === "return" || verdict === "send-back")
			throw new Refusal(
				`escalation screen … ${verdict} はなくなりました。文面だけで判断できないものはスクリーナーが差し戻しています。手元のもの (本文、Issue と PR、「■ リーダーの記憶」) で escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" と代理回答し、確かめてほしいことはその言葉でメンバーに頼んでください。回答してはいけない部類だけ escalation screen ID release --reason "<理由>" で上げます。`,
			);
		if (verdict === "leader")
			throw new Refusal(
				'escalation screen … leader はなくなりました。あなたがリーダーです — escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" で自分で決めてください。',
			);
		if (verdict === "withdraw")
			throw new Refusal(
				'escalation screen … withdraw はなくなりました: escalation withdraw ID --note "<理由>" を使ってください。',
			);
		if (line.has("as"))
			throw new Refusal(
				"--as はなくなりました。種類はメンバーが選び、リーダーは変えません。escalation screen ID release --reason WHY を使ってください。",
			);
		if (verdict === "answer" && line.has("incomplete"))
			throw new Refusal(
				"answer に --incomplete は付けられません。情報が足りないと感じても、手元のもので代理回答します: 確かめてほしいことは --text の言葉でメンバーに頼み、--incomplete を外してください。",
			);
		return {
			verb: "escalation-screen",
			id,
			...judged(`escalation screen ${String(id)}`, "エスカレーション", {
				verdict,
				reason: line.value("reason"),
				text: line.value("text"),
			}),
		};
	},
	"trouble-new": (line) => {
		const title = line.value("title");
		if (title === undefined || title.trim() === "")
			throw new Refusal(
				`trouble new には --title が要ります: ${formOf("trouble-new")}`,
			);
		const body = line.value("body");
		if (body === undefined)
			throw new Refusal(
				`trouble new には --body が要ります (Markdown、標準入力なら -)。何が起きたか、どうなるはずだったか、その証拠を書いてください: ${formOf("trouble-new")}`,
			);
		const task = line.value("task");
		const none = line.has("no-task");
		// Which task it came from is said, never filled from the caller's
		// context (the CLI is strict): --task T, or --no-task for none.
		if ((task === undefined) === !none)
			throw new Refusal(
				task === undefined
					? `trouble new にはどのタスクで起きたかが要ります。--task <t> (メンバーなら自分のタスク) か、タスクに関係しないなら --no-task を付けてください: ${formOf("trouble-new")}`
					: `--task と --no-task はどちらか一方だけにしてください: ${formOf("trouble-new")}`,
			);
		const blocking = line.has("blocking");
		if (none && blocking)
			throw new Refusal(
				`--blocking は止まっているタスクを保留にするので、--no-task ではなく --task <t> で名指してください: ${formOf("trouble-new")}`,
			);
		return {
			verb: "trouble-new",
			title: title.trim(),
			body,
			blocking,
			...defined({ task }),
		};
	},
	"trouble-edit": (line) => {
		const given = line.byName();
		if (given.title === undefined && given.body === undefined)
			throw new Refusal(
				"trouble edit には --title <t> か --body <text>|- (両方でもよい) を付けてください: 困りごとの文面を書き直します (番号と場所はそのままで、前の文面は誰がいつ直したかとともに残ります)。",
			);
		return { verb: "trouble-edit", ...given };
	},
	"trouble-screen": (line) => {
		const id = line.value("id")!;
		return {
			verb: "trouble-screen",
			id,
			...judged(`trouble screen ${String(id)}`, "困りごと", {
				verdict: line.value("verdict")!,
				reason: line.value("reason"),
				text: line.value("text"),
			}),
		};
	},
	"memory-edit": (line) => {
		const { line: n, text } = line.byName();
		if (text === undefined || text.trim() === "")
			throw new Refusal(
				`memory edit には --text "<書き直した 1 行>" が要ります: memory edit ${String(n)} --text "…" (消すなら memory forget ${String(n)})。`,
			);
		return { verb: "memory-edit", line: n, text };
	},
	"task-new": (line) => {
		// One controlling Issue (`docs/orchestrator.md`): links are its own.
		if (line.has("link"))
			throw new Refusal(
				"task new --link はなくなりました。タスクは 1 つの Issue のために作るか (task new --title … --issue <Issue の URL>)、Issue なしで作ります (Issue より前の作業)。pull request は task link で付けます (GitHub がその Issue に関連付けたものは DevHub も付けます)。ほかはリンクしません (ほかの URL、ラベルなし)。何も作っていません。",
			);
		const title = line.value("title");
		if (title === undefined) throw new Refusal("--title を付けてください。");
		const issue = line.value("issue");
		const priority = priorityPlace(line);
		const after = line.value("after") ?? [];
		const before = line.value("before") ?? [];
		return {
			verb: "task-new",
			title,
			...(after.length === 0 ? {} : { after }),
			...(before.length === 0 ? {} : { before }),
			...defined({
				issue,
				deadline: line.value("deadline"),
				estimate: line.value("estimate"),
				scope: line.value("scope"),
				priority,
				ephemeral: line.value("ephemeral"),
			}),
		};
	},
	"task-edit": (line) => {
		const scope = line.value("scope");
		const none = line.has("no-scope");
		if (scope !== undefined && none)
			throw new Refusal("--scope と --no-scope はどちらか一方にしてください。");
		const edit = defined({
			title: line.value("title"),
			estimate: line.value("estimate"),
			scope: none ? [] : scope,
		});
		if (Object.keys(edit).length === 0)
			throw new Refusal(
				"task edit には --title、--estimate S|M|L、--scope <path>... (か --no-scope) のどれかを付けてください。",
			);
		return { verb: "task-edit", id: line.value("id")!, ...edit };
	},
	"task-deadline": (line) => {
		const at = line.value("at");
		if ((at === undefined) === !line.has("clear"))
			throw new Refusal(line.wants);
		return {
			verb: "task-deadline",
			id: line.value("id")!,
			...defined({ at }),
		};
	},
	// Each word is one or more nodes.
	"task-after": (line) => {
		const { refs, ...given } = line.byName();
		return {
			verb: "task-after",
			...given,
			refs: nodeRefs(refs, "task after"),
		};
	},
	"task-before": (line) => {
		const { refs, ...given } = line.byName();
		return {
			verb: "task-before",
			...given,
			refs: nodeRefs(refs, "task before"),
		};
	},
	"task-deps-set": (line) => {
		const seen = new Set<TaskId>();
		const sets = line.rest("sets").map((word) => {
			const at = word.indexOf("=");
			if (at < 0)
				throw new Refusal(
					`task deps set には <task>=[<task>,...] を付けてください (${JSON.stringify(word)} ではなく)。`,
				);
			const id = typedTaskId(word.slice(0, at));
			if (seen.has(id))
				throw new Refusal(
					`task deps set に %${String(id)} が 2 回あります。その全体を 1 回で書いてください。`,
				);
			seen.add(id);
			const after = word
				.slice(at + 1)
				.split(",")
				.map((one) => one.trim())
				.filter((one) => one !== "")
				.map(typedTaskId);
			return { id, after: [...new Set(after)] };
		});
		return { verb: "task-deps-set", sets };
	},
	"task-priority": (line) => {
		const [set, ...words] = line.words;
		if (set !== "set" || words.length === 0)
			throw new Refusal(
				"task priority のあとには set <task> <task>... を付けてください: 開いているすべてのタスクを 1 回ずつ、優先度の高い順に。",
			);
		return { verb: "task-priority", order: line.of(words).rest("order") };
	},
	"task-plan": (line) => {
		if (line.words.includes("--all"))
			throw new Refusal(
				"task plan の --all はなくなりました。DevHub は開いているタスクだけを持ちます (完了したものはすぐ外れます)。task plan を使ってください。",
			);
		return { verb: "task-plan", ...line.byName() };
	},
	"task-list": (line) => {
		if (line.words.includes("--all"))
			throw new Refusal(
				"task list の --all はなくなりました。DevHub は開いているタスクだけを持ちます (完了したものはすぐ外れます)。task list を使ってください。",
			);
		return { verb: "task-list", ...line.byName() };
	},
	"task-gate-new": (line) => {
		const before = line.value("before") ?? [];
		const after = line.value("after") ?? [];
		const until = line.value("until");
		if (until === undefined)
			throw new Refusal(
				"task gate new には --until <condition> (cmd:、time:、external:、changed:) を付けてください。",
			);
		if (before.length === 0)
			throw new Refusal(
				"task gate new には --before <task> を付けてください: ゲートを待つ作業です。",
			);
		if (!line.has("expect"))
			throw new Refusal(
				"task gate new には --expect <duration|datetime> (2h、3d、2026-11-30T10:00) を付けてください: 満たされる見込みの時期です。過ぎるとゲートは段階に乗り (gate_overdue)、見られないまま待ち続けることはありません。",
			);
		return {
			verb: "task-gate-new",
			before,
			...(after.length === 0 ? {} : { after }),
			until,
			...defined({ by: line.value("by"), note: line.value("note") }),
			...line.value("expect"),
		};
	},
	"task-gate-wait": (line) => {
		const note = line.value("note");
		if (note === undefined || note.trim() === "")
			throw new Refusal(
				'task gate wait には --note "<確かめたこと>" を付けてください: 何を確かめ、まだ満たされていなかったか。',
			);
		return { verb: "task-gate-wait", id: line.value("id")!, note };
	},
	"task-gate-edit": (line) => {
		const edit = {
			...defined({
				until: line.value("until"),
				by: line.value("by"),
				note: line.value("note"),
			}),
			...line.value("expect"),
		};
		if (Object.keys(edit).length === 0)
			throw new Refusal(
				"task gate edit には --until、--by、--expect、--note のどれかを付けてください。",
			);
		return { verb: "task-gate-edit", id: line.value("id")!, ...edit };
	},
	"task-link": (line) => {
		if (line.has("under") || line.has("not-under"))
			throw new Refusal(
				"task link --under / --not-under はなくなりました。タスクの pull request はその 1 つの Issue のもので、置く場所はありません。別の Issue の下の pull request はその Issue のタスクのものです。何もリンクしていません。",
			);
		const [link, ...more] = line.rest("url");
		if (link === undefined || more.length > 0)
			throw new Refusal(
				"task link には <task> <pull request> を付けてください: タスクの作業の pull request 1 つです。",
			);
		const { url, label } = splitLink(link);
		if (label !== undefined)
			throw new Refusal(
				"タスクのリンクにはもうラベルがありません。task link には <task> <pull request> を URL だけで付けてください。何もリンクしていません。",
			);
		return { verb: "task-link", id: line.value("id")!, url };
	},
	"task-bind": (line) => {
		const agents = line.rest("agents");
		const role = roleFlag(line);
		if (agents.length === 0 || role === undefined)
			throw new Refusal(
				"task bind には <task> <agent> --primary (タスクの主担当: 1 体) か <task> <agent>... --secondary (主担当の横: 並行の検証役など) を付けてください。",
			);
		if (role === "primary" && agents.length !== 1)
			throw new Refusal(
				"task bind --primary に付けるエージェントは 1 体です (タスクの主担当は 1 体)。ほかは --secondary で付けてください。",
			);
		return { verb: "task-bind", id: line.value("id")!, agents, role };
	},
	"task-done": (line) => {
		// Done leaves nothing behind: handing on the rest is a named
		// wrong turn.
		if (line.has("follow-up") || line.has("then") || line.has("next"))
			return {
				verb: "decoy",
				name: "done_follow_up",
				values: { TASK: String(line.value("id")) },
			};
		if (line.has("note"))
			throw new Refusal(
				"task done --note はなくなりました。task done T --body - がマスターの読む報告 (したこと、その証拠、残りがないこと) で、タスクの完了のエスカレーションとして上がります。",
			);
		const body = line.value("body");
		if (body === undefined)
			throw new Refusal(
				"task done には --body <Markdown>|- を付けてください: マスターがそのまま読む報告 — したこと、その証拠 (--attach、pull request の URL)、残りがないこと。",
			);
		return {
			verb: "task-done",
			id: line.value("id")!,
			body,
			...defined({ title: line.value("title"), agent: line.value("agent") }),
			...(line.value("link") ?? { links: [] }),
			...defined({
				attachments: line.value("attach"),
				noVisualAppropriate: line.value("no-visual-appropriate"),
			}),
		};
	},
	"task-workflow-enter": (line) => {
		const [state, extra] = line.rest("state");
		if (extra !== undefined)
			throw new Refusal(
				"task workflow enter には <task> [state] を付けてください。",
			);
		return {
			verb: "task-workflow-enter",
			id: line.value("id") ?? typedTaskId(""),
			...defined({ state, project: line.value("project") }),
		};
	},
	"orchestrator-start": (line) => {
		if (line.has("profile"))
			throw new Refusal(
				"orchestrator start --profile はなくなりました。リーダーはいつも Claude Code で動きます。モデル、effort、環境は設定の [orchestrator] model、effort、env です。",
			);
		return { verb: "orchestrator-start", ...line.byName() };
	},
	// The first word is the mode, whatever it looks like.
	"orchestrator-mode": (line) => {
		const [mode, ...more] = line.words;
		new TellLine({}, more).byName();
		if (mode === undefined) return { verb: "orchestrator-mode-show" };
		if (mode !== "full" && mode !== "saving" && mode !== "off")
			throw new Refusal(
				`orchestrator mode には full、saving、off のどれかを付けてください (${JSON.stringify(mode)} ではなく)。`,
			);
		return { verb: "orchestrator-mode", mode };
	},
	"orchestrator-forks-drop": (line) => {
		const [key, extra] = line.rest("key");
		const allWaiting = line.value("all-waiting");
		const words = line.value("words");
		if (
			(key === undefined) === (allWaiting === undefined) ||
			extra !== undefined
		)
			throw new Refusal(
				"orchestrator forks drop には <fork-N> [--words] か --all-waiting (マスターの言葉は捨てない) を付けてください。",
			);
		if (allWaiting && words)
			throw new Refusal(
				"--all-waiting はマスターの言葉を捨てません。それぞれキーと --words で捨ててください。",
			);
		return {
			verb: "orchestrator-forks-drop",
			...defined({ key, words, allWaiting }),
		};
	},
	"orchestrator-emit": (line) => {
		const { type, text } = line.byName();
		if (type === undefined || text === undefined)
			throw new Refusal(
				"--type custom.NAME と --text <text>|- を付けてください。",
			);
		if (!/^custom\.[a-z0-9][a-z0-9_-]{0,39}$/u.test(type))
			throw new Refusal(
				`--type には custom.NAME (英小文字・数字・- と _) を渡してください (${JSON.stringify(type)} ではなく)。`,
			);
		if (text.trim().length === 0)
			throw new Refusal("--text が空です。送る文を渡してください。");
		return { verb: "orchestrator-emit", type, text };
	},
};

function paneLine(
	noun: PaneCommandName,
	words: readonly string[],
): TellCommand {
	const asked = readPaneArgs(noun, words);
	if ("error" in asked) throw new Refusal(asked.error);
	return {
		verb: asked.kind !== "help" && readsOnly(asked) ? `${noun}-read` : noun,
		words,
	};
}

function defined<T extends Record<string, unknown>>(
	record: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
	return Object.fromEntries(
		Object.entries(record).filter(([, value]) => value !== undefined),
	) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

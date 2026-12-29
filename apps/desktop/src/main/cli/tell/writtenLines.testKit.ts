import type { GitHubItem } from "../../../model/github.js";
import { parseGitHubItemUrl } from "../../../model/github.js";
import { itemAt } from "../../../model/github.testKit.js";
/**
 * The `devhub --tell` lines DevHub writes for whoever runs them (the charter,
 * what it sends, the skills, `--help`'s sentences, a refusal's way on), read
 * out of the source and the documents, and whether the command line takes each as it stands
 * (`writtenLines.test.ts`).
 *
 * How a text writes one, so that a reader sees what it is:
 *
 * - After `devhub --tell`, or a verb with anything after it: a whole line. It
 *   is taken once its placeholders are filled in: `<…>`, capitals (`T`,
 *   `URL`), `"…"`. `[…]` may be left out, `a|b` is either, and a `#` begins
 *   what is said of it.
 * - With a `…` standing on its own: a part of a line. What it leaves out is
 *   for the reader to add, so only its options are looked at.
 * - A verb alone, or with options and no value (`agent new --task`): their
 *   names, no line.
 * - In an English sentence it stands in quotes; the verb's words unquoted
 *   are the sentence's own.
 */

import { hasJapanese } from "../../../model/japaneseText.js";
import { treeOf } from "../../../model/sourceImports.testKit.js";
import { blankText } from "../../../model/blankText.js";
import { isOneOf } from "../../../model/oneOf.js";
import {
	DECOY_VERDICT,
	FOR_WHY,
	MEMBER_WORDS,
	PROXY_ANSWER,
	PROXY_RELEASE,
} from "../../../model/ruleCards.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import ts from "typescript";
import { takeArgs } from "../../../model/commandLine.js";
import { Refusal } from "../../../model/refusal.js";
import type { TellSignature } from "../../../model/tellArguments.js";
import {
	VERB_CARDS,
	type CardedVerb,
	type VerbCard,
} from "../../../model/verbCards.js";
import { TellCall } from "./call.js";
import { parseTellArguments, type TellCommand } from "./command.js";
import type { TellPorts } from "./ports.js";
import { SYSTEM_CLOCK } from "../../../model/clock.js";
import { agentStartVerbs } from "./verbs/agentStart.js";
import { issueVerbs } from "./verbs/issue.js";
import { orchestratorVerbs } from "./verbs/orchestrator.js";
import { workspaceVerbs } from "./verbs/workspace.js";
import { fakeOf } from "../../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../../model/machineId.js";

/** What the source puts in a text as it runs (`${…}`): a placeholder too. */
const PUT_IN = "\u0001";
/** The parts of a line several texts share, by the constant that says them. */
const PARTS: ReadonlyMap<string, string> = new Map(
	Object.entries({
		DECOY_VERDICT,
		FOR_WHY,
		MEMBER_WORDS,
		PROXY_ANSWER,
		PROXY_RELEASE,
	}),
);
/** What a line DevHub writes begins with where it is whole. */
const TYPED = "devhub --tell ";

const CARDS = (Object.keys(VERB_CARDS) as CardedVerb[])
	.map((verb): VerbCard => VERB_CARDS[verb])
	.flatMap((card) =>
		"takes" in card
			? [
					{
						words: card.spelled.split(" "),
						takes: card.takes,
					},
				]
			: [],
	)
	.sort((a, b) => b.words.length - a.words.length);

/** A line of a text, and whether it is written after `devhub --tell`. */
export interface WrittenLine {
	readonly line: string;
	readonly typed: boolean;
}

// --- the texts of a source ----------------------------------------------------

/** The text an expression makes, `PUT_IN` where only running it says. */
function madeText(node: ts.Expression): string | undefined {
	if (ts.isStringLiteralLike(node)) return node.text;
	if (ts.isIdentifier(node)) return PARTS.get(node.text);
	if (ts.isParenthesizedExpression(node)) return madeText(node.expression);
	if (ts.isTemplateExpression(node))
		return node.templateSpans.reduce(
			(text, span) =>
				text + (madeText(span.expression) ?? PUT_IN) + span.literal.text,
			node.head.text,
		);
	if (
		ts.isBinaryExpression(node) &&
		node.operatorToken.kind === ts.SyntaxKind.PlusToken
	) {
		const [left, right] = [madeText(node.left), madeText(node.right)];
		return left === undefined && right === undefined
			? undefined
			: (left ?? PUT_IN) + (right ?? PUT_IN);
	}
	// One option or another, as a text writes it.
	if (ts.isConditionalExpression(node)) {
		const either = [madeText(node.whenTrue), madeText(node.whenFalse)];
		return either.every((one) => one?.startsWith("--") === true)
			? `(${either.join("|")})`
			: undefined;
	}
	return undefined;
}

/**
 * Every text of the source `text`, and the line of the file it begins on.
 */
export function textsOf(
	path: string,
	text: string,
): { readonly at: number; readonly text: string }[] {
	BEGINS.lastIndex = 0;
	if (!BEGINS.test(text)) return [];
	const tree = treeOf({ path, text });
	const found: { at: number; text: string }[] = [];
	const look = (node: ts.Node): void => {
		const made = ts.isExpression(node) ? madeText(node) : undefined;
		if (made !== undefined)
			found.push({
				at: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
				text: made,
			});
		if (made === undefined || ts.isTemplateExpression(node))
			ts.forEachChild(node, look);
	};
	look(tree);
	return found;
}

// --- the texts of a document --------------------------------------------------

/** A block of code, by its fence. */
const FENCED = /^[ \t]*(```|~~~).*\n([^]*?)^[ \t]*\1[ \t]*$/gmu;

/**
 * Every text of the Markdown `text` that may write a line, in quotes of its
 * own, and the line of the file it begins on: a code span; in a block of
 * code, each command after `devhub --tell`, a `\` at a line's end taking the
 * next one in and ` | ` standing between one command and another of them. A
 * document tells of a verb by its name with `devhub --tell` before it too:
 * none of its lines is `typed`.
 */
export function documentTexts(
	text: string,
): { readonly at: number; readonly text: string }[] {
	const found: { at: number; text: string }[] = [];
	const lineAt = (index: number) => text.slice(0, index).split("\n").length;
	const prose = text.replace(
		FENCED,
		(block: string, _fence: string, held: string, index: number) => {
			const from = lineAt(index) + 1;
			for (const command of held.matchAll(
				/^[ \t]*(?:\$ )?devhub --tell ((?:.*\\\n)*.*)$/gmu,
			))
				for (const one of command[1]!
					.replace(/ +# .*$/gmu, "")
					.replace(/\s*\\\n\s*/gu, " ")
					.split(/ \| (?![^()]*\))/u))
					found.push({
						at: from + held.slice(0, command.index).split("\n").length - 1,
						text: `\`${TYPED}${one.trim()}\``,
					});
			return blankText(block);
		},
	);
	for (const span of prose.matchAll(/`[^`]+`/gu))
		found.push({
			at: lineAt(span.index),
			// A table writes its `|` so.
			text: span[0].replace(/\s+/gu, " ").replaceAll("\\|", "|"),
		});
	return found;
}

// --- the lines of a text ------------------------------------------------------

/** Where a line may begin: after `devhub --tell`, or at a verb of two words. */
const BEGINS = new RegExp(
	`${TYPED}|(?<![\\w-])(?=[a-z]+ )(?=(?:${CARDS.map(({ words }) => words)
		.filter((words) => words.length > 1)
		.map((words) => words.join(" "))
		.join("|")})(?![\\w-]))`,
	"gu",
);

/** One piece of a line: anything else ends it. */
const PIECE = new RegExp(
	[
		`"[^"\\n]*"`,
		`'[^'\\n]*'`,
		`<[^<>\\n]*>`,
		`\\[(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])*\\]`,
		`\\([^()\\n]*\\|[^()\\n]*\\)`,
		`…`,
		PUT_IN,
		`\\{[A-Z_]+\\}`,
		`,?\\.\\.\\.`,
		// A sentence's own end is none of the line; a path's, or a time's, is.
		`(?<= )\\.|[.:,](?=[\\w~/%#@<"'$-]|${PUT_IN})`,
		`[A-Za-z0-9_%#!~/=@?&*+$|-]`,
	].join("|"),
	"uy",
);

/** What stands between two words of a line, and does not end it. */
const BETWEEN = /(?: |\\\n)+(?!#(?: |$)|[/|=]+(?: |$)|&&|->)/uy;

/** A line whose verb only running it says, or `--help`'s own form: none to read. */
const UNREAD = new RegExp(`^(?:\\[[^\\]]*\\] )*(?:<|…|${PUT_IN})`, "u");

/** Every line `text` writes. */
export function writtenLines(text: string): WrittenLine[] {
	const lines: WrittenLine[] = [];
	const english = !hasJapanese(text);
	for (let from = 0; ; ) {
		BEGINS.lastIndex = from;
		const begins = BEGINS.exec(text);
		if (begins === null) return lines;
		let at = begins.index + begins[0].length;
		// In quotes of its own, it ends where they do.
		const quote = /["'`]/u.exec(text[begins.index - 1] ?? "")?.[0];
		if (quote === undefined && english && begins[0] !== TYPED) {
			from = Math.max(at, begins.index + 1);
			continue;
		}
		const end = quote === undefined ? -1 : text.indexOf(quote, at);
		const held = end < 0 ? text : text.slice(0, end);
		let line = "";
		for (;;) {
			PIECE.lastIndex = at;
			const piece = PIECE.exec(held)?.[0];
			if (piece !== undefined) {
				line += piece;
				at += piece.length;
				continue;
			}
			BETWEEN.lastIndex = at;
			const between = BETWEEN.exec(held)?.[0];
			if (between === undefined) break;
			PIECE.lastIndex = at + between.length;
			if (!PIECE.test(held)) break;
			line += " ";
			at += between.length;
		}
		if (line !== "" && !UNREAD.test(line))
			lines.push({ line, typed: begins[0] === TYPED });
		from = Math.max(at, begins.index + 1);
	}
}

// --- what a line may be read as -----------------------------------------------

/** A line's words, their quotes kept. */
function wordsOf(line: string): string[] {
	return (line.match(/(?:"[^"]*"|'[^']*'|<[^>]*>|[^\s"'<])+/gu) ?? []).map(
		// `<a>...`, `<n>…`, `<t>,...`: it may be given again.
		(word) => word.replace(/(?<=.)(?:,?\.\.\.|…)$/u, ""),
	);
}

/** `a|b` apart, a `|` inside `<…>` left. */
const EITHER = /\|(?![^<]*>)/u;

/** The lines `line` stands for: `optional`, with what `[…]` holds or without; each of `a|b`. */
function readings(line: string, optional: boolean): string[] {
	let bare = line;
	for (let before = ""; before !== bare; ) {
		before = bare;
		bare = bare.replace(
			/(?<!=)\[((?:[^[\]]|(?<==)\[[^[\]]*\])*)\](?:\.\.\.)?/gu,
			(_whole, held: string) => (optional ? held : ""),
		);
	}
	const group = /\(([^()]*\|[^()]*)\)/u.exec(bare);
	if (group !== null)
		return group[1]!.split(EITHER).flatMap((one) =>
			readings(
				bare.replace(group[0], () => one.trim()),
				optional,
			),
		);
	return wordsOf(bare)
		.map((word) => (/["']/u.test(word) ? [word] : word.split(EITHER)))
		.reduce<string[][]>(
			(lines, either) =>
				lines.flatMap((words) => either.map((word) => [...words, word])),
			[[]],
		)
		.map((words) => words.join(" "));
}

// --- the placeholders, filled in ----------------------------------------------

const ISSUE = "https://github.com/o/app/issues/1";
const PULL = "https://github.com/o/app/pull/2";
/** The one JSON a line gives: the fields of a form. */
const FIELDS = JSON.stringify([
	{ name: "x", type: "textbox", ref: "e12", value: "x" },
]);

/** What a placeholder may stand for, the likeliest first; `n` is no other's of its line. */
const STANDS_FOR: readonly ((n: number) => string)[] = [
	() => "x",
	(n) => String(n),
	() => ISSUE,
	() => PULL,
	() => "2026-11-10T09:00Z",
	() => "time:2026-11-10T09:00Z",
	() => "3d",
	() => "x=y",
	// The options it goes on with (`{GO_ON}`).
	() => "--resume=x",
	() => "agent=x",
	() => "answer",
	() => "release",
	() => "ci_failing",
	() => "question",
	() => "full_session",
	() => "custom.x",
	() => "o/app",
	() => "https://github.com/o/app",
	() => "devhub://local/x",
];

/** A placeholder in a word: `<…>`, a text left open, capitals, a snapshot's `eN`. */
const PLACEHOLDER = new RegExp(
	`<[^>]*>|…|${PUT_IN}|\\{[A-Z_]+\\}|(?<![\\w-])(?:eN|[A-Z][A-Z_]*\\d?)(?![\\w-])`,
	"gu",
);

/** What the placeholder `word` may stand for: the item where it says which, no other. */
function standsFor(word: string): readonly ((n: number) => string)[] {
	if (word === "eN") return [(n) => `e${String(n)}`];
	if (/json/iu.test(word)) return [() => FIELDS, ...STANDS_FOR];
	if (!/url/iu.test(word)) return STANDS_FOR;
	if (/Issue/u.test(word)) return [() => ISSUE];
	if (/PR/u.test(word)) return [() => PULL];
	return [() => ISSUE, ...STANDS_FOR];
}

/** What the word `word` may be, its placeholders filled in and its quotes off. */
function filled(word: string, count: () => number): string[] {
	const plain = word.replace(/"([^"]*)"|'([^']*)'/gu, (_whole, a, b) =>
		String(a ?? b),
	);
	if (plain.search(PLACEHOLDER) < 0) return [plain];
	return [
		// Capitals may be meant (`--estimate S`).
		...(/[<…{]/u.test(plain) || plain.includes(PUT_IN) ? [] : [plain]),
		...standsFor(plain).map((one) =>
			plain.replace(PLACEHOLDER, () => one(count())),
		),
	];
}

/** Whether `read` takes what it is given. */
function takes(read: () => unknown): boolean {
	try {
		read();
		return true;
	} catch (error) {
		if (error instanceof Refusal) return false;
		throw error;
	}
}

/**
 * What each word of `words` may be: of what it may stand for, what its
 * argument is (`reads`, `gathers`).
 */
function fillings(words: readonly string[]): (readonly string[])[] {
	let last = 11;
	const all = words.map((word) => filled(word, () => (last += 1)));
	const card = cardOf(words);
	if (card === undefined || card.takes.own === true) return all;
	const from = card.words.length;
	const given = takeArgs(
		card.takes,
		all.slice(from).map((one) => one[0]!),
	);
	const only = (at: number, taken: (text: string) => boolean) => {
		const kept = all[from + at]!.filter(taken);
		if (kept.length > 0) all[from + at] = kept;
	};
	for (const flag of card.takes.flags ?? [])
		for (const { start } of given.flags.get(flag.name) ?? [])
			only(start, (text) =>
				takes(() => {
					flag.reads?.(text, flag.name);
					flag.gathers?.([text], flag.name);
				}),
			);
	const positionals = card.takes.positionals ?? [];
	given.positionals.forEach(({ start }, index) => {
		const one = positionals[index] ?? positionals.at(-1);
		only(start, (text) => takes(() => one?.reads?.(text, one.name)));
	});
	return all;
}

/** Each way to choose one of every `all`, the first of each first, at most two others. */
function* choices(all: readonly (readonly string[])[]): Generator<string[]> {
	const first = all.map((one) => one[0]!);
	yield first;
	const others = all.flatMap((one, at) =>
		one.slice(1).map((text) => ({ at, text })),
	);
	for (const one of others) yield first.with(one.at, one.text);
	for (const one of others)
		for (const two of others)
			if (two.at > one.at)
				yield first.with(one.at, one.text).with(two.at, two.text);
}

// --- what the command line makes of it ----------------------------------------

function cardOf(
	words: readonly string[],
): { readonly words: string[]; readonly takes: TellSignature } | undefined {
	return CARDS.find((card) =>
		card.words.every((word, index) => words[index] === word),
	);
}

/** Thrown where a verb that starts or opens something begins to: all it asks for was given. */
const BEGUN = new Error("begun");

/** The verbs that refuse what is missing themselves (`missing.ts`). */
const STARTING = [
	"agent-new",
	"issue-assign",
	"workspace-open",
	"orchestrator-start",
] as const;
type Starting = Extract<TellCommand, { verb: (typeof STARTING)[number] }>;

function isStarting(command: TellCommand): command is Starting {
	return isOneOf(STARTING, command.verb);
}

/** What a command names of the world it is given in, as far as it says. */
interface Names {
	readonly verb: Starting["verb"];
	readonly workspace?: string;
	readonly branch?: string;
	readonly profile?: string;
	readonly action?: string;
	readonly url?: string;
	readonly repo?: string;
	readonly task?: TaskId;
	readonly managed?: boolean;
}

/**
 * What a verb of `STARTING` says is missing of `command`; undefined: it
 * begins. The leader asks, of whom they ask the most, or the person where the
 * line starts an Agent of theirs; and all the line names is there: its
 * Workspace (a clone's own folder where it makes a worktree), profile and
 * action, and its task, with the Issue it assigns or, where it assigns a pull
 * request, the Issue that one is for.
 */
async function missingOf(command: Starting): Promise<string | undefined> {
	const names: Names = command;
	const begun = () => {
		throw BEGUN;
	};
	const workspace = names.workspace ?? "w";
	const pull = names.url !== undefined && /\/pull\//u.test(names.url);
	const issue = parseGitHubItemUrl(pull ? ISSUE : (names.url ?? ""));
	const ports = fakeOf<TellPorts>("TellPorts", {
		workspaces: () => [
			{
				id: workspace,
				name: workspace,
				root: workspace,
				machine: THIS_MACHINE,
				repository: {
					repositoryUrl:
						names.repo ?? names.url?.replace(/\/(?:issues|pull)\/.*$/u, ""),
				},
				agents: [],
			},
		],
		checkoutOf: () =>
			Promise.resolve(
				names.branch === undefined
					? { kind: "not", why: "worktree" }
					: { kind: "main" },
			),
		profiles: () => [
			{ id: names.profile ?? "p", kind: "claude", presentation: "gui" },
		],
		issueActions: () => [
			{ id: names.action ?? "a", display_name: "", template: "" },
		],
		startsAwaitingTrust: () => [],
		openWorkspace: begun,
		createAgent: begun,
		prepareIssue: begun,
		orchestrator: {
			orchestratorAgentId:
				command.verb === "orchestrator-start" ? undefined : "leader",
			tasks: { plan: () => ({ pending: () => [], preds: () => [] }) },
			members: {
				agentsOf: () => [],
				beginStart: () => () => undefined,
				starting: () => false,
			},
			memberWords: { runBackground: begun },
		},
		taskStore: {
			task: () => ({
				id: names.task,
				agents: [],
				...(issue === undefined ? {} : { issue }),
				pulls: pull ? [itemAt(names.url!)] : [],
			}),
			presentItem: (item: GitHubItem) => item,
		},
		forks: { isFork: () => false },
		orchestratorRow: { configuredRoot: () => undefined, start: begun },
	});
	const verbs = {
		...agentStartVerbs(ports, SYSTEM_CLOCK),
		...issueVerbs(ports, SYSTEM_CLOCK),
		...workspaceVerbs(ports),
		...orchestratorVerbs(ports, SYSTEM_CLOCK, fakeOf("VerbTable", {})),
	};
	const caller = {
		machine: THIS_MACHINE,
		agentId: names.managed === false ? undefined : anAgentId("leader"),
		workspaceId: undefined,
	};
	try {
		await (
			verbs[command.verb] as (command: Starting, call: TellCall) => unknown
		)(command, new TellCall(ports, caller));
		return undefined;
	} catch (error) {
		if (error === BEGUN) return undefined;
		if (error instanceof Refusal) return error.message;
		throw error;
	}
}

/** What a line of these words is refused with; undefined: taken. */
async function refusedWith(
	words: readonly string[],
): Promise<string | undefined> {
	const parsed = parseTellArguments(words);
	if (parsed.kind === "invalid") return parsed.message;
	return isStarting(parsed.command) ? missingOf(parsed.command) : undefined;
}

/** Why one of `lines` is not taken however it is filled in; undefined: one is. */
async function refusedAll(
	lines: readonly string[],
): Promise<string | undefined> {
	let nearest: string | undefined;
	for (const line of lines)
		for (const words of choices(fillings(wordsOf(line)))) {
			const refused = await refusedWith(words);
			if (refused === undefined) return undefined;
			nearest ??= `${words.join(" ")}: ${refused}`;
		}
	return nearest;
}

/** The options of `words` the verb has none of, for a line that is no whole one. */
function unknownOptions(words: readonly string[]): string | undefined {
	const card = cardOf(words);
	const flags = card?.takes.flags?.map(({ name }) => `--${name}`) ?? [];
	const unknown = words.filter(
		(word) =>
			/^--[a-z]/u.test(word) && word !== "--help" && !flags.includes(word),
	);
	return card === undefined || card.takes.own === true || unknown.length === 0
		? undefined
		: `${card.words.join(" ")} has no ${unknown.join(", ")}`;
}

/** Why the command line would not take `written` as it stands; undefined: it does. */
export async function refusalOf({
	line,
	typed,
}: WrittenLine): Promise<string | undefined> {
	const words = wordsOf(line);
	const after = words.slice(cardOf(words)?.words.length ?? 0);
	if (words.includes("…"))
		return readings(line, true)
			.map((one) => unknownOptions(wordsOf(one)))
			.find((one) => one !== undefined);
	if (!typed && after.every((word) => /^--[a-z-]+$/u.test(word)))
		return unknownOptions(words);
	// What may be left out is, and `a|b` is taken as `a` and as `b`; with all of
	// it, one of them is enough (`--no-task` of `(--task <t>|--no-task)
	// [--blocking]` takes no `--blocking`).
	for (const bare of readings(line, false)) {
		const refused = await refusedAll([bare]);
		if (refused !== undefined) return refused;
	}
	return refusedAll(readings(line, true));
}

/**
 * One line of a `devhub --tell` verb, read by what its card says it takes
 * (`model/verbCards.ts`) and refused in `--tell`'s words.
 *
 * The words are taken by the command line's one reader (`takeArgs`,
 * `model/commandLine.ts`); what is wrong with them is said here, in one
 * order for every verb: an option it does not take, one without its value
 * or one given twice; then the positionals, too few or too many; then, as
 * the verb asks for each, a text that is not what it should be
 * (`model/tellArguments.ts`). What the arguments must be together is the
 * verb's own to say (`lines.ts`).
 */

import {
	givenTwice,
	takeArgs,
	type GivenArguments,
	type Value,
	type Problem,
} from "../../../model/commandLine.js";
import { STDIN_TEXT } from "../../../model/argumentWords.js";
import { RAISE_NEW } from "../../../model/ruleCards.js";
import {
	TEXT_RULE,
	type GathersTexts,
	type ReadsText,
	type Said,
	type TellFlag,
	type TellPositional,
	type TellSignature,
	type Unsaid,
} from "../../../model/tellArguments.js";
import { ownTakes } from "../../../model/verbCards.js";
import { typed } from "../../../model/verbForms.js";
import type { TellCommand } from "./command.js";
import { Refusal } from "../../../model/refusal.js";
import { TUI_BY_KIND, PROFILE_CHOSEN_BY } from "../../../model/agentProfile.js";

export const MEMO_GONE = "はなくなりました (タスクにメモはありません)。";

// --- what a card's signature says of its values, as types --------------------

type FlagOf<S> = S extends { readonly flags: readonly (infer F)[] } ? F : never;
type PositionalOf<S> = S extends {
	readonly positionals: readonly (infer P)[];
}
	? P
	: never;
type NameOf<A> = A extends { readonly name: infer N extends string }
	? N
	: never;
type Named<A, N> = A extends { readonly name: N } ? A : never;

/** What an argument's text is read as. */
type ReadAs<A> = A extends { readonly gathers: GathersTexts<infer T> }
	? T
	: A extends { readonly reads: ReadsText<infer T> }
		? T
		: A extends { readonly schema: unknown }
			? string
			: true;

type Camel<N extends string> = N extends `${infer Head}-${infer Rest}`
	? `${Head}${Capitalize<Camel<Rest>>}`
	: N;
type KeyOf<A> = A extends { readonly key: infer K extends string }
	? K
	: Camel<NameOf<A>>;

type Optional<A> = A extends { readonly optional: true } ? A : never;
type Many<A> = A extends { readonly many: true } ? A : never;
type Required<A> = A extends { readonly required: Said } ? A : never;
type WithAbsent<A> = A extends { readonly absent: unknown } ? A : never;
type AbsentOf<A> = A extends { readonly absent: infer T } ? T : never;
type Wide<T> = T extends boolean ? boolean : T extends number ? number : T;

/** A verb's arguments by name: the fields of its command. */
export type ByName<S> = {
	readonly [A in Exclude<
		PositionalOf<S>,
		Optional<PositionalOf<S>>
	> as KeyOf<A>]: A extends Many<A> ? readonly ReadAs<A>[] : ReadAs<A>;
} & {
	readonly [A in Exclude<
		Optional<PositionalOf<S>>,
		WithAbsent<PositionalOf<S>>
	> as KeyOf<A>]?: A extends Many<A> ? readonly ReadAs<A>[] : ReadAs<A>;
} & {
	readonly [A in WithAbsent<PositionalOf<S>> as KeyOf<A>]: A extends Many<A>
		? readonly ReadAs<A>[]
		: ReadAs<A>;
} & {
	readonly [A in WithAbsent<FlagOf<S>> as KeyOf<A>]:
		| Wide<ReadAs<A>>
		| Wide<AbsentOf<A>>;
} & {
	readonly [A in Required<FlagOf<S>> as KeyOf<A>]: ReadAs<A>;
} & {
	readonly [A in Exclude<
		FlagOf<S>,
		WithAbsent<FlagOf<S>> | Required<FlagOf<S>>
	> as KeyOf<A>]?: ReadAs<A>;
};

/** A line whose verb takes these flags, for what is asked of several verbs' lines. */
export interface Flagged<N extends string> {
	has(name: N): boolean;
}

// --- reading -----------------------------------------------------------------

/** `worktree-name`: the command's field `worktreeName`. */
function camel(name: string): string {
	return name.replace(/-([a-z])/gu, (_dash, letter: string) =>
		letter.toUpperCase(),
	);
}

/** The field an argument fills. */
export function argumentField(
	argument: Pick<TellFlag, "name" | "key">,
): string {
	return argument.key ?? camel(argument.name);
}

/** Those of `fields` that `command` has, each as the flag that fills it is typed. */
export function givenFlags<C extends TellCommand>(
	command: C,
	fields: readonly (keyof C & string)[],
): readonly string[] {
	const flags = ownTakes(command.verb).flags ?? [];
	return fields
		.filter((field) => command[field] !== undefined)
		.map((field) => {
			const flag = flags.find((one) => argumentField(one) === field);
			if (flag === undefined)
				throw new Error(
					`DevHub bug: no flag of ${command.verb} fills ${field}`,
				);
			return `--${flag.name}`;
		});
}

export class TellLine<const S extends TellSignature = TellSignature> {
	#given: GivenArguments | undefined;

	/**
	 * `words`: what stands after the verb, as typed. They are read when
	 * something is first asked of them; a verb that reads its words itself
	 * asks nothing.
	 */
	constructor(
		private readonly signature: S,
		readonly words: readonly string[],
		/** How the verb is typed, for a refusal that says so. */
		private readonly synopsis: () => string = () => "",
	) {}

	/** Other words, read by the same signature: a verb whose line has parts. */
	of(words: readonly string[]): TellLine<S> {
		return new TellLine(this.signature, words, this.synopsis);
	}

	/** The value of a flag or a positional, undefined where it is not given. */
	value<N extends NameOf<FlagOf<S> | PositionalOf<S>>>(
		name: N,
	): ReadAs<Named<FlagOf<S> | PositionalOf<S>, N>> | undefined {
		return this.#value(name) as
			| ReadAs<Named<FlagOf<S> | PositionalOf<S>, N>>
			| undefined;
	}

	/** Every value of a positional that takes all that is left. */
	rest<N extends NameOf<Many<PositionalOf<S>>>>(
		name: N,
	): readonly ReadAs<Named<PositionalOf<S>, N>>[] {
		return (this.#value(name) ?? []) as readonly ReadAs<
			Named<PositionalOf<S>, N>
		>[];
	}

	/** Whether a flag is given. */
	has<N extends NameOf<FlagOf<S>>>(name: N): boolean {
		return this.#taken().flags.has(name);
	}

	/** The flags given that `--help` does not say because of `why`, as typed. */
	unsaid(why: Unsaid): readonly string[] {
		return (this.signature.flags ?? [])
			.filter((one) => one.unsaid === why && this.#taken().flags.has(one.name))
			.map((one) => `--${one.name}`);
	}

	/** What is said where the positionals are not as declared, of a verb that says so. */
	get wants(): string {
		return this.#said(this.signature.wants!);
	}

	/** What is given, by name: the fields of a command that is its arguments. */
	byName(): ByName<S> {
		this.#taken();
		const fields: Record<string, unknown> = {};
		const add = (argument: TellFlag | TellPositional, absent?: unknown) => {
			const value = this.#value(argument.name) ?? absent;
			if (value !== undefined) fields[argumentField(argument)] = value;
		};
		for (const one of this.signature.positionals ?? []) add(one, one.absent);
		for (const one of this.signature.flags ?? []) {
			if (one.required !== undefined && !this.#taken().flags.has(one.name))
				throw new Refusal(this.#said(one.required));
			add(one, one.absent);
		}
		return fields as ByName<S>;
	}

	#said(words: Said): string {
		return typeof words === "string" ? words : words(this.synopsis());
	}

	#value(name: string): unknown {
		const at = (this.signature.positionals ?? []).findIndex(
			(one) => one.name === name,
		);
		if (at >= 0) {
			const { reads, many, shown } = this.signature.positionals![at]!;
			const named = shown ?? `<${name}>`;
			const texts = this.#taken().positionals.slice(at);
			if (texts.length === 0) return undefined;
			const read = ({ text }: { readonly text: string }) =>
				reads === undefined ? text : reads(text, named);
			return many === true ? texts.map(read) : read(texts[0]!);
		}
		const flag = this.signature.flags?.find((one) => one.name === name);
		const given = this.#taken().flags.get(name);
		if (flag === undefined || given === undefined) return undefined;
		if (flag.schema === undefined) return true;
		const texts = given.map(({ text }) => text);
		if (flag.gathers !== undefined) return flag.gathers(texts, `--${name}`);
		const text = texts[0]!;
		// What is piped in stands for it, and is read once it is there.
		return flag.reads === undefined ||
			(flag.stdin === true && text === STDIN_TEXT)
			? text
			: flag.reads(text, `--${name}`);
	}

	#taken(): GivenArguments {
		if (this.#given !== undefined) return this.#given;
		const given = takeArgs(this.signature, this.words);
		const option = given.problems.find(
			({ kind }) =>
				kind === "unknown-option" ||
				kind === "takes-no-value" ||
				kind === "wants-value" ||
				kind === "given-twice",
		);
		if (option !== undefined)
			throw new Refusal(optionWords(option, this.words));
		if (given.problems.length > 0) throw new Refusal(this.#countWords(given));
		this.#given = given;
		return given;
	}

	/** The positionals are not as declared: which are missing, or the first too many. */
	#countWords(given: GivenArguments): string {
		const { text, wants, positionals = [] } = this.signature;
		const extra = given.positionals[positionals.length];
		const apart = extra === undefined ? undefined : splitDateTime(given, extra);
		if (apart !== undefined) return apart;
		if (wants !== undefined) return this.#said(wants);
		const missing = positionals
			.slice(given.positionals.length)
			.filter((one) => one.optional !== true);
		if (missing.length > 0)
			return missingWords(
				...missing.map((one) => one.shown ?? `<${one.name}>`),
			);
		return text === undefined
			? leftOverWords(extra!.text)
			: `${JSON.stringify(extra!.text)} は余分です。${TEXT_RULE}: ${typed(this.synopsis())}`;
	}
}

/** Positionals that are not given, as `--help` names them. */
export function missingWords(...shown: readonly string[]): string {
	return `${shown.join(" ")} を付けてください。`;
}

/** An option its verb does not take. */
export function optionNotHere(written: string): string {
	return `${written} はここでは使えないオプションです。`;
}

/** A word past the last there is a place for. */
export function leftOverWords(text: string): string {
	return `${JSON.stringify(text)} は余分です。外してください。`;
}

/** What an option without its value is answered. */
export const valueWanted = (name: string) => `${name} に値を渡してください。`;

/** An option the verb does not take, one without its value, or one given twice. */
function optionWords(problem: Problem, words: readonly string[]): string {
	if (problem.kind === "wants-value")
		return valueWanted(`--${problem.flag.name}`);
	if (problem.kind === "given-twice") return `${givenTwice(problem.flag)}。`;
	const written = words[problem.at]!;
	const name = written.split("=", 1)[0]!;
	return (
		RETIRED_FLAGS[name]?.() ?? MISPLACED_FLAGS[name] ?? optionNotHere(written)
	);
}

/**
 * A date and its time typed apart (`--expect 2026-12-20 18:00`, unquoted;
 * `task deadline 12 2026-12-20 18:00`): the time is half of the value, not an
 * extra word. Said with the one form that joins them; nothing is joined for
 * the caller.
 */
function splitDateTime(
	given: GivenArguments,
	extra: Value,
): string | undefined {
	if (!/^\d{1,2}:\d{2}/u.test(extra.text)) return undefined;
	const values = [
		...[...given.flags].flatMap(([name, texts]) =>
			texts.map((one) => ({ ...one, of: `--${name}` })),
		),
		...given.positionals.map((one) => ({ ...one, of: undefined })),
	];
	const before = values.find(({ end }) => end === extra.start);
	if (before === undefined || !/\d{4}-\d{2}-\d{2}$/u.test(before.text))
		return undefined;
	const { of, text } = before;
	return `${of === undefined ? "" : `${of} の`}日時が空白で 2 つに分かれています (${JSON.stringify(text)} と ${JSON.stringify(extra.text)})。日付と時刻は T でつないで 1 語にしてください: ${of === undefined ? "" : `${of} `}${text}T${extra.text}`;
}

// --- options no verb takes ----------------------------------------------------

/** How a profile is named, and where they are read. */
export const NAME_THE_PROFILE =
	"--profile で指定してください (devhub --tell profile list)。";

/** Where `--tier` and `--purpose` went: the starter names the profile. */
function profileChosen(flag: string): string {
	return `${flag} はなくなりました。プロファイルは、${PROFILE_CHOSEN_BY}で選んで ${NAME_THE_PROFILE}`;
}

/** Flags DevHub no longer takes, each refused with where its job went. */
export const RETIRED_FLAGS: Readonly<Record<string, () => string>> = {
	"--tier": () => profileChosen("--tier"),
	"--purpose": () => profileChosen("--purpose"),
	"--memo": () => `--memo ${MEMO_GONE}メンバーにはプロンプトで伝えてください。`,
	"--clear-memo": () => `--clear-memo ${MEMO_GONE}`,
	"--add": () =>
		`--add はなくなりました。エスカレーションの文面には書き足しません: 文面を変えるなら ${RAISE_NEW}。`,
	"--replaces": () =>
		"--replaces はなくなりました。上げたものは番が終わるまでタスクの下書きなので、置き換えるものはありません。下書きは escalation edit <id> --title <t> --body - で直し、取り下げたものは同じ文面のまま escalation reraise <id> で上げ直すか、文面を変えて escalation new で新しく上げてください。",
	"--prompt-extra": () =>
		"--prompt-extra はなくなりました。始めたエージェントに伝える言葉は --prompt <text>|- に 1 つにまとめて渡してください。",
	"--gui": () => presentationChosen("--gui"),
	"--tui": () => presentationChosen("--tui"),
};

/**
 * `--gui` and `--tui`, gone: DevHub starts
 * every agent as a GUI wherever its profile's kind has one, and a `custom`
 * profile as a terminal. Nothing chooses it, so the flag is not taken.
 */
function presentationChosen(flag: "--gui" | "--tui"): string {
	return `${flag} はなくなりました。GUI か TUI かは DevHub がプロファイルの種類で決めます (GUI のある種類は GUI、${TUI_BY_KIND})。${flag} を外して、同じコマンドをもう一度実行してください。`;
}

/**
 * Flags of other commands, refused where they are no flag with where they
 * go (`task new --meta parent=` was refused
 * with no word of where --meta belongs).
 */
const MISPLACED_FLAGS: Readonly<Record<string, string>> = {
	"--tab":
		"--tab を取るのは、1 つのタブに働く browser の動詞だけです。タブを選ぶ・閉じるなら tabs select <index>、tabs close <index> と番号で、run なら先に tabs select <index> で選び、ask なら頼む文に書いてください。ブラウザ全体について答えるもの (status、log、downloads、tabs list、cdp-endpoint) には要りません。",
	"--meta":
		"--meta はこのコマンドには付けられません。--meta KEY=VALUE を付けるのは、始めるエージェントに印を付ける agent new、issue assign と、印で絞る agent list、session list です (動いているエージェントの印は agent meta で変えます)。task new などタスクのコマンドには要りません。リーダーの側から始めたエージェントの parent は DevHub が付けます。",
};

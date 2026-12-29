/**
 * How main takes what a page or a phone gave (`Heard`, `calls.ts`), and what
 * the `devhub` command sent (`main/cli/protocol.ts`): each
 * value by a `Take`, which answers it as it is meant or throws what it should
 * have been. What a page sends is declared by its take, and its type is read
 * off that (`Taken`), so that the two are one declaration; what the model has
 * a type and a check of its own for is taken by that check (`by`, `made`).
 *
 * A take answers what it names and nothing else: a field nobody declared is
 * left out. What it throws says what is wrong and never what was given.
 */

import { isAbsolutePath } from "../model/pathNames.js";
import { isWhole } from "../model/wholeNumber.js";
import { finiteNumber } from "../model/jsonValue.js";
import { isOneOf } from "../model/oneOf.js";
import { isBrowserTabId } from "../model/browserTabId.js";
import { pendingId } from "../model/conversation.js";
import { confirmationId } from "../model/intents.js";
import type { Flat } from "../model/mutable.js";
import { isRecord } from "../model/record.js";
import { isSettingValue, type SettingValue } from "../model/settingLayers.js";
import type { MachineId } from "../model/machineId.js";
import {
	sessionId,
	agentId,
	workspaceId,
	agentProfileId,
} from "../model/ids.js";
import type { RequestedLocation } from "../model/location.js";
import { isMachineId } from "../model/machineId.js";
import {
	escalationId,
	taskId,
	type EscalationId,
	type TaskId,
	troubleId,
	type TroubleId,
} from "../model/orchestrationIds.js";
import { type NoticeButton, type Wording, wordingIn } from "../model/notice.js";

/** A value a page gave, which is `what`, as it is meant; or a throw. */
export type Take<T> = (given: unknown, what: string) => T;

/** What a take answers. */
export type Taken<X> = X extends Take<infer T> ? T : never;

/**
 * What was given is not what it is meant to be: DevHub's own fault, whichever
 * part of it gave it. `takes` says it was a page. The one other giver, the
 * `devhub` command on its socket, is told in its own words
 * (`main/cli/protocol.ts`).
 */
export class Malformed extends Error {
	constructor(
		readonly what: string,
		readonly meant: string,
		giver = "",
	) {
		super(
			`${what} is not ${meant}; nothing was done. ${giver}It is a fault of DevHub's own.`,
		);
	}
}

/** What a member is given, in order: the name of each and its take. */
export type NamedTakes<A extends readonly unknown[]> = {
	readonly [K in keyof A]-?: readonly [name: string, take: Take<A[K]>];
};

/**
 * What a member hears of what a page gives it.
 *
 * `heard: takes(["agentId", agent], ["on", flag])`
 */
export function takes<A extends readonly unknown[]>(
	...each: NamedTakes<A>
): (given: readonly unknown[]) => A {
	const all = each as readonly (readonly [string, Take<unknown>])[];
	return (given) => {
		try {
			return all.map(([name, take], at) =>
				take(given[at], name),
			) as unknown as A;
		} catch (error) {
			if (!(error instanceof Malformed)) throw error;
			throw new Malformed(
				error.what,
				error.meant,
				"A page of DevHub's asked it so. ",
			);
		}
	};
}

export const text: Take<string> = (given, what) => {
	if (typeof given !== "string") throw new Malformed(what, "text");
	return given;
};

/** Text, and not an empty one: an id, a name. */
export const named: Take<string> = (given, what) => {
	if (text(given, what) === "") throw new Malformed(what, "a name");
	return given as string;
};

export const flag: Take<boolean> = (given, what) => {
	if (typeof given !== "boolean") throw new Malformed(what, "true or false");
	return given;
};

export const finite: Take<number> = (given, what) => {
	const number = finiteNumber(given);
	if (number === undefined) throw new Malformed(what, "a number");
	return number;
};

/** How many of something there are, one at least. */
export const count: Take<number> = (given, what) => {
	if (!isWhole(given, 1))
		throw new Malformed(what, "a whole number of 1 or more");
	return given;
};

/** The number of something: a task, a list, a tab. */
export const whole: Take<number> = (given, what) => {
	if (!Number.isSafeInteger(given)) throw new Malformed(what, "a whole number");
	return given as number;
};

/** A whole number from `least` to `most`. */
export const between = (least: number, most: number): Take<number> =>
	such(
		whole,
		(given) => given >= least && given <= most,
		`a whole number from ${String(least)} to ${String(most)}`,
	);

/** What only the page that gave it reads, as it came. */
export const anything: Take<unknown> = (given) => given;

/** A single value, as a setting has one. */
export const scalar: Take<SettingValue> = (given, what) => {
	if (!isSettingValue(given))
		throw new Malformed(what, "text, a number, true or false");
	return given;
};

export const bytes: Take<Uint8Array> = (given, what) => {
	if (!(given instanceof Uint8Array)) throw new Malformed(what, "bytes");
	return given;
};

/** One of `values`, which are told in the refusal. */
export function oneOf<const T extends string | number | boolean>(
	...values: readonly T[]
): Take<T> {
	return (given, what) => {
		if (!isOneOf(values, given))
			throw new Malformed(what, `one of ${values.map(String).join(", ")}`);
		return given as T;
	};
}

/** What the model's own check says it is. `meant`: what that is, in a refusal. */
export function by<T>(
	is: (given: unknown) => given is T,
	meant: string,
): Take<T> {
	return (given, what) => {
		if (!is(given)) throw new Malformed(what, meant);
		return given;
	};
}

/** What `take` answers, where it is such as `is` says. `meant`: what that is, in a refusal. */
export function such<T, U extends T>(
	take: Take<T>,
	is: (taken: T) => taken is U,
	meant: string,
): Take<U>;
export function such<T>(
	take: Take<T>,
	is: (taken: T) => boolean,
	meant: string,
): Take<T>;
export function such<T>(
	take: Take<T>,
	is: (taken: T) => boolean,
	meant: string,
): Take<T> {
	return (given, what) => {
		const taken = take(given, what);
		if (!is(taken)) throw new Malformed(what, meant);
		return taken;
	};
}

/** A path from a machine's root. */
export const absolutePath: Take<string> = such(
	text,
	isAbsolutePath,
	"an absolute path",
);

/** Text of at most `limit` characters. */
export const upTo = (limit: number): Take<string> =>
	such(
		text,
		(given) => given.length <= limit,
		`at most ${String(limit)} characters`,
	);

/**
 * What the model's own reading makes of it; one that answers `undefined` or
 * throws refuses it. `meant`: what it is, in a refusal.
 */
export function readBy<T>(
	read: (given: unknown) => T | undefined,
	meant: string,
): Take<T> {
	return (given, what) => {
		let is: T | undefined;
		try {
			is = read(given);
		} catch {
			// Its own words may quote what was given.
		}
		if (is === undefined) throw new Malformed(what, meant);
		return is;
	};
}

/** What the model makes of the text (an id), or refuses to. */
export function made<T>(make: (raw: string) => T, meant: string): Take<T> {
	const read = readBy((raw) => make(raw as string), meant);
	return (given, what) => read(text(given, what), what);
}

/** What `take` answers, or `null`, which says there is none. */
export function nullable<T>(take: Take<T>): Take<T | null> {
	return (given, what) => (given === null ? null : take(given, what));
}

/** What the first of `each` that takes it answers. `meant`: what it is, in a refusal. */
export function either<const E extends readonly Take<unknown>[]>(
	meant: string,
	...each: E
): Take<Taken<E[number]>> {
	return readBy((given) => {
		for (const take of each)
			try {
				return take(given, "") as Taken<E[number]>;
			} catch {
				// Not this one.
			}
		return undefined;
	}, meant);
}

export function listOf<T>(take: Take<T>): Take<readonly T[]> {
	return (given, what) => {
		if (!Array.isArray(given)) throw new Malformed(what, "a list");
		return given.map((one, at) => take(one, `${what}[${String(at)}]`));
	};
}

/** A take of what may be left out; a record leaves its field out then. */
interface Optional<T> extends Take<T | undefined> {
	readonly optional: true;
}

export function optional<T>(take: Take<T>): Optional<T> {
	return Object.assign(
		(given: unknown, what: string) =>
			given === undefined ? undefined : take(given, what),
		{ optional: true as const },
	);
}

type Shape = Readonly<Record<string, Take<unknown>>>;
type Optionals<S> = {
	[K in keyof S]: S[K] extends { readonly optional: true } ? K : never;
}[keyof S];

/** The record its fields' takes make. */
export type RecordOf<S> = Flat<
	{ readonly [K in Exclude<keyof S, Optionals<S>>]: Taken<S[K]> } & {
		readonly [K in Optionals<S>]?: Exclude<Taken<S[K]>, undefined>;
	}
>;

/** An object of these fields. */
export function record<const S extends Shape>(fields: S): Take<RecordOf<S>> {
	const each = Object.entries(fields);
	return (given, what) => {
		if (!isRecord(given)) throw new Malformed(what, "an object");
		const made: Record<string, unknown> = {};
		for (const [name, take] of each) {
			const value = take(
				(given as Readonly<Record<string, unknown>>)[name],
				`${what}.${name}`,
			);
			if (value !== undefined) made[name] = value;
		}
		return made as RecordOf<S>;
	};
}

/** An object of these fields and no other: one more of them refuses it. */
export function exactly<const S extends Shape>(fields: S): Take<RecordOf<S>> {
	const take = record(fields);
	return (given, what) => {
		const made = take(given, what);
		if (
			!Object.keys(given as object).every((name) => Object.hasOwn(fields, name))
		)
			throw new Malformed(what, `of ${Object.keys(fields).join(", ")} alone`);
		return made;
	};
}

/**
 * An object that `T` says, where the model's type is what a page sends: each
 * of its fields has a take, or it does not compile.
 */
export const recordOf = <T extends object>(fields: {
	readonly [K in keyof T]-?: Take<T[K]>;
}): Take<T> => record(fields as unknown as Shape) as Take<T>;

/** An object of any names, each with what `take` answers. */
export function mapOf<T>(take: Take<T>): Take<Readonly<Record<string, T>>> {
	return (given, what) => {
		if (!isRecord(given)) throw new Malformed(what, "an object");
		return Object.fromEntries(
			// A name is the page's: it is not said.
			Object.entries(given).map(([name, one]) => [
				name,
				take(one, `a value of ${what}`),
			]),
		);
	};
}

/** The kinds of one thing, each by its own fields beside the one that says which. */
export type KindsOf<Tag extends string, K> = {
	[One in keyof K]: Flat<{ [T in Tag]: One } & RecordOf<K[One]>>;
}[keyof K];

/** One of several kinds of object, told apart by its `tag`; `of`: how each is read (`exactly`: with no field but its own). */
export function kinds<
	const Tag extends string,
	const K extends Readonly<Record<string, Shape>>,
>(
	tag: Tag,
	each: K,
	of: typeof record | typeof exactly = record,
): Take<KindsOf<Tag, K>> {
	const which = oneOf(...Object.keys(each));
	const takesOf = new Map(
		Object.entries(each).map(([kind, fields]) => [
			kind,
			of({ [tag]: which, ...fields }),
		]),
	);
	return (given, what) => {
		const kind = which(
			(given as Readonly<Record<string, unknown>> | null | undefined)?.[tag],
			`${what}.${tag}`,
		);
		return takesOf.get(kind)!(given, what) as KindsOf<Tag, K>;
	};
}

/**
 * One of the kinds `T` says, where the model's type is what a page sends:
 * each kind is there with a take for each of its fields, or it does not
 * compile.
 */
export const kindsOf = <
	T extends { readonly [K in Tag]: string },
	const Tag extends string,
>(
	tag: Tag,
	each: {
		readonly [One in T[Tag]]: {
			readonly [F in Exclude<
				keyof Extract<T, Readonly<Record<Tag, One>>>,
				Tag
			>]-?: Take<Extract<T, Readonly<Record<Tag, One>>>[F]>;
		};
	},
	of?: typeof exactly,
): Take<T> =>
	kinds(tag, each as unknown as Readonly<Record<string, Shape>>, of) as Take<T>;

/** The words of a notice. */
export const wording = readBy(wordingIn, "a notice's words");

/** A notice's words, with these fields beside them. */
export function noticeWith<const S extends Shape>(
	fields: S,
): Take<Wording & RecordOf<S>> {
	const beside = record(fields);
	return (given, what) => ({ ...wording(given, what), ...beside(given, what) });
}

/** A notice's button. */
export const noticeButton = recordOf<NoticeButton>({
	label: text,
	copies: optional(oneOf(true)),
});

/** One of DevHub's Agents, by its id. */
export const agent = made(agentId, "an Agent's id");

/** An Agent profile, by its id. */
export const agentProfile = made(agentProfileId, "an Agent profile's id");

/** A question asked before something is ended. */
export const confirmation = made(confirmationId, "a question's id");

/** A message held for an Agent. */
export const pending = made(pendingId, "a held message's id");

/** A tab of a Workspace's browser, by its number. */
export const browserTabId = such(
	whole,
	isBrowserTabId,
	"a browser tab's number",
);

/** One of DevHub's Workspaces, by its id. */
export const workspace = made(workspaceId, "a Workspace's id");

/** An earlier session of an Agent's CLI. */
export const session = made(sessionId, "a session's id");

/** One of the Orchestrator's, by its number: a task (`#N`), an escalation (`!N`), a trouble. */
export const task: Take<TaskId> = (given, what) => taskId(count(given, what));
export const escalation: Take<EscalationId> = (given, what) =>
	escalationId(count(given, what));
export const trouble: Take<TroubleId> = (given, what) =>
	troubleId(count(given, what));

/** A machine DevHub knows, by its key. */
export const machine: Take<MachineId> = by(isMachineId, "a machine");

/**
 * A folder and the machine it is on, as asked for: `requestedLocation` or
 * `workspaceLocation` makes a place of it, or says why it is none.
 */
export const place: Take<RequestedLocation> = kinds("kind", {
	local: { path: text },
	ssh: { host: text, path: text },
});

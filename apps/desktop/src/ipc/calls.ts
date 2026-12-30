/**
 * What a page and main say to each other, declared once
 * (`docs/window-and-pages.md`, "What a page and main say to each other is
 * declared once"): each by its name, what it carries, and how main checks what
 * it was given.
 */

type AnyCall = (...given: never[]) => unknown;

/**
 * What main hears of what a page gave. It is where arguments are checked:
 * main answers with what this returns, and one that throws refuses what was
 * asked before anything is done. What it throws says what is wrong and never
 * what was given, which may be a password.
 */
type Heard<A extends readonly unknown[]> = (given: readonly unknown[]) => A;

/** Something a page asks of main, and is answered. */
export interface Call<
	S extends AnyCall,
	G extends readonly unknown[] = Parameters<S>,
> {
	readonly kind: "call";
	readonly heard: Heard<G>;
	/**
	 * What a phone does with it (`docs/web-ui.md`): it only `reads`, and may
	 * be asked for as often as it takes, or it `acts`, and is done once. One
	 * that does not say is not the phone's, and is refused to it.
	 */
	readonly phone?: PhoneUse;
	/**
	 * The page goes on from what main showed by it (a pane made, a Workspace
	 * on screen): its answer comes once the page has heard all that main said
	 * before it. Electron keeps what main says in order, and an answer in no
	 * order with that: it overtakes it (`SAID_CALLS`).
	 */
	readonly afterSaid?: true;
	readonly signature?: S;
}

/** Something a page tells main, which nobody answers. */
export interface Send<S extends AnyCall> {
	readonly kind: "send";
	readonly heard: Heard<Parameters<S>>;
	/**
	 * The signature: a type only, never there. So is every other `signature` and
	 * `carries` here.
	 */
	readonly signature?: S;
}

/**
 * Something main tells a page. It is no phone's: one said while the phone is
 * out of touch would be missed for good, so what a phone hears is a `state`.
 */
export interface Push<T> {
	readonly kind: "push";
	readonly phone?: undefined;
	readonly carries?: (value: T) => void;
}

/**
 * Something that stands, which main tells a page: as it is when the page begins
 * to listen, then each time it changes, both on the member's channel. Asking is
 * no second member beside it: an answer is in no order with what main tells.
 *
 * `undefined` is that there is nothing to say yet; the page hears it once there
 * is.
 */
export interface State<T> {
	readonly kind: "state";
	/** Whether a phone `hears` it too: one that does not say is not told it. */
	readonly phone?: "hears";
	/**
	 * A field of it that moves with changes it does not show, so that two
	 * readings that differ in it alone are the same and are told once.
	 */
	readonly aside?: string;
	readonly carries?: (value: T) => void;
}

interface StateSaid<T> {
	readonly aside?: keyof T & string;
}

export type PhoneUse = "reads" | "acts";

type Phones = { readonly phone: PhoneUse | "hears" };

export const isPhones = <M extends { readonly phone?: unknown }>(
	member: M,
): member is M & { readonly phone: NonNullable<M["phone"]> } =>
	member.phone !== undefined;

type Declared =
	| {
			readonly kind: "call" | "send";
			readonly heard: Heard<readonly unknown[]>;
			readonly phone?: PhoneUse;
			readonly afterSaid?: true;
	  }
	| { readonly kind: "push"; readonly phone?: undefined }
	| {
			readonly kind: "state";
			readonly phone?: "hears";
			readonly aside?: string;
	  };

/**
 * Declare a call by its signature, as the page spells it: `call<(pid: number)
 * => void>({ … })`. `G`: what main hears of it, where that is not what the
 * page has: what was still being made.
 */
export function call<
	S extends AnyCall,
	G extends readonly unknown[] = Parameters<S>,
>(
	declared: Pick<Call<S, G>, "heard" | "afterSaid"> & {
		readonly phone?: undefined;
	},
): Call<S, G>;
export function call<
	S extends AnyCall,
	G extends readonly unknown[] = Parameters<S>,
>(
	declared: Pick<Call<S, G>, "heard"> & { readonly phone: PhoneUse },
): Call<S, G> & Phones;
export function call<
	S extends AnyCall,
	G extends readonly unknown[] = Parameters<S>,
>(declared: Pick<Call<S, G>, "heard" | "phone" | "afterSaid">): Call<S, G> {
	return { kind: "call", ...declared };
}

export const reads = <D>(declared: D): D & { readonly phone: "reads" } => ({
	...declared,
	phone: "reads",
});
export const acts = <D>(declared: D): D & { readonly phone: "acts" } => ({
	...declared,
	phone: "acts",
});

export function send<S extends (...given: never[]) => void>(
	declared: Omit<Send<S>, "kind">,
): Send<S> {
	return { kind: "send", ...declared };
}

export function push<T>(): Push<T> {
	return { kind: "push" };
}

export function state<T>(declared?: StateSaid<T>): State<T>;
export function state<T>(
	declared: StateSaid<T> & { readonly phone: "hears" },
): State<T> & Phones;
export function state<T>(
	declared: StateSaid<T> & Pick<State<T>, "phone"> = {},
): State<T> {
	return { kind: "state", ...declared };
}

export const nothing = (): [] => [];

/**
 * Which instance of it a region is, it says itself
 * (`main/shell/regionInstances.ts`).
 */
export const PAGE_REGIONS = ["pageHost", "editor"] as const;
export type RegionKind = (typeof PAGE_REGIONS)[number];

/** A phone, by its stream or by its sign-in. */
export type PhoneAsker = "stream" | "phone";

/**
 * Who asks a family, where main has to know:
 *
 * - `window`: the window's document alone. Another of DevHub's pages is
 *   refused before anything is heard;
 * - `settings`: the Settings window's page alone, in the same way;
 * - `page`: any page that has it, and its answers are told which;
 * - a region: one instance of it, which its answers are told. What it asks
 *   and what it is told both name the instance, before anything else;
 * - `stream`: a phone's page, by the stream it has open, which its answers are
 *   told (`main/web/phoneStream.ts`);
 * - `phone`: a phone's page, by its sign-in, which its answers are told: what
 *   is held for a phone outlives its stream, which breaks as it is locked.
 *
 * A phone is none of the others, so nothing of their families is a phone's.
 */
export type Asker = "window" | "settings" | "page" | RegionKind | PhoneAsker;

interface Crossing<By extends Asker | undefined> {
	readonly channel: string;
	readonly asker: By;
}

export type Family<
	C = Readonly<Record<string, Declared>>,
	By extends Asker | undefined = Asker | undefined,
> = {
	readonly [K in keyof C]: C[K] & Crossing<By>;
};

type NoPhones<C> = {
	readonly [K in keyof C]: C[K] extends Phones ? never : C[K];
};

export type Pushed<T> = Push<T> & Pick<Crossing<undefined>, "channel">;

/**
 * Declare a family. Its name is its own among the families: a channel
 * answered twice is refused by Electron as main starts.
 */
export function family<C extends Readonly<Record<string, Declared>>>(
	name: string,
	members: C,
): Family<C, undefined>;
export function family<
	C extends Readonly<Record<string, Declared>>,
	By extends Asker,
>(
	name: string,
	members: C & (By extends PhoneAsker ? C : NoPhones<C>),
	asker: By,
): Family<C, By>;
export function family(
	name: string,
	members: Readonly<Record<string, Declared>>,
	asker?: Asker,
): Family {
	return Object.fromEntries(
		Object.entries(members).map(([member, declared]) => [
			member,
			{ ...declared, channel: `devhub:${name}:${member}`, asker },
		]),
	);
}

export type SignatureOf<D> =
	D extends Call<infer S, infer _> ? S : D extends Send<infer S> ? S : never;

export type HeardOf<D> = D extends {
	readonly heard: (
		given: readonly unknown[],
	) => infer G extends readonly unknown[];
}
	? G
	: never;

/**
 * A family as its page has it. Listening to a push or a state answers how to
 * stop.
 */
export type Bridge<F> = {
	readonly [K in keyof F]: F[K] extends Push<infer T> | State<infer T>
		? (listener: (value: T) => void) => () => void
		: F[K] extends Send<infer S>
			? (...given: Parameters<S>) => void
			: (
					...given: Parameters<SignatureOf<F[K]>>
				) => Promise<Awaited<ReturnType<SignatureOf<F[K]>>>>;
};

export type PhonePart<F> = Bridge<{
	readonly [K in keyof F as F[K] extends Phones ? K : never]: F[K];
}>;

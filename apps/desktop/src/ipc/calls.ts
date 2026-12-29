/**
 * What a page and main say to each other, declared once: each by its name,
 * what it carries, and how main checks what it was given.
 *
 * A family is what one part of a page says, declared beside the types it
 * carries (`TASK_MANAGER_CALLS`, `ipc/taskManager.ts`), of four kinds:
 *
 * - a `call`: the page asks, and main answers;
 * - a `send`: the page tells main, and nobody answers;
 * - a `push`: main tells the page, which listens;
 * - a `state`: something that stands. The page listens, and is told it as it
 *   is then and each time it changes.
 *
 * Nothing else says them again; each side derives its own from the family:
 *
 * - the page's type: `Bridge<typeof TASK_MANAGER_CALLS>`;
 * - the page's half itself: `familyBridge`, in its preload
 *   (`preload/bridge.ts`). A preload names the families its page has, and a
 *   family it does not name is absent from the page;
 * - main's answers: `answerCalls` (`main/pageIpc.ts`), one for each call,
 *   each send and each state, or it does not compile;
 * - the channel, from the family's name and the member's;
 * - what of it a phone may reach, and the phone's half of it: `PhonePart`
 *   (`ipc/phone.ts`).
 */

/** What a page spells and what it is answered, as a function's type. */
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
	/** The signature: a type only, never there. */
	readonly signature?: S;
}

/** Something a page tells main, which nobody answers. */
export interface Send<S extends AnyCall> {
	readonly kind: "send";
	readonly heard: Heard<Parameters<S>>;
	/** The signature: a type only, never there. */
	readonly signature?: S;
}

/**
 * Something main tells a page. It is no phone's: one said while the phone is
 * out of touch would be missed for good, so what a phone hears is a `state`.
 */
export interface Push<T> {
	readonly kind: "push";
	readonly phone?: undefined;
	/** What it carries: a type only, never there. */
	readonly carries?: (value: T) => void;
}

/**
 * Something that stands, which main tells a page: as it is when the page
 * begins to listen, then each time it changes.
 *
 * Both come the same way, on the member's channel, in the order main says
 * them. So a page that listens misses no change, and never hears an older
 * value after a newer one; an answer to a call has no such order with what
 * main tells, which is why asking is not a second member beside this one. A
 * page that starts over begins to listen again, and is told it as it stands
 * by then.
 *
 * How it stands is said once, by its answer (`answerCalls`): at once, or as a
 * promise where it is a page's alone and read from elsewhere. That is read
 * again when it changes meanwhile, so a change never overtakes it
 * (`main/pageStates.ts`). Whoever moves it says
 * only that it changed (`changed`, `main/pageStates.ts`), and it is read
 * again. `undefined` is that there is nothing to say yet; the page hears it
 * once there is.
 *
 * A phone's page begins to listen as its stream opens
 * (`main/web/webServer.ts`), to every state that is the phone's at once.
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
	/** What it is: a type only, never there. */
	readonly carries?: (value: T) => void;
}

/** What a state is declared with. */
interface StateSaid<T> {
	readonly aside?: keyof T & string;
}

/** What a phone may do with a call: read, or act. */
export type PhoneUse = "reads" | "acts";

/** A member that says it is a phone's too. */
type Phones = { readonly phone: PhoneUse | "hears" };

/** One member of a family, whichever it is. */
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
>(declared: {
	readonly heard: Heard<G>;
	readonly phone?: undefined;
	readonly afterSaid?: true;
}): Call<S, G>;
/** Declare a call a phone may make too. */
export function call<
	S extends AnyCall,
	G extends readonly unknown[] = Parameters<S>,
>(declared: {
	readonly heard: Heard<G>;
	readonly phone: PhoneUse;
}): Call<S, G> & Phones;
export function call<
	S extends AnyCall,
	G extends readonly unknown[] = Parameters<S>,
>(declared: Pick<Call<S, G>, "heard" | "phone" | "afterSaid">): Call<S, G> {
	return { kind: "call", ...declared };
}

/** What a phone's page only reads: asked for as often as it takes. */
export const reads = <D>(declared: D): D & { readonly phone: "reads" } => ({
	...declared,
	phone: "reads",
});
/** What a phone's page has done, once. */
export const acts = <D>(declared: D): D & { readonly phone: "acts" } => ({
	...declared,
	phone: "acts",
});

/** Declare a send by its signature, as the page spells it. */
export function send<S extends (...given: never[]) => void>(
	declared: Omit<Send<S>, "kind">,
): Send<S> {
	return { kind: "send", ...declared };
}

/** Declare a push by what it carries: the page's member takes its listener. */
export function push<T>(): Push<T> {
	return { kind: "push" };
}

/** Declare a state by what it is: the page's member takes its listener. */
export function state<T>(declared?: StateSaid<T>): State<T>;
/** Declare a state a phone's page hears too. */
export function state<T>(
	declared: StateSaid<T> & { readonly phone: "hears" },
): State<T> & Phones;
export function state<T>(
	declared: StateSaid<T> & Pick<State<T>, "phone"> = {},
): State<T> {
	return { kind: "state", ...declared };
}

/** It is given nothing, and main hears nothing. */
export const nothing = (): [] => [];

/**
 * The regions of the window's document that main keeps apart by instance
 * (`main/shell/regionInstances.ts`): the document is the page of them all,
 * so each says which it is.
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

/** What a member of a family carries beside what it was declared with. */
interface Crossing<By extends Asker | undefined> {
	readonly channel: string;
	readonly asker: By;
}

/** A family's members by name, each with the channel it crosses on. */
export type Family<
	C = Readonly<Record<string, Declared>>,
	By extends Asker | undefined = Asker | undefined,
> = {
	readonly [K in keyof C]: C[K] & Crossing<By>;
};

/** Members none of which is a phone's. */
type NoPhones<C> = {
	readonly [K in keyof C]: C[K] extends Phones ? never : C[K];
};

/** What main says of a push: its channel, and the type of what it carries. */
export type Pushed<T> = Push<T> & Pick<Crossing<undefined>, "channel">;

/**
 * Declare a family. Its name is its own among the families: a channel
 * answered twice is refused by Electron as main starts.
 */
export function family<C extends Readonly<Record<string, Declared>>>(
	name: string,
	members: C,
): Family<C, undefined>;
/** Declare a family whose answers have to know who asks. */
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

/** What a page asks with, and what it is answered. */
export type SignatureOf<D> =
	D extends Call<infer S, infer _> ? S : D extends Send<infer S> ? S : never;

/** What main hears of it. */
export type HeardOf<D> = D extends {
	readonly heard: (
		given: readonly unknown[],
	) => infer G extends readonly unknown[];
}
	? G
	: never;

/**
 * A family as its page has it, by name: a call answered once main has, a
 * send that is gone once made, a push or a state as the way to listen to
 * it, which answers how to stop.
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

/** What of a family is a phone's, as the phone's page has it: what says so, and nothing else. */
export type PhonePart<F> = Bridge<{
	readonly [K in keyof F as F[K] extends Phones ? K : never]: F[K];
}>;

/**
 * DevHub's IPC, heard from DevHub's own pages only (`docs/browser.md`,
 * "Worlds"; `docs/window-and-pages.md`).
 *
 * Electron's `ipcMain` is global: a handler registered on it answers every
 * renderer that can call `ipcRenderer`, whichever web contents it is.
 * Measured on this Electron, code run in a browser tab's preload world (when
 * tabs had one) invoked a handler on `ipcMain` by name and was answered. So
 * nothing in DevHub registers on `ipcMain` itself: every handler goes
 * through `pageIpc`, which answers a sender only when it is one of DevHub's
 * pages, and refuses any other before the handler runs. One guard, here, not
 * one per handler; and a test (`pageIpc.test.ts`) fails on any main-process
 * file that reaches `ipcMain` another way.
 *
 * A DevHub page is the main frame of a web contents in the default session,
 * showing a document of DevHub's own scheme (`devhub-app://shell`,
 * `shell/shellPageProtocol.ts`). A browser tab is a view's web contents
 * in another session (the browser's profile, a secret container's, a local
 * folder's; `browser/tabViews.ts` makes no other) whose one preload uses no
 * IPC (`preload/tabPage.ts`), and a
 * frame inside a page (an extension's, the diagrams frame) is not its main
 * frame: neither is answered.
 *
 * It is also the one place a handler's failure is worded for the page: every
 * throw crosses as a named failure (`model/failure.ts`): a refusal as its
 * words for the person, and a throw nobody worded as the one sentence that
 * says so, its own words with it for 「詳細をコピー」 (`requestFailure`).
 */

import { isDevhubPage } from "../model/origins.js";
import type { WebSessionId } from "./web/webSessions.js";
import {
	type Asker,
	type Family,
	type HeardOf,
	type Push,
	PAGE_REGIONS,
	type RegionKind,
	type SignatureOf,
	type State,
} from "../ipc/calls.js";
import type { CancelledAnswer } from "../ipc/cancelledAnswer.js";
import { requestAnswered } from "./perfRecorder.js";
import {
	failureText,
	failureStack,
	isCancellation,
	namedFailure,
	NamedFailure,
	saysItself,
} from "../model/failure.js";
import type { Readout } from "../model/appError.js";
import { InvariantViolation } from "../model/invariant.js";
import { Refusal } from "../model/refusal.js";
import { electron } from "./electron.js";
import { handedOut } from "./secrets/handedOut.js";
import { isStateChannel, PageState } from "./pageStates.js";
import { startGate } from "./startGate.js";
import { pagesClosed, saidAsQuit } from "./shell/lifecycle.js";
import { RegionGone, type RegionInstance } from "./shell/regionInstances.js";
import type { PhoneStream } from "./web/phoneStream.js";

type IpcMain = Electron.IpcMain;
export type InvokeListener = Parameters<IpcMain["handle"]>[1];
type EventListener = Parameters<IpcMain["on"]>[1];

/** What the guard reads of an IPC event. */
export interface IpcSender {
	readonly sender: {
		readonly session: unknown;
		readonly mainFrame: unknown;
	};
	readonly senderFrame: { readonly url: string } | null;
}

/**
 * Keep an ask that cannot be answered yet: `serve` is run once it can be.
 * False: it is answered now.
 */
type HeldAsk = (
	channel: string,
	given: readonly unknown[],
	serve: () => void,
) => boolean;

/** The registrations DevHub makes: Electron's `ipcMain`, guarded. */
export type PageIpc = Pick<
	IpcMain,
	"handle" | "on" | "removeHandler" | "removeListener" | "off"
>;
/** What a family of calls is answered on: a page's, or a phone's (`phoneIpc`). */
export type PageAnswers = Pick<PageIpc, "handle" | "on">;

/**
 * Whether an IPC event came from one of DevHub's own pages: the main frame
 * of a web contents in `defaultSession`, at `devhub-app://shell/…`.
 */
export function isFromDevhubPage(
	event: IpcSender,
	defaultSession: unknown = electron.session.defaultSession,
): boolean {
	try {
		const frame = event.senderFrame;
		if (frame === null || frame === undefined) return false;
		if (frame !== event.sender.mainFrame) return false;
		if (event.sender.session !== defaultSession) return false;
		return isDevhubPage(frame.url);
	} catch {
		// A frame or a web contents already gone: not a page to answer.
		return false;
	}
}

const warnOfAlone = (channel: string, whose: string) => {
	console.warn(`[devhub] ipc: refused ${channel}: not ${whose}`);
};

/** What a refused invoke says to the renderer that made it. */
export function refusedSenderMessage(channel: string): string {
	return `${channel} is DevHub's own: only DevHub's pages may ask it.`;
}

/**
 * A request's failure as the page is told it (`errorWire`): itself when it is
 * a named failure already, a refusal's words for the person, else DevHub's
 * sentence for what it did not expect. What the program itself said goes with
 * it as its `technical`, never in a sentence, and to the log with the
 * channel that failed. The phone's server (`web/webServer.ts`) answers with
 * it too, so there is one wording. Its words are masked
 * (`secrets/handedOut.ts`): they are drawn, kept and copied.
 */
export function requestFailure(error: unknown, channel: string): NamedFailure {
	// Which channel is the program's word: on the log, not in the sentence.
	if (!saysItself(error))
		console.error(
			`[devhub] the ${channel} request failed:`,
			failureStack(error),
		);
	const failure = namedFailure(error);
	const wire = handedOut.masked(failure.wire);
	if (error instanceof Refusal && wire.technical !== undefined)
		console.warn(
			`[devhub] the ${channel} request was refused:`,
			wire.technical,
		);
	return wire === failure.wire
		? failure
		: new NamedFailure(wire, { cause: error });
}

/**
 * What `read` comes to for the state it is of, or why it does not
 * (`Readout`): the page that waits for it says so, and offers it again.
 */
export async function readout<T>(
	of: { readonly channel: string },
	read: () => Promise<T>,
): Promise<Readout<T>> {
	try {
		return { value: await read() };
	} catch (error) {
		return { unread: requestFailure(error, of.channel).wire };
	}
}

/**
 * `listener`, with every throw a named failure (`requestFailure`).
 */
function named(
	channel: string,
	listener: InvokeListener,
	late: (channel: string, gone: RegionGone) => void,
	asQuit: (ended: string) => boolean,
): InvokeListener {
	return async (event, ...args) => {
		try {
			return (await listener(event, ...args)) as unknown;
		} catch (error: unknown) {
			// The region that asked is going: nobody is left to answer.
			if (error instanceof RegionGone) {
				late(channel, error);
				return new Promise<never>(() => undefined);
			}
			// A request in flight once the shutdown lets go of the runtimes
			// ends on that (`shell/lifecycle.ts`), and its page is closed to
			// main: nobody is left to answer, and a rejection would be logged
			// by Electron as a handler's failure. Said on the log as the
			// quit's. Before that, a failure is a failure.
			if (
				asQuit(
					`the ${channel} request in flight ended on: ${failureText(error)}`,
				)
			)
				return new Promise<never>(() => undefined);
			throw requestFailure(error, channel);
		}
	};
}

/**
 * `listener` for a page on this machine: a cancelled request is answered as
 * that (`ipc/cancelledAnswer.ts`), since Electron logs a rejection as the
 * handler's fault.
 */
function cancelled(listener: InvokeListener): InvokeListener {
	return async (event, ...args) => {
		try {
			return (await listener(event, ...args)) as unknown;
		} catch (error: unknown) {
			if (!isCancellation(error)) throw error;
			return { devhubCallCancelled: error.message } satisfies CancelledAnswer;
		}
	};
}

/**
 * Where a message's failure goes (`guardIpc`'s `failed`): the person is
 * told, as a request's failure is told its page. Until main has a place to
 * tell them (`reportMessageFailures`), the log.
 */
let messageFailures: ((failure: NamedFailure) => void) | undefined;

/** Tell the person each failure of a page's message (a `send`), from now on. */
export function reportMessageFailures(
	report: (failure: NamedFailure) => void,
): void {
	messageFailures = report;
}

function messageFailed(channel: string, error: unknown): void {
	if (isCancellation(error)) return;
	const failure = requestFailure(error, channel);
	console.error(`[devhub] ipc: ${channel} failed: ${failureStack(error)}`);
	messageFailures?.(failure);
}

function lateForRegion(channel: string, gone: RegionGone): void {
	console.log(`[devhub] ipc: ${channel} late: ${gone.message}; not served`);
}

/**
 * `ipcMain`, with every listener behind `trusted`, and every invoke's failure
 * named (`requestFailure`); one that was cancelled is no failure, and is
 * neither logged nor told (`cancelled`, `messageFailed`). A refused `invoke`
 * rejects; a refused `send` is dropped, and a refused `sendSync` answers
 * `null`, so the sender is not left waiting.
 *
 * A message (a `send`) is answered by nobody, so its listener's throw has
 * nobody to go to but main itself, where it would be an uncaught exception
 * that ends DevHub: one bad message never takes DevHub down. It goes to
 * `failed` instead (logged, and the person told). A request or message of a
 * region main has ended (`RegionGone`, `regionInstances.ts`) is late, not
 * wrong: not served, and said on the log (`late`).
 *
 * Once `closed` (DevHub has closed its pages on the way out,
 * `shell/lifecycle.ts`), nothing is served: the handlers behind this door
 * assume a window and the services the shutdown is letting go of, and a page
 * still talking is one about to be destroyed with its window. A `send` is
 * not delivered, an `invoke` is never answered (its page goes before any
 * answer could reach it, and a refusal would be logged by Electron as a
 * handler's failure), a `sendSync` answers `null`. Each channel is said once
 * on the log (`closedTo`). An `invoke` let in before, whose handler fails
 * once the shutdown lets go of the runtimes (`asQuit`), is not answered
 * either: it ended on the quit, and is said on the log as that.
 *
 * While DevHub starts, what cannot be answered yet waits here (`held`,
 * `startGate.ts`) and is served in order once it can: a handler is never
 * asked for what is not there. A state listened to is never held: it is told
 * what stands, or nothing yet.
 */
export function guardIpc(
	ipcMain: PageIpc,
	trusted: (event: IpcSender) => boolean = (event) => isFromDevhubPage(event),
	refused: (channel: string, event: IpcSender) => void = warnRefused,
	handlers?: Map<string, InvokeListener>,
	closed: () => boolean = () => false,
	closedTo: (channel: string) => void = sayClosed(),
	failed: (channel: string, error: unknown) => void = messageFailed,
	late: (channel: string, gone: RegionGone) => void = lateForRegion,
	asQuit: (ended: string) => boolean = () => false,
	held: HeldAsk = () => false,
): PageIpc {
	const wrapped = new Map<string, Map<EventListener, EventListener>>();
	const wrapInvoke =
		(channel: string, listener: InvokeListener): InvokeListener =>
		(event, ...args) => {
			if (closed()) {
				closedTo(channel);
				return new Promise<never>(() => undefined);
			}
			if (!trusted(event as unknown as IpcSender)) {
				refused(channel, event as unknown as IpcSender);
				throw new Error(refusedSenderMessage(channel));
			}
			const serve = (): unknown => {
				// Timed for the perf record (`perfRecorder.ts`): to its answer.
				const at = Date.now();
				const answered = () => {
					requestAnswered(channel, at, Date.now() - at);
				};
				const answer: unknown = listener(event, ...args);
				if (answer instanceof Promise) void answer.then(answered, answered);
				else answered();
				return answer;
			};
			let resolve!: (answer: unknown) => void;
			const later = new Promise((answered) => {
				resolve = answered;
			});
			return held(channel, args, () => {
				// One that throws at once is a refusal like any other.
				resolve(
					new Promise((served) => {
						served(serve());
					}),
				);
			})
				? later
				: serve();
		};
	const wrapEvent = (
		channel: string,
		listener: EventListener,
	): EventListener => {
		const guarded: EventListener = (event, ...args) => {
			if (closed()) {
				closedTo(channel);
				answerNothing(event);
				return;
			}
			if (!trusted(event as unknown as IpcSender)) {
				refused(channel, event as unknown as IpcSender);
				answerNothing(event);
				return;
			}
			const serve = () => {
				try {
					listener(event, ...args);
				} catch (error: unknown) {
					if (error instanceof RegionGone) late(channel, error);
					else failed(channel, error);
				}
			};
			if (!held(channel, args, serve)) serve();
		};
		let byListener = wrapped.get(channel);
		if (byListener === undefined) {
			byListener = new Map();
			wrapped.set(channel, byListener);
		}
		byListener.set(listener, guarded);
		return guarded;
	};
	const unwrap = (channel: string, listener: EventListener): EventListener => {
		const guarded = wrapped.get(channel)?.get(listener);
		wrapped.get(channel)?.delete(listener);
		return guarded ?? listener;
	};
	const guard: PageIpc = {
		handle: (channel, listener) => {
			const answering = named(channel, listener, late, asQuit);
			handlers?.set(channel, answering);
			ipcMain.handle(channel, wrapInvoke(channel, cancelled(answering)));
		},
		on: (channel, listener) => {
			ipcMain.on(channel, wrapEvent(channel, listener));
			return guard as IpcMain;
		},
		removeHandler: (channel) => {
			handlers?.delete(channel);
			ipcMain.removeHandler(channel);
			// A service let go of once the pages are closed takes its handlers
			// with it; a page still asking on its channel meets the closed door,
			// not Electron's own "No handler registered" (logged as a failure).
			if (closed())
				ipcMain.handle(channel, () => {
					closedTo(channel);
					return new Promise<never>(() => undefined);
				});
		},
		removeListener: (channel, listener) => {
			ipcMain.removeListener(
				channel,
				unwrap(channel, listener as EventListener),
			);
			return guard as IpcMain;
		},
		off: (channel, listener) => {
			ipcMain.off(channel, unwrap(channel, listener as EventListener));
			return guard as IpcMain;
		},
	};
	return guard;
}

/**
 * A `sendSync` waits for its `returnValue`: it is answered `null`. Every
 * `IpcMainEvent` has the property (Electron's typing): for a `sendSync` it is
 * the answer, for a `send` it answers nobody, so the one assignment serves
 * both and nothing can go wrong in it to catch.
 */
function answerNothing(event: { returnValue: unknown }): void {
	event.returnValue = null;
}

/** Each channel a page used after the pages closed, said once. */
function sayClosed(): (channel: string) => void {
	const said = new Set<string>();
	return (channel) => {
		if (said.has(channel)) return;
		said.add(channel);
		console.log(
			`[devhub] quit: ${channel} from a page after DevHub closed its pages: not served`,
		);
	};
}

function warnRefused(channel: string, event: IpcSender): void {
	let from = "a gone frame";
	try {
		from = event.senderFrame?.url ?? from;
	} catch {
		// Gone.
	}
	console.warn(
		`[devhub] ipc: refused ${channel} from ${from}: not a DevHub page`,
	);
}

let shared: PageIpc | undefined;
const sharedHandlers = new Map<string, InvokeListener>();

/** The one way DevHub registers IPC: `ipcMain`, heard from DevHub's pages only. */
export function pageIpc(): PageIpc {
	shared ??= guardIpc(
		electron.ipcMain,
		(event) => isFromDevhubPage(event),
		warnRefused,
		sharedHandlers,
		pagesClosed,
		sayClosed(),
		messageFailed,
		lateForRegion,
		saidAsQuit,
		(channel, given, serve) =>
			!isStateChannel(channel) && startGate.hold({ channel, given }, serve),
	);
	return shared;
}

/** What an answer is told of who asked, before what was heard. */
type Told<By> = By extends "page"
	? [page: Electron.WebContents]
	: By extends "stream"
		? [stream: PhoneStream]
		: By extends "phone"
			? [session: WebSessionId]
			: By extends RegionKind
				? [region: RegionInstance]
				: [];

/**
 * A family (`ipc/calls.ts`) as main answers it: every call and send of it,
 * given what was heard, and every state of it, as it stands now: one of a
 * page's alone may be waited for. A send's
 * answer is over when it returns: work that goes on says where its failure
 * goes itself.
 */
export type FamilyAnswers<F> = {
	readonly [K in keyof F as F[K] extends Push<never>
		? never
		: K]: F[K] extends { readonly asker: infer By }
		? F[K] extends State<infer T>
			?
					| ((...told: Told<By>) => T | undefined)
					| (By extends keyof typeof ALONE
							? F[K] extends { readonly phone: "hears" }
								? never
								: () => Promise<T>
							: never)
			: (
					...given: [...Told<By>, ...HeardOf<F[K]>]
				) => F[K] extends { readonly kind: "send" }
					? undefined
					: Answer<F[K]> | Promise<Answer<F[K]>>
		: never;
};
type Answer<D> = Awaited<ReturnType<SignatureOf<D>>>;

/**
 * The pages a family can be alone (`Asker`): what each is on the log, and
 * what a refusal says of the one it is.
 */
const ALONE = {
	window: {
		log: "the window's document",
		place: "DevHub のウインドウ",
	},
	settings: { log: "the Settings window", place: "DevHub の設定画面" },
} as const;

function isAlone(asker: Asker | undefined): asker is keyof typeof ALONE {
	return asker !== undefined && Object.hasOwn(ALONE, asker);
}

/** What main has to be given to know who asks a family. */
type Asked<F> = F[keyof F] extends { readonly asker: infer By }
	? By extends keyof typeof ALONE
		? [page: () => Electron.WebContents | undefined]
		: By extends RegionKind
			? [region: (id: unknown, kind: RegionKind) => RegionInstance]
			: []
	: never;

/**
 * Answer a family of a page's: each call and send by the one of `answers`
 * with its name, given what it hears of what the page gave; and a state, to
 * a page that begins to listen to it, by telling that page what stands. One
 * that is a page's alone (`ALONE`) is refused to every other before that: a
 * call rejects, the rest is dropped and said on the log, as from a page that is not
 * DevHub's. One of a region's is late when main has ended the instance it
 * names (`RegionGone`). A state's answer is the one place that says how it
 * stands: a change of it is told by reading that again (`changed`,
 * `pageStates.ts`).
 */
export function answerCalls<F extends Family>(
	ipc: PageAnswers,
	family: F,
	answers: FamilyAnswers<F>,
	...who: Asked<F>
): void {
	const [asks] = who as readonly unknown[];
	const by = answers as unknown as Readonly<
		Record<string, (...given: readonly unknown[]) => unknown>
	>;
	for (const [name, member] of Object.entries(family)) {
		if (member.kind === "push") continue;
		const { channel, asker } = member;
		const alone = isAlone(asker) ? ALONE[asker] : undefined;
		/** The page it is alone, when another asks. */
		const refused = (event: Pick<IpcSender, "sender">) =>
			alone === undefined || event.sender === (asks as () => unknown)()
				? undefined
				: alone;
		if (member.kind === "state") {
			const region = PAGE_REGIONS.find((kind) => kind === asker);
			// How it stands depends on who asks where the family is a page's, or a region's.
			const own = asker === "page" || region !== undefined;
			const state = new PageState(
				channel,
				own ? undefined : () => by[name]!(),
				member.phone !== undefined,
				messageFailed,
				member.aside,
			);
			ipc.on(channel, (event, id: unknown) => {
				const only = refused(event);
				if (only !== undefined) {
					warnOfAlone(channel, only.log);
					return;
				}
				const page =
					region === undefined
						? (event.sender as Electron.WebContents)
						: (asks as (id: unknown, kind: RegionKind) => RegionInstance)(
								id,
								region,
							);
				state.listen(page, own ? () => by[name]!(page) : undefined);
			});
			continue;
		}
		const { heard } = member;
		const answer = (
			event: Pick<IpcSender, "sender">,
			given: readonly unknown[],
		) => {
			if (asker === undefined || isAlone(asker))
				return by[name]!(...heard(given));
			if (asker === "page" || asker === "stream" || asker === "phone")
				return by[name]!(event.sender, ...heard(given));
			const [id, ...rest] = given;
			const region = (
				asks as (id: unknown, kind: RegionKind) => RegionInstance
			)(id, asker);
			return by[name]!(region, ...heard(rest));
		};
		if (member.kind === "send")
			ipc.on(channel, (event, ...given: unknown[]) => {
				const only = refused(event);
				if (only !== undefined) {
					warnOfAlone(channel, only.log);
					return;
				}
				answer(event, given);
			});
		else
			ipc.handle(channel, (event, ...given: unknown[]) => {
				const only = refused(event);
				if (only !== undefined)
					throw new Refusal(
						`この操作は、${only.place}からだけできます。${only.place}でもう一度行ってください。`,
					);
				return answer(event, given);
			});
	}
}

/**
 * Where a family that is a phone's alone is answered (`answerCalls`): the
 * phone's server reaches it (`pageIpcHandler`), and no page of DevHub's can,
 * for none of it is on `ipcMain`. It holds calls and nothing else: a phone
 * sends no message, and hears states of the pages' own families.
 */
export function phoneIpc(): PageAnswers {
	return {
		handle: (channel, listener) => {
			if (sharedHandlers.has(channel))
				throw new InvariantViolation(`${channel} is answered twice`);
			sharedHandlers.set(
				channel,
				named(channel, listener, lateForRegion, saidAsQuit),
			);
		},
		on: (channel) => {
			throw new InvariantViolation(`${channel} is a phone's, and no call`);
		},
	};
}

/**
 * The handler registered for an invoke `channel`, unguarded but with its
 * failures named: for the phone's
 * page (`web/webCalls.ts`), which is no page of the window and is let in by
 * its own sign-in and by what is declared a phone's instead. Only a handler
 * that reads nothing of its event may be reached this way, or one that reads
 * the phone's stream, which stands there for the asker (`Told`).
 */
export function pageIpcHandler(channel: string): InvokeListener | undefined {
	return sharedHandlers.get(channel);
}

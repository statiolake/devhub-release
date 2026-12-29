/**
 * What a conversation needs of its host, and how one is made: on the link to
 * a running host (`hostOn`, which decides whether a CLI is started again in
 * place or in a new host), and opened by the first call that needs it
 * (`openedLater`).
 */

import type { SpawnArgs } from "../../terminal/cleanSpawn.js";
import {
	type AgentSessionCommand,
	CancellationToken,
} from "../../terminal/ports.js";
import {
	type HostLinkFailureCode,
	HostLinkFailure,
	openingFailure,
	engineStartFailure,
} from "./hostFailure.js";
import type {
	HostLink,
	JournalLine,
	SentRecord,
	LastActivity,
	RestartedCli,
} from "./hostLink.js";
import type { HostOver } from "./hostOver.js";
import { devhubLine } from "./devhubLines.js";

/** What a conversation needs of its host. `HostLink` is the real one. */
export interface ConversationHost {
	/** `following`: called once the stream follows the journal (`HostLink.lines`). */
	lines(
		fromOffset: number,
		cancel: CancellationToken,
		following?: () => void,
	): AsyncIterable<JournalLine>;
	write(line: string, afterOffset: number, at: number): Promise<void>;
	/** Keep a line of DevHub's own among those written, unseen by the CLI (`HostLink.keep`). */
	keep(line: string, afterOffset: number, at: number): Promise<void>;
	/**
	 * Have the host start the CLI again on the session `session` picks (the
	 * arguments that pick it; none, a new session), the lines of `mark` in the
	 * journal between the two.
	 */
	restart(session: readonly string[], mark: readonly string[]): Promise<void>;
	/** Have the host stop the CLI and wait in its place, `mark` in the journal. */
	sleep(mark: readonly string[]): Promise<void>;
	sentLog(): Promise<readonly SentRecord[]>;
	/** The journal's length now, in bytes. */
	journalSize(): Promise<number>;
	/** How long the Agent has sat, by the host's clock (`HostLink.lastActivity`). */
	lastActivity(): Promise<LastActivity | undefined>;
	/** Record that it became idle at `offset`, `agoSeconds` ago (`HostLink.markIdle`). */
	markIdle(offset: number, agoSeconds: number): Promise<void>;
	/** Whether the host is over, said in the journal if it is (`HostLink.over`). */
	over(again: boolean): Promise<HostOver>;
}

/** The line the host puts in the journal where it stopped the CLI to sleep. */
export const SLEEP_MARK = devhubLine({ type: "devhub_sleep" });

/**
 * Why a host is started in the place of one that could start its CLI again
 * itself: the environment the CLI is to start in now is not the running
 * host's (`hostStart.ts`).
 */
export const FRESH_HOST_WHY =
	"the environment the CLI is to start in is not the running host's: the Agent was switched to another profile or account, or the host was started by an earlier DevHub, whose environment (its PATH among it) is not this one's";

/** What the host runs while the CLI sleeps: reads nothing, waits to be stopped. */
const SLEEPER: SpawnArgs = { file: "sleep", args: ["2147483647"] };

/** The host's operations that are the link's as they are. */
const AS_THE_LINK = [
	"write",
	"keep",
	"sentLog",
	"journalSize",
	"lastActivity",
	"markIdle",
	"over",
] as const;

/** Every operation of a host but its journal, which is followed and not asked for. */
export const HOST_METHODS = [...AS_THE_LINK, "restart", "sleep"] as const;

export type HostMethod = (typeof HOST_METHODS)[number];

/**
 * `methods` of a host that is elsewhere, each handed on as it is called. A
 * host made with one left out does not compile.
 */
export function handedOn<M extends HostMethod>(
	methods: readonly M[],
	to: (method: M, args: readonly unknown[]) => Promise<unknown>,
): Pick<ConversationHost, M> {
	return Object.fromEntries(
		methods.map((method) => [
			method,
			(...args: readonly unknown[]) => to(method, args),
		]),
	) as unknown as Pick<ConversationHost, M>;
}

/** `method` of `host`, called with `args`. */
export function callOn<M extends HostMethod>(
	host: Pick<ConversationHost, M>,
	method: M,
	args: readonly unknown[],
): Promise<unknown> {
	return (host as Record<M, (...args: readonly unknown[]) => Promise<unknown>>)[
		method
	](...args);
}

/** What a conversation's host is made of: `HostLink`, whose restart takes the CLI whole. */
export type HostOnLink = Pick<
	ConversationHost,
	"lines" | (typeof AS_THE_LINK)[number]
> &
	Pick<HostLink, "restart">;

/**
 * Start a host of this DevHub's in the place of one that cannot start its
 * CLI again itself, running `cli` (with its variables and secrets) and putting `mark` in the
 * journal first; `why` is that host's own refusal, for the log. Whoever
 * owns the Agent's pane does it (`AgentWiring`, "Replacing a host" in
 * `hostScript.ts`). Rejects when no host could be started in its place.
 */
export type ReplaceHost = (
	cli: AgentSessionCommand,
	mark: readonly string[],
	why: string,
) => Promise<void>;

/**
 * The conversation's host on `link`, whose CLI is started again as
 * `cliOn(session)`: the CLI whole, on the session a rewind or a `/resume`
 * picks, composed as the launch's was (`AgentHosts`).
 *
 * This is the one place a start of the CLI again is decided, for every
 * reason there is to start one (a restart, a rewind, a `/resume`, a wake, a
 * sleep): the host does it itself, and where it cannot (`not_in_place`: an
 * earlier DevHub's host, which is not signalled; `host_gone`: it is over),
 * `replace` starts a host in its place on the same argv, so the CLI goes on
 * with the same session. A sleep is the exception for a host that is over:
 * nothing is started to stand in for a CLI that is gone already. Every other
 * refusal is the caller's as it is: a restart already under way, a CLI that
 * could not be stopped.
 */
export function hostOn(
	link: HostOnLink,
	cliOn: (session: readonly string[]) => RestartedCli | Promise<RestartedCli>,
	replace: ReplaceHost,
	/** The host started what it was told to in place of the CLI it ran, which is stopped. One started in its place is `replace`'s to say. */
	started: () => void | Promise<void> = () => undefined,
): ConversationHost {
	const cliNow = async (session: readonly string[]): Promise<RestartedCli> => {
		try {
			return await cliOn(session);
		} catch (failure: unknown) {
			throw engineStartFailure(failure);
		}
	};
	const startAgain = async (
		argv: SpawnArgs,
		mark: readonly string[],
		/** The same with the CLI's variables and secrets, which only a host in its place reads. */
		whole: () => AgentSessionCommand | Promise<AgentSessionCommand>,
		inPlaceOf: readonly HostLinkFailureCode[],
	): Promise<void> => {
		try {
			await link.restart(argv, mark);
			await started();
		} catch (failure: unknown) {
			// The CLI is stopped, and the next one on its way.
			if (failure instanceof HostLinkFailure && failure.code === "left_running")
				await started();
			if (
				!(
					failure instanceof HostLinkFailure && inPlaceOf.includes(failure.code)
				)
			)
				throw failure;
			await replace(await whole(), mark, failure.message);
		}
	};
	return {
		lines: (fromOffset, cancel, following) =>
			link.lines(fromOffset, cancel, following),
		...handedOn(AS_THE_LINK, (method, args) => callOn(link, method, args)),
		restart: async (session, mark) => {
			const cli = await cliNow(session);
			// Another environment (another profile's, account's or DevHub's):
			// never in place, where the host keeps the one it was started
			// with (`RestartedCli.freshHost`).
			if (cli.freshHost === true) {
				await replace(cli, mark, FRESH_HOST_WHY);
				return;
			}
			await startAgain(cli, mark, () => cli, ["not_in_place", "host_gone"]);
		},
		// The sleeper under the CLI's own variables: the host it is started
		// in keeps them for the CLI a wake starts.
		sleep: (mark) =>
			startAgain(
				SLEEPER,
				mark,
				async () => ({ ...(await cliNow([])), ...SLEEPER }),
				["not_in_place"],
			),
	};
}

/**
 * What `open` gives, opened by the first call and kept. An opening that
 * failed is not: the next call opens it again.
 */
export function openedOnce<T>(open: () => Promise<T>): () => Promise<T> {
	let opening: Promise<T> | undefined;
	return () =>
		(opening ??= open().catch((failure: unknown) => {
			opening = undefined;
			throw openingFailure(failure);
		}));
}

/**
 * A host that is opened by the first call that needs it.
 *
 * Opening one asks the machine where its home is, which can fail; done here,
 * inside the conversation's own calls, the failure reaches the conversation's
 * root like every other, instead of whoever asked for the conversation. The
 * machine failing it is the link's failure (`openingFailure`), so the
 * conversation is lost until the round follows it again; DevHub's own
 * failure in opening it is handed on as it is. An opening that failed is not
 * kept as the answer: the next call that needs the host asks again.
 */
export function openedLater(
	open: () => Promise<ConversationHost>,
): ConversationHost {
	const host = openedOnce(open);
	return {
		async *lines(fromOffset, cancel, following) {
			yield* (await host()).lines(fromOffset, cancel, following);
		},
		...handedOn(HOST_METHODS, async (method, args) =>
			callOn(await host(), method, args),
		),
	};
}

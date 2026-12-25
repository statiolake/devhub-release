/**
 * DevHub's conversation engine: every GUI Agent's conversation, run out of
 * main.
 *
 * With two GUI Agents streaming, a quarter to two fifths of main's time went
 * to their conversations: the journal's lines parsed, the protocol adapter,
 * the fold, the events sent on (docs/process-model.md). Here, in a utility
 * process (`entry.ts`), each is the same `AgentConversation` it was in main —
 * the adapter, the fold, the held messages, the usage-limit and cache keepers
 * — and main holds a proxy (`client.ts`) that is told the conversation's
 * facts when they change and asks for anything else.
 *
 * - **The host.** For an Agent on this machine the engine follows the
 *   journal and writes to the host itself (`HostLink` on a `LocalRuntime` of
 *   its own); it asks main only where the host is (`prepare-host`) and, at
 *   each start of its CLI, what that is (`cli`). So a conversation is read
 *   whether or not anything can be started: what starts a program is main's
 *   answer, which waits for the person's environment, and what runs here is
 *   the host's scripts, on the system's programs alone. For an Agent on
 *   another machine it follows the journal too, with a `HostLink` on main's runtime of that machine at one remove
 *   (`brokeredRuntime.ts`): main starts the stream, in the process host, and
 *   its bytes come here on a port without passing main. Every other host
 *   call of that Agent's is main's.
 * - **The pages** (`enginePages.ts`). The Agents page attaches over a `MessagePort` main handed
 *   it (`page`): it is sent the snapshot and then the events of what it
 *   attached, batched per turn of this loop, without main.
 * - **What it keeps.** Nothing that a restart could lose: the journals are
 *   on disk, and a new engine replays each conversation from them. The held
 *   messages are main's (`held`), handed over at `open`, and the engine waits
 *   for main to have each change of them on disk (`keep-held`).
 */

import type { CodexNow } from "../agent/conversation/agentAdapter.js";
import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import { EnginePages, type EnginePort, notOpen } from "./enginePages.js";
import { mainsHost } from "./mainsHost.js";
import type { AsideOutcome } from "../../model/aside.js";
import { Buffer } from "node:buffer";

import type { ConversationEvent } from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import {
	AgentConversation,
	type ConversationSettings,
} from "../agent/conversation/conversation.js";
import { hostOn, openedLater } from "../agent/conversation/conversationHost.js";
import { adapterOf } from "../agent/conversation/agentAdapter.js";
import {
	HostLink,
	type HostRuntime,
	type RestartedCli,
} from "../agent/conversation/hostLink.js";
import { FactsTold } from "./factsTold.js";
import { SLEEP_OFF } from "../agent/conversation/sleepPlan.js";
import { StreamBroker, type StreamPort } from "./brokeredRuntime.js";
import {
	errorFromWire,
	errorToWire,
	type CallMethod,
	type EngineQuestion,
	type FromEngine,
	type ConversationOpenSpec,
	type PreparedHost,
	type ToEngine,
} from "./protocol.js";

export interface ConversationEngineOptions {
	/** How a message reaches main. */
	readonly post: (message: FromEngine) => void;
	/** This machine, for the hosts of the Agents on it: their scripts, which run in `SYSTEM_ENVIRONMENT`. */
	readonly localRuntime: () => HostRuntime;
	readonly clock?: Clock;
	/** When a page's queued events are sent: after this turn of the loop; tests pass their own. */
	readonly defer?: (send: () => void) => void;
	/** How long a page's attach waits for main to open the conversation it names. */
	readonly attachWaitMs?: number;
}

interface Opened {
	readonly conversation: AgentConversation;
	codex: CodexNow | undefined;
}

const NO_SETTINGS: ConversationSettings = {
	limitResume: { enabled: false, message: "" },
	sleep: SLEEP_OFF,
	goal: { maxChecks: 1 },
	loop: { maxRuns: 1, maxDays: 1 },
};

export class ConversationEngine {
	readonly #options: ConversationEngineOptions;
	readonly #opened = new Map<AgentId, Opened>();
	readonly #pages: EnginePages;
	readonly #asked = new Map<
		number,
		{ resolve: (value: unknown) => void; reject: (error: Error) => void }
	>();
	readonly #streams: StreamBroker;
	/** Main is told each conversation's facts as they change. */
	readonly #facts: FactsTold;
	#settings: ConversationSettings = NO_SETTINGS;
	#members: ReadonlySet<AgentId> = new Set();
	#nextAsk = 1;

	constructor(options: ConversationEngineOptions) {
		this.#options = options;
		this.#streams = new StreamBroker(options.post);
		this.#facts = new FactsTold({
			facts: (agentId) => this.#opened.get(agentId)?.conversation.facts(),
			tell: (agentId, facts) => options.post({ type: "facts", agentId, facts }),
			defer: options.defer,
		});
		this.#pages = new EnginePages({
			conversation: (agentId) => this.#opened.get(agentId)?.conversation,
			defer: options.defer ?? setImmediate,
			attachWaitMs: options.attachWaitMs,
		});
	}

	receive(message: ToEngine, ports: readonly EnginePort[] = []): void {
		switch (message.type) {
			case "settings":
				this.#settings = message.settings;
				for (const { conversation } of this.#opened.values())
					conversation.reconsiderSleep();
				return;
			case "members":
				this.#members = new Set(message.ids);
				for (const { conversation } of this.#opened.values())
					conversation.reconsiderLimit();
				return;
			case "open":
				this.#open(message.agentId, message.spec);
				return;
			case "call":
				void this.#call(message.id, message.agentId, message.method, [
					...message.args,
				]);
				return;
			case "say":
				void this.#opened
					.get(message.agentId)
					?.conversation.given(message.message);
				return;
			case "codex": {
				const opened = this.#opened.get(message.agentId);
				if (opened !== undefined) opened.codex = message.now;
				return;
			}
			case "answer": {
				const asked = this.#asked.get(message.id);
				if (asked === undefined) return;
				this.#asked.delete(message.id);
				if (message.ok) asked.resolve(message.value);
				else asked.reject(errorFromWire(message.error));
				return;
			}
			case "stream-port": {
				const port = ports[0];
				if (port === undefined)
					throw new Error(`stream ${message.stream} came without its port`);
				this.#streams.port(message.stream, port as unknown as StreamPort);
				return;
			}
			case "stream-end": {
				const { end, error } = message;
				this.#streams.ended(
					message.stream,
					end === undefined
						? errorFromWire(
								error ?? {
									kind: "error",
									name: "Error",
									message: "the stream ended without an answer",
								},
							)
						: {
								code: end.code,
								signal: end.signal,
								stderr: Buffer.from(
									end.stderr.buffer,
									end.stderr.byteOffset,
									end.stderr.byteLength,
								),
							},
				);
				return;
			}
			case "page": {
				const port = ports[0];
				if (port === undefined)
					throw new Error(`page ${message.page} came without its port`);
				this.#pages.add(message.page, port);
				return;
			}
			case "page-gone":
				this.#pages.gone(message.page);
				return;
		}
	}

	#open(agentId: AgentId, spec: ConversationOpenSpec): void {
		if (this.#opened.has(agentId)) return;
		const opened: { codex: CodexNow | undefined } = {
			codex: spec.codex,
		};
		const host = spec.hostHere
			? openedLater(async () => {
					const prepared = (await this.#ask(agentId, {
						kind: "prepare-host",
					})) as PreparedHost;
					opened.codex = prepared.codex;
					return hostOn(
						new HostLink(this.#options.localRuntime(), prepared.directory),
						async (session) =>
							(await this.#ask(agentId, {
								kind: "cli",
								session: [...session],
							})) as RestartedCli,
						async (cli, mark, why) => {
							await this.#ask(agentId, {
								kind: "replace-host",
								cli,
								mark: [...mark],
								why,
							});
						},
						async () => {
							await this.#ask(agentId, { kind: "cli-started" });
						},
					);
				})
			: mainsHost(agentId, this.#streams, (question) =>
					this.#ask(agentId, question),
				);
		const conversation = new AgentConversation({
			host,
			adapter: adapterOf(spec, () => opened.codex),
			publish: (revision, event) => this.#published(agentId, revision, event),
			changed: () => this.#facts.look(agentId),
			used: (requests) =>
				this.#options.post({ type: "used", agentId, requests }),
			settings: () => this.#settings,
			orchestrators: () => this.#members.has(agentId),
			clock: this.#options.clock ?? SYSTEM_CLOCK,
			held: {
				kept: spec.held,
				keep: async (records, gone) => {
					// What was written is no longer held: the facts, told first, say
					// it is on its way.
					await this.#ask(agentId, { kind: "keep-held", records, gone });
				},
			},
			mayWrite: async (runs) =>
				((await this.#ask(agentId, { kind: "may-write", runs })) as
					| string
					| null) ?? undefined,
			asides: {
				fork: async (request) =>
					(await this.#ask(agentId, {
						kind: "aside-fork",
						request,
					})) as AsideOutcome,
			},
			judge: {
				ready: async () => {
					await this.#ask(agentId, { kind: "goal-ready" });
				},
				ask: async (prompt) =>
					(await this.#ask(agentId, { kind: "goal-check", prompt })) as string,
			},
		});
		const entry: Opened = Object.assign(opened, {
			conversation,
		});
		this.#opened.set(agentId, entry);
		conversation.start();
		this.#facts.look(agentId);
		this.#pages.opened(agentId);
	}

	async #call(
		id: number,
		agentId: AgentId,
		method: CallMethod,
		args: unknown[],
	): Promise<void> {
		try {
			const opened = this.#opened.get(agentId);
			if (opened === undefined) {
				if (method === "stop") {
					this.#options.post({
						type: "result",
						id,
						ok: true,
						value: undefined,
					});
					return;
				}
				throw new Error(notOpen(agentId));
			}
			const { conversation } = opened;
			let value: unknown;
			if (method === "stop") {
				this.#opened.delete(agentId);
				this.#facts.forget(agentId);
				this.#pages.closed(agentId);
				await conversation.stop();
			} else if (method === "snapshot") {
				value = conversation.snapshot();
			} else {
				const call = conversation[method] as (...given: unknown[]) => unknown;
				value = await call.apply(conversation, args);
			}
			this.#facts.tell(agentId);
			this.#options.post({ type: "result", id, ok: true, value });
		} catch (error: unknown) {
			this.#facts.tell(agentId);
			this.#options.post({
				type: "result",
				id,
				ok: false,
				error: errorToWire(error),
			});
		} finally {
			this.#facts.look(agentId);
		}
	}

	/**
	 * Ask main something about `agentId`'s conversation. An answer or a
	 * question never overtakes the facts it was made from (`#facts.tell`):
	 * what main does on it reads them.
	 */
	#ask(agentId: AgentId, question: EngineQuestion): Promise<unknown> {
		const id = this.#nextAsk++;
		this.#facts.tell(agentId);
		return new Promise((resolve, reject) => {
			this.#asked.set(id, { resolve, reject });
			this.#options.post({ type: "ask", id, agentId, question });
		});
	}

	#published(
		agentId: AgentId,
		revision: number,
		event: ConversationEvent,
	): void {
		if (event.type === "usage")
			this.#options.post({ type: "usage", agentId, usage: event.usage });
		this.#pages.publish(agentId, revision, event);
		this.#facts.look(agentId);
	}
}

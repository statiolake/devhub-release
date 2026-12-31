/**
 * Main's side of the conversation engine (`engine.ts`): the utility process,
 * the proxies main holds for its conversations, and what the engine asks of
 * main.
 *
 * A proxy's `facts()` are what the engine last pushed. A page attaches to the
 * engine over a port of its own (`pagePorts.ts`), so a conversation's events
 * never pass main.
 *
 * **When the engine is gone** (`docs/process-model.md`, "When a helper process
 * dies"), its pages are told to attach again to the one that takes over
 * (`onRestarted`). One that is given up on is not started as a process again
 * while DevHub runs (`docs/decisions/helper-processes.md`).
 */

import {
	DIED_TOO_OFTEN,
	GIVEN_UP_WORDS,
	GOES_ON_SLOWER,
	givenUpSummary,
} from "../../model/restartBudget.js";
import { HELPERS } from "../process/helpers.js";
import type { CodexNow } from "../agent/conversation/agentAdapter.js";
import { isDeepStrictEqual } from "node:util";
import type { SessionId, AgentId } from "../../model/ids.js";
import { Listeners } from "../../model/listeners.js";
import type { ConversationSettings } from "../agent/conversation/conversation.js";
import { answerQuestion, type ConversationServices } from "./engineAnswers.js";
import {
	type PendingMessage,
	type HeldReceipt,
} from "../../model/conversation.js";
import { WAITING } from "../../model/conversation.js";
import type { LiveRequest } from "../../model/tokenRequest.js";
import type { Usage } from "../../model/usage.js";
import { electron } from "../electron.js";
import {
	helperEntry,
	SupervisedProcess,
	utilityProcess,
	type HelperLauncher,
	type HelperProcess,
	type ProcessEnd,
	type TransferablePort,
} from "../process/supervised.js";
import {
	type ConversationFacts,
	type WriteReceipt,
	FIRST_FACTS,
	unfollowed,
} from "../agent/conversation/reading.js";
import type { ConversationHost } from "../agent/conversation/conversationHost.js";
import { ConversationStopped } from "../agent/conversation/failures.js";
import type { AgentRecordStore } from "../agent/conversation/agentRecords.js";
import { HeldRecord } from "../agent/conversation/heldRecord.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import { CancellationToken } from "../terminal/ports.js";
import type { StreamSink } from "../terminal/streamRun.js";
import {
	settle,
	type WaitingCall,
	errorToWire,
	type CallMethod,
	type FromEngine,
	type EngineSpec,
	type PreparedHost,
	type ToEngine,
} from "./protocol.js";
import { bothRead } from "../../model/refusal.js";
import type { ConversationSnapshot } from "../../ipc/conversation.js";

export type EngineProcess = HelperProcess<ToEngine, FromEngine>;

export type EngineLauncher = HelperLauncher<ToEngine, FromEngine>;

export const ENGINE_ENTRY = helperEntry("agentEngine");

export const electronEngineLauncher: EngineLauncher = utilityProcess(
	ENGINE_ENTRY,
	HELPERS.agentEngine.serviceName,
);

export const ENGINE_GIVEN_UP = {
	summary: givenUpSummary(HELPERS.agentEngine.label),
	detail: `エージェントの会話を動かすプロセスが${GIVEN_UP_WORDS}会話は DevHub 本体で続くので、エージェントは${GOES_ON_SLOWER}DevHub を再起動すると元に戻ります。再起動の間もエージェントは動き続けます。`,
} as const;

function whyEnded(end: ProcessEnd): string {
	if (end.how === "disposed") return "DevHub を終了しています。";
	return end.how === "died" && end.givenUp
		? `DevHub の${HELPERS.agentEngine.label}が${DIED_TOO_OFTEN}、会話は DevHub 本体で続きます。`
		: `DevHub の${HELPERS.agentEngine.label}が終了したため、起動し直しています。`;
}

export interface EngineClientOptions {
	readonly launch: EngineLauncher;
	/** Takes over once the process is given up on (`inMain.ts`). */
	readonly here: EngineLauncher;
	readonly settings: () => ConversationSettings;
	readonly log?: (line: string) => void;
	readonly now?: () => number;
	readonly channel?: () => StreamChannel;
}

/** The sink end goes to the stream's process, the other to the engine. */
export interface StreamChannel {
	readonly port1: StreamSink & TransferablePort;
	readonly port2: TransferablePort;
}

interface Proxy {
	readonly agentId: AgentId;
	readonly spec: EngineSpec;
	readonly services: ConversationServices;
	readonly held: HeldRecord;
	readonly changed: () => void;
	facts: ConversationFacts;
	/** Why no engine follows it, until one says something of it again. */
	unfollowed: string | undefined;
	/** The session last told of (`onSession`). */
	named: SessionId | undefined;
	codex: CodexNow | undefined;
	host: ConversationHost | undefined;
}

export interface EngineConversation extends ConversationHandle {
	/** Its engine has it from here on, and every one after that: started with what is held. Once. */
	open(spec: EngineSpec, services: ConversationServices): void;
}

export class EngineClient {
	readonly #options: EngineClientOptions;
	readonly #engine: SupervisedProcess<ToEngine, FromEngine>;
	readonly #proxies = new Map<AgentId, Proxy>();
	readonly #pending = new Map<
		number,
		WaitingCall & {
			/** What answers the call when the engine ends under it; without one it is refused. */
			readonly ended: (() => unknown) | undefined;
		}
	>();
	readonly #streams = new Map<number, CancellationToken>();
	#nextCall = 1;
	#nextPage = 1;
	/** As last told (`membersAre`). */
	#memberIds: ReadonlySet<AgentId> = new Set();
	#here = false;

	constructor(options: EngineClientOptions) {
		this.#options = options;
		this.#engine = new SupervisedProcess<ToEngine, FromEngine>({
			name: "conversation engine",
			launch: () => (this.#here ? options.here : options.launch)(),
			follows: {
				again: "it is started again",
				givenUp: "GUI Agents' conversations run in main from now on",
			},
			started: (engine) => {
				engine.postMessage({ type: "settings", settings: options.settings() });
				engine.postMessage({ type: "members", ids: [...this.#memberIds] });
				for (const proxy of this.#proxies.values()) this.#openIn(engine, proxy);
			},
			received: (message, engine) => this.#fromEngine(engine, message),
			ended: (end) => this.#ended(end),
			startsAtOnce: () => this.#proxies.size > 0,
			log: options.log,
			now: options.now,
		});
		// Before anyone else hears of it: what they do next is with this one.
		this.#engine.onGaveUp(() => {
			this.#here = true;
			this.#engine.restart();
			if (this.#proxies.size > 0) this.#engine.ensure();
		});
	}

	get generation(): number {
		return this.#engine.generation;
	}

	/** The new engine may be main's own. Pages attach again. */
	onRestarted(listener: () => void): void {
		this.#engine.onRestarted(listener);
		this.#engine.onGaveUp(listener);
	}

	onGaveUp(listener: () => void): () => void {
		return this.#engine.onGaveUp(listener);
	}

	settingsChanged(): void {
		this.#engine.running?.postMessage({
			type: "settings",
			settings: this.#options.settings(),
		});
	}

	/** Which Agents the Orchestrator sends on after a usage limit: the open tasks' members. */
	membersAre(ids: ReadonlySet<AgentId>): void {
		if (isDeepStrictEqual(ids, this.#memberIds)) return;
		this.#memberIds = new Set(ids);
		this.#engine.running?.postMessage({ type: "members", ids: [...ids] });
	}

	/** `port`: the engine's end. */
	attachPage(port: TransferablePort): number {
		const page = this.#nextPage++;
		this.#engine.ensure().postMessage({ type: "page", page }, [port]);
		return page;
	}

	pageGone(page: number): void {
		this.#engine.running?.postMessage({ type: "page-gone", page });
	}

	codexChanged(agentId: AgentId): void {
		const proxy = this.#proxies.get(agentId);
		if (proxy === undefined) return;
		const now = proxy.services.codex();
		if (isDeepStrictEqual(now, proxy.codex)) return;
		proxy.codex = now;
		this.#engine.running?.postMessage({ type: "codex", agentId, now });
	}

	/**
	 * The conversation of `agentId`, from the Agent's making on: what is said
	 * to it is held at once, and is the engine's once it is opened
	 * (`EngineConversation.open`).
	 */
	conversation(
		agentId: AgentId,
		/** `held-messages.json`. */
		disk: AgentRecordStore<readonly PendingMessage[]>,
		/** What it reads as (`ConversationHandle.facts`), or what is held for it, changed. */
		changed: () => void,
	): EngineConversation {
		const held = new HeldRecord(disk, agentId, changed);
		let proxy: Proxy | undefined;
		const call = <T>(method: CallMethod, ...args: unknown[]): Promise<T> =>
			this.#call(agentId, method, args) as Promise<T>;
		return {
			open: (spec, services) => {
				if (proxy !== undefined || this.#proxies.has(agentId))
					throw new Error(
						`the conversation of Agent ${agentId} is open already`,
					);
				proxy = {
					agentId,
					spec,
					services,
					held,
					changed,
					facts: FIRST_FACTS,
					unfollowed: undefined,
					named: undefined,
					codex: services.codex(),
					host: undefined,
				};
				this.#proxies.set(agentId, proxy);
				this.#openIn(this.#engine.ensure(), proxy);
			},
			get opened() {
				return proxy !== undefined;
			},
			facts: () =>
				proxy === undefined
					? FIRST_FACTS
					: proxy.unfollowed === undefined
						? proxy.facts
						: {
								...proxy.facts,
								observation: unfollowed(bothRead(proxy.unfollowed)),
							},
			get held() {
				return held.messages;
			},
			say: (words) => {
				const message = held.say(words);
				// An engine that is not running is opened with it.
				if (proxy !== undefined)
					this.#engine.running?.postMessage({ type: "say", agentId, message });
				return message.id;
			},
			reattach: () => {
				void call("reattach").catch(() => undefined);
			},
			followAgain: () => call("followAgain"),
			snapshot: () => call<ConversationSnapshot>("snapshot"),
			// The engine's answer is the receipt (`result.value`).
			command: (command) => call<WriteReceipt>("command", command),
			rewind: (message) => call("rewind", message),
			// Ended under it, by itself or because DevHub quits: the message is
			// held for the next engine, which opens with it. One the engine had
			// kept is held already, marked if its write had begun. One it had not
			// is not written either, since it is kept before anything is, and its
			// answer comes before the end of its write lets go of it.
			send: (message) =>
				this.#call(agentId, "send", [message], () => {
					held.hold({ ...message, state: WAITING });
					return { revision: undefined };
				}) as Promise<HeldReceipt>,
			withdraw: async (id) =>
				proxy === undefined
					? held.withdraw(id)
					: (this.#call(agentId, "withdraw", [id], () =>
							held.withdraw(id),
						) as Promise<boolean>),
			agree: async (id, text) =>
				proxy === undefined
					? held.agree(id, text)
					: (this.#call(agentId, "agree", [id, text], () =>
							held.agree(id, text),
						) as Promise<boolean>),
			submit: (text, images) => call("submit", text, images),
			startEditingPending: (id, by) => call("startEditingPending", id, by),
			editPending: (id, text) => call("editPending", id, text),
			stopEditingPending: (id, by) => call("stopEditingPending", id, by),
			stopEditingAll: (by) => {
				void call("stopEditingAll", by).catch(() => undefined);
			},
			removePending: (id) => call("removePending", id),
			putBackPending: (removed) => call("putBackPending", removed),
			sendPendingNow: (id) => call("sendPendingNow", id),
			showSignIn: (signIn) => call("showSignIn", signIn),
			cancelLimitResume: () => call("cancelLimitResume"),
			loop: (request, by) => call("loop", request, by),
			resumeSession: (sessionId, history) =>
				call("resumeSession", sessionId, history),
			restart: (options) => call("restart", options),
			configure: (which, id) => call("configure", which, id),
			aside: (question, by) => call("aside", question, by),
			asideOutcome: (id) => call("asideOutcome", id),
			clearAsides: () => call("clearAsides"),
			stop: async () => {
				held.end();
				if (proxy === undefined || this.#proxies.get(agentId) !== proxy) return;
				this.#proxies.delete(agentId);
				if (this.#engine.running === undefined) return;
				await call("stop").catch(() => undefined);
			},
		};
	}

	dispose(): void {
		this.#engine.dispose();
	}

	#call(
		agentId: AgentId,
		method: CallMethod,
		args: unknown[],
		ended?: () => unknown,
	): Promise<unknown> {
		if (!this.#engine.available) {
			return Promise.reject(
				new ConversationStopped(
					`DevHub の${HELPERS.agentEngine.label}が動いていません。`,
				),
			);
		}
		const id = this.#nextCall++;
		return new Promise((resolve, reject) => {
			this.#pending.set(id, { resolve, reject, ended });
			this.#engine
				.ensure()
				.postMessage({ type: "call", id, agentId, method, args });
		});
	}

	#openIn(engine: EngineProcess, proxy: Proxy): void {
		proxy.codex = proxy.services.codex();
		engine.postMessage({
			type: "open",
			agentId: proxy.agentId,
			spec: {
				...proxy.spec,
				held: proxy.held.opening(),
				codex: proxy.codex,
			},
		});
	}

	#ended(end: ProcessEnd): void {
		const why = whyEnded(end);
		const quitting = end.how === "disposed";
		// It may have done what it was asked before it ended: nobody knows.
		const refused = () =>
			new ConversationStopped(
				quitting ? why : `${why}会話を確かめてから、もう一度試してください。`,
			);
		const held = [...this.#pending.values()];
		this.#pending.clear();
		for (const call of held) {
			if (call.ended === undefined) {
				call.reject(refused());
				continue;
			}
			try {
				call.resolve(call.ended());
			} catch (error: unknown) {
				call.reject(error instanceof Error ? error : refused());
			}
		}
		for (const token of this.#streams.values()) token.cancel();
		this.#streams.clear();
		for (const proxy of this.#proxies.values()) {
			proxy.unfollowed = why;
			if (!quitting) proxy.changed();
		}
	}

	#fromEngine(engine: EngineProcess, message: FromEngine): void {
		switch (message.type) {
			case "facts": {
				const proxy = this.#proxies.get(message.agentId);
				if (proxy === undefined) return;
				proxy.facts = message.facts;
				proxy.unfollowed = undefined;
				proxy.changed();
				const sessionId = message.facts.sessionId;
				if (sessionId !== undefined && sessionId !== proxy.named) {
					proxy.named = sessionId;
					this.#sessions.tell(message.agentId, sessionId);
				}
				return;
			}
			case "usage":
				this.#usage.tell(message.agentId, message.usage);
				return;
			case "used":
				this.#used.tell(message.agentId, message.requests);
				return;
			case "result": {
				const call = this.#pending.get(message.id);
				if (call === undefined) return;
				this.#pending.delete(message.id);
				settle(call, message);
				return;
			}
			case "ask":
				void this.#answer(engine, message);
				return;
			case "stream-open":
				void this.#stream(engine, message);
				return;
			case "stream-cancel":
				this.#streams.get(message.stream)?.cancel();
				return;
		}
	}

	readonly #usage = new Listeners<(agentId: AgentId, usage: Usage) => void>();

	onUsage(listener: (agentId: AgentId, usage: Usage) => void): () => void {
		return this.#usage.add(listener);
	}

	readonly #used = new Listeners<
		(agentId: AgentId, requests: readonly LiveRequest[]) => void
	>();

	onUsed(
		listener: (agentId: AgentId, requests: readonly LiveRequest[]) => void,
	): () => void {
		return this.#used.add(listener);
	}

	readonly #sessions = new Listeners<
		(agentId: AgentId, sessionId: SessionId) => void
	>();

	/**
	 * Told when a conversation's facts name a session they did not before (its
	 * first, or another after `/resume`). One opened again on a new engine replays
	 * to the session it had (`Proxy.named`), and is not told again.
	 */
	onSession(
		listener: (agentId: AgentId, sessionId: SessionId) => void,
	): () => void {
		return this.#sessions.add(listener);
	}

	/**
	 * A conversation closed since the engine asked (while it was opening) has
	 * stopped: the engine is still to hear of it.
	 */
	#asking(agentId: AgentId): Proxy {
		const proxy = this.#proxies.get(agentId);
		if (proxy === undefined)
			throw new ConversationStopped(
				"エージェントが閉じられたため、会話を開くのをやめました。",
			);
		return proxy;
	}

	#hostOf(proxy: Proxy): ConversationHost {
		return (proxy.host ??= proxy.services.host());
	}

	#sayingTo(engine: EngineProcess): (answer: ToEngine) => void {
		return (answer) => {
			if (engine === this.#engine.running) engine.postMessage(answer);
		};
	}

	async #answer(
		engine: EngineProcess,
		message: Extract<FromEngine, { type: "ask" }>,
	): Promise<void> {
		const reply = this.#sayingTo(engine);
		try {
			const proxy = this.#asking(message.agentId);
			const { question } = message;
			const value = await answerQuestion(
				question,
				proxy.services,
				proxy.held,
				() => this.#hostOf(proxy),
			);
			if (question.kind === "prepare-host")
				proxy.codex = (value as PreparedHost).codex;
			reply({ type: "answer", id: message.id, ok: true, value });
		} catch (error: unknown) {
			reply({
				type: "answer",
				id: message.id,
				ok: false,
				error: errorToWire(error),
			});
		}
	}

	async #stream(
		engine: EngineProcess,
		message: Extract<FromEngine, { type: "stream-open" }>,
	): Promise<void> {
		const { stream } = message;
		const token = new CancellationToken();
		this.#streams.set(stream, token);
		const send = this.#sayingTo(engine);
		try {
			const proxy = this.#asking(message.agentId);
			const { runtime } = await proxy.services.journal();
			const { port1, port2 } = (
				this.#options.channel ?? electronStreamChannel
			)();
			engine.postMessage({ type: "stream-port", stream }, [port2]);
			const running = runtime.spawnStream({
				argv: message.argv,
				...(message.cwd === undefined ? {} : { cwd: message.cwd }),
				...(message.env === undefined ? {} : { env: message.env }),
				cancel: token,
				sink: port1,
			});
			const end = await running.ended;
			send({
				type: "stream-end",
				stream,
				end: {
					code: end.code,
					signal: end.signal,
					stderr: new Uint8Array(end.stderr),
				},
				error: undefined,
			});
		} catch (error: unknown) {
			send({
				type: "stream-end",
				stream,
				end: undefined,
				error: errorToWire(error),
			});
		} finally {
			this.#streams.delete(stream);
		}
	}
}

function electronStreamChannel(): StreamChannel {
	return new electron.MessageChannelMain();
}

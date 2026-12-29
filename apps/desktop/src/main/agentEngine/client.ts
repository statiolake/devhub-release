/**
 * Main's side of the conversation engine (`engine.ts`): the utility process,
 * the proxies main holds for its conversations, and what the engine asks of
 * main.
 *
 * Each proxy is a `ConversationHandle`. Its `facts()` are what the engine last
 * pushed; its calls are messages, answered by the engine; its `snapshot()` is
 * a request. Pages attach to the engine over a `MessagePort` this hands out
 * (`pagePorts.ts`), so a conversation's events never pass main. For an Agent on
 * another machine the engine follows the journal itself, and main brokers
 * what needs the machine: a stream its runtime starts (in the process host)
 * with its bytes sent to the engine on a port of their own, how that stream
 * ended, and a command.
 *
 * **When the engine is gone.** An engine that exits fails the calls it held
 * (`ConversationStopped`), and every conversation reads as one nobody follows
 * (status unknown, the reason said) until a new engine, started at once,
 * has been told to open each again; it replays them from their journals,
 * which are on disk. The pages are told to attach again (`onRestarted`). An
 * engine that keeps dying is given up on (`process/supervised.ts`): the same
 * engine runs in main from then on (`inMain.ts`), taking over as any new one
 * does, and the person is told so (`onGaveUp`, `ENGINE_GIVEN_UP`). The process
 * is not started again while DevHub runs: moving the conversations back is
 * stopping each with whatever it is sending
 * (`docs/decisions/helper-processes.md`).
 */

import {
	DIED_TOO_OFTEN,
	GIVEN_UP_WORDS,
	GOES_ON_SLOWER,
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
	errorFromWire,
	errorToWire,
	type CallMethod,
	type FromEngine,
	type EngineSpec,
	type PreparedHost,
	type ToEngine,
} from "./protocol.js";
import { bothRead } from "../../model/refusal.js";
import type { ConversationSnapshot } from "../../ipc/conversation.js";

/** The engine as its client talks to it. */
export type EngineProcess = HelperProcess<ToEngine, FromEngine>;

export type EngineLauncher = HelperLauncher<ToEngine, FromEngine>;

export const ENGINE_ENTRY = helperEntry("agentEngine");

/** The conversation engine as an Electron utility process. */
export const electronEngineLauncher: EngineLauncher = utilityProcess(
	ENGINE_ENTRY,
	HELPERS.agentEngine.serviceName,
);

/** What the person is told once it is given up on. */
export const ENGINE_GIVEN_UP = {
	summary: `DevHub の${HELPERS.agentEngine.label}が停止しました。`,
	detail: `エージェントの会話を動かすプロセスが${GIVEN_UP_WORDS}会話は DevHub 本体で続くので、エージェントは${GOES_ON_SLOWER}DevHub を再起動すると元に戻ります。再起動の間もエージェントは動き続けます。`,
} as const;

/** Why nobody follows a conversation now: the engine that did is gone. */
function whyEnded(end: ProcessEnd): string {
	if (end.how === "disposed") return "DevHub を終了しています。";
	return end.how === "died" && end.givenUp
		? `DevHub の${HELPERS.agentEngine.label}が${DIED_TOO_OFTEN}、会話は DevHub 本体で続きます。`
		: `DevHub の${HELPERS.agentEngine.label}が終了したため、起動し直しています。`;
}

export interface EngineClientOptions {
	readonly launch: EngineLauncher;
	/** The engine that takes over once that one is given up on (`inMain.ts`). */
	readonly here: EngineLauncher;
	readonly settings: () => ConversationSettings;
	readonly log?: (line: string) => void;
	readonly now?: () => number;
	/** A new port pair for a stream: Electron's `MessageChannelMain`; tests pass their own. */
	readonly channel?: () => StreamChannel;
}

/** A stream's port pair: the sink end goes to the stream's process, the other to the engine. */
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
	/** The engine's last word of it. */
	facts: ConversationFacts;
	/** Why no engine follows it, until one says something of it again. */
	unfollowed: string | undefined;
	/** The session last told of (`onSession`): a replay to it is not told again. */
	named: SessionId | undefined;
	codex: CodexNow | undefined;
	host: ConversationHost | undefined;
}

/** A conversation as main holds it, whichever engine runs it. */
export interface EngineConversation extends ConversationHandle {
	/** Its engine has it from here on, and every one after that: started with what is held. Once. */
	open(spec: EngineSpec, services: ConversationServices): void;
}

export class EngineClient {
	readonly #options: EngineClientOptions;
	/** Started at once when it died with a conversation open: nobody follows one meanwhile. */
	readonly #engine: SupervisedProcess<ToEngine, FromEngine>;
	readonly #proxies = new Map<AgentId, Proxy>();
	readonly #pending = new Map<
		number,
		{
			resolve: (value: unknown) => void;
			reject: (error: Error) => void;
			/** What answers the call when the engine ends under it; without one it is refused. */
			readonly ended: (() => unknown) | undefined;
		}
	>();
	readonly #streams = new Map<number, CancellationToken>();
	#nextCall = 1;
	#nextPage = 1;
	/** As last told (`membersAre`). */
	#members: ReadonlySet<AgentId> = new Set();
	/** The process was given up on: the engine runs in main. */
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
				engine.postMessage({ type: "members", ids: [...this.#members] });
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

	/** The engine of the moment, for a page's port: the same number until it is replaced. */
	get generation(): number {
		return this.#engine.generation;
	}

	/** A new engine took over from one that ended, in main or not: pages attach again. */
	onRestarted(listener: () => void): void {
		this.#engine.onRestarted(listener);
		this.#engine.onGaveUp(listener);
	}

	/** The engine's process was given up on: conversations run in main from now on. */
	onGaveUp(listener: () => void): () => void {
		return this.#engine.onGaveUp(listener);
	}

	/** `[agents]` changed: every conversation runs on the new settings. */
	settingsChanged(): void {
		this.#engine.running?.postMessage({
			type: "settings",
			settings: this.#options.settings(),
		});
	}

	/** Which Agents the Orchestrator sends on after a usage limit: the open tasks' members. */
	membersAre(ids: ReadonlySet<AgentId>): void {
		if (isDeepStrictEqual(ids, this.#members)) return;
		this.#members = new Set(ids);
		this.#engine.running?.postMessage({ type: "members", ids: [...ids] });
	}

	/** Hand the engine one end of a page's port; the page gets the other. Returns the page's number. */
	attachPage(port: TransferablePort): number {
		const page = this.#nextPage++;
		this.#engine.ensure().postMessage({ type: "page", page }, [port]);
		return page;
	}

	pageGone(page: number): void {
		this.#engine.running?.postMessage({ type: "page-gone", page });
	}

	/** What Codex's adapter asks for may have changed: told to its adapter if they did. */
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
			resumeSession: (session, history) =>
				call("resumeSession", session, history),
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

	/**
	 * The engine ended, and what it held with it: its calls are answered, its
	 * streams stopped, and every conversation reads as one nobody follows.
	 */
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
				const session = message.facts.sessionId;
				if (session !== undefined && session !== proxy.named) {
					proxy.named = session;
					this.#sessions.tell(message.agentId, session);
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
				if (message.ok) call.resolve(message.value);
				else call.reject(errorFromWire(message.error));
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

	/** Each conversation's usage, as the engine reports it. */
	onUsage(listener: (agentId: AgentId, usage: Usage) => void): () => void {
		return this.#usage.add(listener);
	}

	readonly #used = new Listeners<
		(agentId: AgentId, requests: readonly LiveRequest[]) => void
	>();

	/** The requests each conversation's CLI was answered, as it is. */
	onUsed(
		listener: (agentId: AgentId, requests: readonly LiveRequest[]) => void,
	): () => void {
		return this.#used.add(listener);
	}

	readonly #sessions = new Listeners<
		(agentId: AgentId, session: SessionId) => void
	>();

	/**
	 * Each conversation's CLI session, as the engine reports it: told when
	 * its facts name one they did not before (its first, or another after
	 * `/resume`). A conversation opened again on a new engine replays to the
	 * session it had, which its proxy keeps (`Proxy.named`), so it is not
	 * told again.
	 */
	onSession(
		listener: (agentId: AgentId, session: SessionId) => void,
	): () => void {
		return this.#sessions.add(listener);
	}

	/**
	 * The conversation the engine asks something for. One closed since it
	 * asked (an Agent closed while its conversation was opening) has stopped:
	 * the engine is still to hear of it.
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

	/** Tell `engine`, as long as it is the one that runs. */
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

	/**
	 * Start a stream on an Agent's machine for the engine: main's runtime
	 * composes and starts it, its bytes go to the engine on a port of their
	 * own, and main tells the engine how it ended.
	 */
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

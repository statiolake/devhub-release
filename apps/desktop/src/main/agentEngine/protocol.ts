/**
 * What main, the conversation engine (`engine.ts`) and the Agents page say to
 * each other. Plain data all three ways (structured clone).
 *
 * - **main → engine**: the settings the conversations run on; open a
 *   conversation, call one of its methods, hand it words of DevHub's, close it; answers to what the
 *   engine asked; for an Agent on another machine, the port a stream main
 *   started for it sends its bytes on, and how the stream ended; a page's
 *   port.
 * - **engine → main**: each conversation's facts when they change (the
 *   round's reading of it, its session, its MCP servers), its usage, the
 *   results of calls, and what it asks main for: where the host is and what
 *   it runs, a usage-limit record to keep, the held messages to keep (and
 *   to have kept before it goes on), a host on another machine to use,
 *   a stream or a command on that machine.
 * - **page ↔ engine**, over a `MessagePort` main handed out: attach, detach,
 *   and the events of what the page attached, batched per turn of the
 *   engine's loop. A transcript never passes main.
 */

import type { CodexNow } from "../agent/conversation/agentAdapter.js";
import type { ProgramEnded } from "../../model/endedWords.js";
import type { AgentId } from "../../model/ids.js";
import { type PendingMessage } from "../../model/conversation.js";
import type { ConversationSettings } from "../agent/conversation/conversation.js";
import type { LetGo } from "../agent/conversation/heldMessages.js";
import type { AdapterSpec } from "../agent/conversation/agentAdapter.js";
import type { Transcript } from "../../model/conversation.js";
import type { Usage } from "../../model/usage.js";
import type { ConversationEventBatch } from "../../ipc/conversation.js";
import type { AppErrorWire } from "../../ipc/failure.js";
import type { ConversationFacts } from "../agent/conversation/reading.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { ConversationHost } from "../agent/conversation/conversationHost.js";
import type { AsideFork } from "../agent/conversation/aside.js";
import {
	type HostLinkFailureCode,
	HostLinkFailure,
} from "../agent/conversation/hostFailure.js";
import type { SentRecord } from "../agent/conversation/hostLink.js";
import {
	ConversationRefused,
	type ConversationFailureOptions,
	ConversationStopped,
	SessionNotResumable,
	SessionsUnreadable,
} from "../agent/conversation/failures.js";
import { NamedFailure } from "../../model/failure.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import type { MachineNames } from "../../model/machineName.js";
import type { AgentSessionCommand } from "../terminal/ports.js";

export type { ConversationEventBatch };

/** What a conversation is made of, as main knows it when it opens one. */
export type EngineSpec = AdapterSpec & {
	/**
	 * The engine opens the host itself (an Agent on this machine): it asks
	 * main where (`prepare-host`), then follows the journal and writes on its
	 * own. Otherwise it follows the journal over main's runtime of that
	 * machine (`brokeredRuntime.ts`), and every other host call is main's
	 * (`host`).
	 */
	readonly hostHere: boolean;
};

/** The same, with what main keeps of it as it is opened. */
export type ConversationOpenSpec = EngineSpec & {
	/** The Agent's held messages, as main keeps them (`heldMessages.ts`). */
	readonly held: readonly PendingMessage[];
	/** What Codex's adapter asks for, as of now (`codex` follows). */
	readonly codex: CodexNow | undefined;
};

/**
 * Where a host on this machine is: main's answer to `prepare-host`. What
 * it runs is asked at each start (`cli`).
 */
export interface PreparedHost {
	readonly directory: string;
	readonly codex: CodexNow | undefined;
}

/** The handle's methods a call can name: everything but what main reads itself. */
export type CallMethod = Exclude<
	keyof ConversationHandle,
	"facts" | "held" | "opened" | "say"
>;

/** The host's methods main answers: everything but the journal, which the engine follows itself (`mainsHost`). */
export type HostMethod = Exclude<keyof ConversationHost, "lines">;

/** Where the journal of an Agent on another machine is: main's answer to `journal`. */
export interface JournalPlace {
	readonly directory: string;
	/** The runtime's `names`, for the link's sentences. */
	readonly machine: MachineNames;
}

/** How a command main ran for the engine ended: main's answer to `exec`. */
export type ExecAnswer =
	| (ProgramEnded & {
			readonly kind: "result";
			readonly stdout: Uint8Array;
			readonly stderr: Uint8Array;
	  })
	/** It went past a cap under `overflow: "fail"`: the engine says it in its own words. */
	| { readonly kind: "overflow" };

/** A failure crossing a process: its class is part of what it means. */
export type ErrorWire =
	| {
			readonly kind: "host-link";
			readonly code: HostLinkFailureCode;
			readonly message: string;
			readonly offset: number | undefined;
	  }
	| {
			readonly kind: "named";
			readonly name: string;
			readonly wire: AppErrorWire;
	  }
	/** Words written for a reader (`Refusal`): whose they are stays with them. */
	| {
			readonly kind: "refusal";
			readonly name: string;
			readonly message: string;
			readonly shown: string;
	  }
	| { readonly kind: "error"; readonly name: string; readonly message: string };

export type ToEngine =
	| { readonly type: "settings"; readonly settings: ConversationSettings }
	| {
			readonly type: "open";
			readonly agentId: AgentId;
			readonly spec: ConversationOpenSpec;
	  }
	| {
			readonly type: "call";
			readonly id: number;
			readonly agentId: AgentId;
			readonly method: CallMethod;
			readonly args: readonly unknown[];
	  }
	/** Words of DevHub's, which main holds already (`HeldRecord.say`). */
	| {
			readonly type: "say";
			readonly agentId: AgentId;
			readonly message: PendingMessage;
	  }
	| {
			readonly type: "codex";
			readonly agentId: AgentId;
			readonly now: CodexNow | undefined;
	  }
	| {
			readonly type: "answer";
			readonly id: number;
			readonly ok: true;
			readonly value: unknown;
	  }
	| {
			readonly type: "answer";
			readonly id: number;
			readonly ok: false;
			readonly error: ErrorWire;
	  }
	/** Carries the port the stream's bytes come on as its one transferred port. */
	| { readonly type: "stream-port"; readonly stream: number }
	/** `end` when the program ended, `error` when there was no answer. */
	| {
			readonly type: "stream-end";
			readonly stream: number;
			readonly end:
				| (ProgramEnded & { readonly stderr: Uint8Array })
				| undefined;
			readonly error: ErrorWire | undefined;
	  }
	/** Carries the page's port as its one transferred port. */
	| { readonly type: "page"; readonly page: number }
	| { readonly type: "page-gone"; readonly page: number };

export type EngineQuestion =
	| { readonly kind: "prepare-host" }
	/**
	 * The CLI the Agent's host starts now, whole (`RestartedCli`), on the
	 * session these arguments pick: a switch of profile, account or backend
	 * is a restart. Asked at each start, never at attaching to a host that
	 * is running.
	 */
	| { readonly kind: "cli"; readonly session: readonly string[] }
	/** Its host started that CLI in place of the one it ran, which is stopped. */
	| { readonly kind: "cli-started" }
	/**
	 * Start a host in the place of this Agent's, which cannot start its CLI
	 * again itself (`ReplaceHost`): the pane is main's. Answered once the
	 * new host is started.
	 */
	| {
			readonly kind: "replace-host";
			readonly cli: AgentSessionCommand;
			readonly mark: readonly string[];
			readonly why: string;
	  }
	| { readonly kind: "journal" }
	/** Whether a goal's check could be answered now (`GoalJudge.ready`): refused with what to set. */
	| { readonly kind: "goal-ready" }
	/** A goal's check (`GoalJudge.ask`): the reply. */
	| { readonly kind: "goal-check"; readonly prompt: string }
	/** Whether what its CLI runs on may be asked for more (`MayWrite`): why not, or null. */
	| { readonly kind: "may-write"; readonly atRest: boolean }
	/**
	 * Keep these as the Agent's held messages: answered once they are on
	 * disk, which a write of one to the CLI waits for (`heldMessages.ts`).
	 */
	| {
			readonly kind: "keep-held";
			readonly records: readonly PendingMessage[];
			/** What was let go of them since they were last kept. */
			readonly gone: readonly LetGo[];
	  }
	/**
	 * Answer a side question from a fork of the Agent's session
	 * (`AsidePorts.fork`), which main starts and ends: what came of it.
	 */
	| { readonly kind: "aside-fork"; readonly request: AsideFork }
	| {
			readonly kind: "exec";
			readonly argv: readonly string[];
			readonly cwd?: string;
			readonly env?: Readonly<Record<string, string | undefined>>;
			readonly stdin?: Uint8Array;
			readonly timeoutMs: number;
			readonly stdoutBytes: number;
			readonly stderrBytes: number;
			readonly overflow: "truncate" | "fail";
	  }
	| {
			readonly kind: "host";
			readonly method: HostMethod;
			readonly args: readonly unknown[];
	  };

export type FromEngine =
	| {
			readonly type: "facts";
			readonly agentId: AgentId;
			readonly facts: ConversationFacts;
	  }
	| { readonly type: "usage"; readonly agentId: AgentId; readonly usage: Usage }
	| {
			readonly type: "result";
			readonly id: number;
			readonly ok: true;
			readonly value: unknown;
	  }
	| {
			readonly type: "result";
			readonly id: number;
			readonly ok: false;
			readonly error: ErrorWire;
	  }
	| {
			readonly type: "ask";
			readonly id: number;
			readonly agentId: AgentId;
			readonly question: EngineQuestion;
	  }
	/** A stream on `agentId`'s machine, for its `HostLink` here (`StreamRequest` as data). */
	| {
			readonly type: "stream-open";
			readonly stream: number;
			readonly agentId: AgentId;
			readonly argv: readonly string[];
			readonly cwd?: string;
			readonly env?: Readonly<Record<string, string | undefined>>;
	  }
	| { readonly type: "stream-cancel"; readonly stream: number };

export type PageToEngine =
	| { readonly type: "attach"; readonly agentId: string; readonly rid: number }
	/** Whether the conversation it attached is the one still followed. */
	| {
			readonly type: "still-followed";
			readonly agentId: string;
			readonly rid: number;
	  }
	| { readonly type: "detach"; readonly agentId: string };

export type EngineToPage =
	/** Every event up to now was sent before it. */
	| {
			readonly type: "still-followed";
			readonly rid: number;
			readonly followed: boolean;
	  }
	| {
			readonly type: "attached";
			readonly rid: number;
			readonly transcript: Transcript;
			readonly revision: number;
	  }
	| {
			readonly type: "attach-failed";
			readonly rid: number;
			readonly message: string;
	  }
	| { readonly type: "events"; readonly batch: ConversationEventBatch };

/** Made again as the first was, its moment and whether it is shown already: a failure crossing is not a new one. */
const NAMED: Readonly<
	Record<
		string,
		(reason: Reason, first: ConversationFailureOptions) => NamedFailure
	>
> = {
	ConversationRefused: (reason, first) =>
		new ConversationRefused(reason, first),
	ConversationStopped: (reason, first) =>
		new ConversationStopped(reason, first),
	SessionNotResumable: (reason, first) =>
		new SessionNotResumable(reason, first),
	SessionsUnreadable: (reason, first) => new SessionsUnreadable(reason, first),
};

export function errorToWire(error: unknown): ErrorWire {
	if (error instanceof HostLinkFailure) {
		return {
			kind: "host-link",
			code: error.code,
			message: error.message,
			offset: error.offset,
		};
	}
	if (error instanceof NamedFailure) {
		return { kind: "named", name: error.name, wire: error.wire };
	}
	if (error instanceof Refusal) {
		return {
			kind: "refusal",
			name: error.name,
			message: error.message,
			shown: error.shown,
		};
	}
	if (error instanceof Error) {
		return { kind: "error", name: error.name, message: error.message };
	}
	return { kind: "error", name: "Error", message: String(error) };
}

/** The failure `errorToWire` was made from, as near as this side can make it: the same class, words and code. */
export function errorFromWire(wire: ErrorWire): Error {
	switch (wire.kind) {
		case "host-link":
			return new HostLinkFailure(wire.code, wire.message, wire.offset);
		case "named": {
			const make = NAMED[wire.name];
			const { detail, technical, timestampMs, reported } = wire.wire;
			if (make !== undefined && typeof detail === "string")
				return make(
					{ message: technical ?? detail, shown: detail },
					{ timestampMs, reported },
				);
			const failure = new NamedFailure(wire.wire);
			failure.name = wire.name;
			return failure;
		}
		case "refusal": {
			const failure = new Refusal(wire.message, wire.shown);
			failure.name = wire.name;
			return failure;
		}
		case "error": {
			const failure = new Error(wire.message);
			failure.name = wire.name;
			return failure;
		}
	}
}

export type { SentRecord };

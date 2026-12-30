/**
 * What main, the conversation engine (`engine.ts`) and the Agents page say to
 * each other, as plain data (structured clone). The page and the engine speak
 * over a `MessagePort` main handed out: a transcript never passes main.
 */

import type { ExecRequest, StreamRequest } from "../runtime/runtime.js";
import type { ChildRequest } from "../terminal/childRun.js";
import type { ProgramBytes } from "../../model/endedWords.js";
import type { AgentId } from "../../model/ids.js";
import type {
	ConversationSettings,
	Runs,
} from "../agent/conversation/conversation.js";
import type { LetGoMessage } from "../agent/conversation/heldMessages.js";
import type {
	CodexNow,
	AdapterSpec,
} from "../agent/conversation/agentAdapter.js";
import type { PendingMessage } from "../../model/conversation.js";
import type { LiveRequest } from "../../model/tokenRequest.js";
import type { Usage } from "../../model/usage.js";
import type {
	ConversationSnapshot,
	ConversationEventBatch,
} from "../../ipc/conversation.js";
import type { ConversationFacts } from "../agent/conversation/reading.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { HostMethod } from "../agent/conversation/conversationHost.js";
import type { AsideFork } from "../agent/conversation/aside.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import type { SentRecord } from "../agent/conversation/hostLink.js";
import { CONVERSATION_FAILURES } from "../agent/conversation/failures.js";
import { NamedFailure } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import type { MachineNames } from "../../model/machineName.js";
import type { AgentSessionCommand } from "../terminal/ports.js";

export type { ConversationEventBatch };

export type EngineSpec = AdapterSpec & {
	/** An Agent on this machine: the engine opens its host itself. */
	readonly hostHere: boolean;
};

/** With what main keeps of it as it is opened. */
export type ConversationOpenSpec = EngineSpec & {
	readonly held: readonly PendingMessage[];
	/** As of now: a `codex` message follows each change. */
	readonly codex: CodexNow | undefined;
};

export interface PreparedHost {
	readonly directory: string;
	readonly codex: CodexNow | undefined;
}

/** The handle's methods a call can name: everything but what main reads itself. */
export type CallMethod = Exclude<
	keyof ConversationHandle,
	"facts" | "held" | "opened" | "say"
>;

/** Main's answer to `journal`. */
export interface JournalPlace {
	readonly directory: string;
	/** For the link's sentences. */
	readonly machine: MachineNames;
}

/** Main's answer to `exec`. */
export type ExecAnswer =
	| (ProgramBytes & { readonly kind: "result" })
	/** Past a cap under `overflow: "fail"`: the engine says it in its own words. */
	| { readonly kind: "overflow" };

/** A failure crossing a process: its class is part of what it means. */
export type ErrorWire =
	| ({ readonly kind: "host-link" } & Pick<
			HostLinkFailure,
			"code" | "message" | "offset"
	  >)
	| ({ readonly kind: "named" } & Pick<NamedFailure, "name" | "wire">)
	/** Words written for a reader (`Refusal`): whose they are stays with them. */
	| ({ readonly kind: "refusal" } & Pick<Refusal, "name" | "message" | "shown">)
	| ({ readonly kind: "error" } & Pick<Error, "name" | "message">);

type Settled = { readonly id: number } & (
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly error: ErrorWire }
);

export type ToEngine =
	| { readonly type: "settings"; readonly settings: ConversationSettings }
	/** `EngineClient.membersAre`. */
	| { readonly type: "members"; readonly ids: readonly AgentId[] }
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
	/** Main holds them already (`HeldRecord.say`). */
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
	| ({ readonly type: "answer" } & Settled)
	/** Its one transferred port is the one the stream's bytes come on. */
	| { readonly type: "stream-port"; readonly stream: number }
	/** `end` when the program ended, `error` when there was no answer. */
	| {
			readonly type: "stream-end";
			readonly stream: number;
			readonly end: Omit<ProgramBytes, "stdout"> | undefined;
			readonly error: ErrorWire | undefined;
	  }
	/** Its one transferred port is the page's. */
	| { readonly type: "page"; readonly page: number }
	| { readonly type: "page-gone"; readonly page: number };

export type EngineQuestion =
	| { readonly kind: "prepare-host" }
	/**
	 * Asked at each start of the Agent's CLI, never at attaching to a host that is
	 * running. `session`: the arguments that pick it.
	 */
	| { readonly kind: "cli"; readonly session: readonly string[] }
	/** The CLI it ran before is stopped. */
	| { readonly kind: "cli-started" }
	/**
	 * The Agent's pane is main's. Answered once the new host is started
	 * (`ReplaceHost`).
	 */
	| {
			readonly kind: "replace-host";
			readonly cli: AgentSessionCommand;
			readonly mark: readonly string[];
			readonly why: string;
	  }
	| { readonly kind: "journal" }
	/** `GoalJudge.ready`. */
	| { readonly kind: "goal-ready" }
	/** `GoalJudge.ask`. */
	| { readonly kind: "goal-check"; readonly prompt: string }
	/** `MayWrite`: why not, or null. */
	| { readonly kind: "may-write"; readonly runs: Runs }
	/**
	 * Answered once they are on disk, which a write of one to the CLI waits for
	 * (`heldMessages.ts`).
	 */
	| {
			readonly kind: "keep-held";
			readonly records: readonly PendingMessage[];
			/** Since they were last kept. */
			readonly gone: readonly LetGoMessage[];
	  }
	/** `AsidePorts.fork`: main starts the fork and ends it. */
	| { readonly kind: "aside-fork"; readonly request: AsideFork }
	| (Pick<ExecRequest, "argv" | "cwd" | "env" | "stdin"> &
			Pick<ChildRequest, "stdoutBytes" | "stderrBytes" | "overflow"> & {
				readonly kind: "exec";
				readonly timeoutMs: number;
			})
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
	/** `ConversationPorts.used`. */
	| {
			readonly type: "used";
			readonly agentId: AgentId;
			readonly requests: readonly LiveRequest[];
	  }
	| ({ readonly type: "result" } & Settled)
	| {
			readonly type: "ask";
			readonly id: number;
			readonly agentId: AgentId;
			readonly question: EngineQuestion;
	  }
	| ({
			readonly type: "stream-open";
			readonly stream: number;
			readonly agentId: AgentId;
	  } & Pick<StreamRequest, "argv" | "cwd" | "env">)
	| { readonly type: "stream-cancel"; readonly stream: number };

export type PageToEngine =
	| { readonly type: "attach"; readonly agentId: AgentId; readonly rid: number }
	| {
			readonly type: "still-followed";
			readonly agentId: AgentId;
			readonly rid: number;
	  }
	| { readonly type: "detach"; readonly agentId: AgentId };

export type EngineToPage =
	/** Every event up to now was sent before it. */
	| {
			readonly type: "still-followed";
			readonly rid: number;
			readonly followed: boolean;
	  }
	| ({ readonly type: "attached"; readonly rid: number } & ConversationSnapshot)
	| {
			readonly type: "attach-failed";
			readonly rid: number;
			readonly message: string;
	  }
	| { readonly type: "events"; readonly batch: ConversationEventBatch };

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

export function errorFromWire(wire: ErrorWire): Error {
	switch (wire.kind) {
		case "host-link":
			return new HostLinkFailure(wire.code, wire.message, wire.offset);
		case "named": {
			// Its moment and whether it is shown already are the first's: a
			// failure crossing is not a new one.
			const { code, technical, timestampMs, reported } = wire.wire;
			const shown = wire.wire.detail ?? "";
			if (Object.hasOwn(CONVERSATION_FAILURES, code))
				return new CONVERSATION_FAILURES[
					code as keyof typeof CONVERSATION_FAILURES
				]({ message: technical ?? shown, shown }, { timestampMs, reported });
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

export interface WaitingCall {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
}

export function settle(call: WaitingCall, settled: Settled): void {
	if (settled.ok) call.resolve(settled.value);
	else call.reject(errorFromWire(settled.error));
}

export type { SentRecord };

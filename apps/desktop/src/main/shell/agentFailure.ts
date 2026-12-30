/**
 * Who a refused operation is about, and what to call the refusal.
 *
 * **A failure is shown at its subject.** Only one with nothing to stand on, the
 * runtime unreachable for everything, is the application speaking: one banner
 * across the whole window for every refusal would blame a runtime for a missing
 * profile, a closed workspace and a wedged tmux alike, and name none of them.
 */

import { isOneOf } from "../../model/oneOf.js";
import { agentRefusal } from "../../model/requestRefusals.js";
import type { MachineId } from "../../model/machineId.js";
import { SessionNotResumable } from "../agent/conversation/failures.js";
import type { AppErrorCode, AppError } from "../../model/appError.js";
import type { AgentFailureCode } from "../../model/agentFailure.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { type DiagnosticCode, ROOT_UNREADABLE } from "../../model/close.js";
import { agentFailureSummary } from "../../model/agentFailureWords.js";
import { errorWireAt, reasonOf, withReason } from "../../model/failure.js";
import { SecretMissing, SecretRefused } from "../secrets/resolver.js";
import { isTimedOut, PortFailure, NOT_REACHABLE } from "../terminal/ports.js";
import {
	bothRead,
	Declined,
	type Reason,
	Refusal,
} from "../../model/refusal.js";
import type { PortRefusal } from "../../model/intents.js";

/**
 * The subject is known at every raising site, and each carries its own
 * vocabulary, because they are drawn by different surfaces.
 */
export type RefusedOperation =
	| (Omit<PortRefusal, "secret"> & {
			readonly subject: "agent";
			readonly id: AgentId;
	  })
	| {
			readonly subject: "workspace";
			readonly id: WorkspaceId;
			readonly code: DiagnosticCode;
	  }
	| (Omit<PortRefusal, "secret"> & {
			/**
			 * A machine that would not answer a round asked about all of its Agents.
			 *
			 * Its own subject, because it is the one refusal that is not an event: the
			 * round that raised it runs again a cadence tick later and will raise it
			 * again, so what is true is not "this failed" but "how its Agents are cannot
			 * be read".
			 */
			readonly subject: "machine";
			readonly id: MachineId;
	  })
	| {
			readonly subject: "app";
			readonly code: AppErrorCode;
			readonly reason?: Reason;
	  };

/**
 * What the Agent port's refusal is called, kind for kind
 * (`AGENT_FAILURE_CODES`). A failure whose program's words are all there is
 * (`PortFailure.technical`) is, to the person, what its code says.
 */
export function portRefusal(error: unknown): PortRefusal {
	if (error instanceof SecretRefused) {
		return {
			code: "agent_profile_unavailable",
			reason: reasonOf(error),
			...(error instanceof SecretMissing ? { secret: error.ref } : {}),
		};
	}
	if (error instanceof ProfileUnavailable) {
		return { code: "agent_profile_unavailable", reason: reasonOf(error) };
	}
	if (error instanceof SessionNotResumable) {
		const detail = error.wire.detail;
		return {
			code: "agent_profile_unavailable",
			...(detail === undefined || detail === null
				? {}
				: { reason: bothRead(detail) }),
		};
	}
	if (error instanceof Declined)
		return { code: "declined", reason: reasonOf(error) };
	// Declined by DevHub: no runtime was asked for anything.
	if (error instanceof Refusal) {
		return { code: "request_refused", reason: reasonOf(error) };
	}
	if (!(error instanceof PortFailure)) {
		return { code: "tmux_command_failed", reason: reasonOf(error) };
	}
	const code: AgentFailureCode =
		isOneOf(NOT_REACHABLE, error.code) || error.code === "incompatible"
			? "agent_runtime_unavailable"
			: isTimedOut(error)
				? "tmux_command_timed_out"
				: error.code === "conflict"
					? "tmux_session_conflict"
					: isOneOf(ROOT_UNREADABLE, error.code)
						? "workspace_unavailable"
						: "tmux_command_failed";
	const reason =
		error.reason ??
		(error.technical === undefined
			? undefined
			: { message: error.technical, shown: agentFailureSummary(code) });
	return { code, ...(reason === undefined ? {} : { reason }) };
}

/** `portRefusal` of a start that failed: its reason said always, for the Agent's pane shows it. */
export function startFailed(
	failure: unknown,
): PortRefusal & { readonly reason: Reason } {
	const refusal = portRefusal(failure);
	return { ...refusal, reason: refusal.reason ?? reasonOf(failure) };
}

/**
 * A profile whose program is not on the machine its Agent starts on, in the
 * sentence that says where it was looked for (`executableMissing`).
 */
export class ProfileUnavailable extends Refusal {
	override readonly name = "ProfileUnavailable";
}

/**
 * A round asked about every Agent on a machine has no single pane to stand in,
 * but it does have a machine, and the machine is what the person needs told.
 */
export function agentSubject(
	agentId: AgentId | undefined,
	refusal: Omit<PortRefusal, "secret">,
	machine?: MachineId,
): OperationRefusal {
	if (agentId !== undefined)
		return { subject: "agent", id: agentId, ...refusal };
	if (machine !== undefined)
		return { subject: "machine", id: machine, ...refusal };
	return {
		subject: "app",
		code: "agent_runtime_unavailable",
		...(refusal.reason === undefined ? {} : { reason: refusal.reason }),
	};
}

/**
 * A refusal an *operation* ends in: every subject but a Workspace's, whose
 * `DiagnosticCode` is the state of a row and not the answer to a request.
 */
export type OperationRefusal = Exclude<
	RefusedOperation,
	{ readonly subject: "workspace" }
>;

/**
 * What the request that was waiting on it (a page, or `devhub` printing it) is
 * answered: the same code and sentence the failure was drawn with at its
 * subject.
 */
export function refusalWire(failure: OperationRefusal): AppError {
	return failure.subject === "app"
		? withReason(errorWireAt(failure.code), failure.reason)
		: agentRefusal(failure).wire;
}

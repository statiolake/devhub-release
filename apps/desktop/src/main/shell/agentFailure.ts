/**
 * Who a refused operation is about, and what to call the refusal.
 *
 * Both halves of one rule — **a failure is shown at its subject** — kept
 * together and kept out of the controller, because both are decisions with
 * right and wrong answers that a test can pin, and neither needs an Electron
 * window to make.
 *
 * A failure about one Agent belongs in that Agent's own pane, where the thing
 * it is about is on screen. A failure about one workspace belongs in that
 * workspace's surface. Only a failure with nothing to stand on — the runtime
 * unreachable for everything, not for one pane — is the application speaking,
 * and only those are app-wide alerts. The controller used to publish
 * `agent_runtime_unavailable` for every refusal there was, so a missing
 * profile, a closed workspace and a wedged tmux all produced one banner across
 * the whole window, all three blaming a runtime and none of them naming what
 * they were about.
 */

import type { MachineId } from "../../model/machineId.js";
import { SessionNotResumable } from "../agent/conversation/failures.js";
import type { AppErrorCodeWire, AppErrorWire } from "../../ipc/failure.js";
import type { AgentFailureCode } from "../../model/agentFailure.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { DiagnosticCode } from "../../model/close.js";
import { agentFailureSummary } from "../../model/agentFailureWords.js";
import { errorWireAt, reasonOf, withReason } from "../../model/failure.js";
import { agentRefusal } from "../../model/wire.js";
import { SecretMissing, SecretRefused } from "../secrets/resolver.js";
import { PortFailure } from "../terminal/ports.js";
import { bothRead, type Reason, Refusal } from "../../model/refusal.js";

/**
 * A refused operation, and the thing it is about.
 *
 * The subject is what decides where it is shown, and it is known at every
 * raising site — a start, an inject, a rename, a stop, an attach all name the
 * Agent they are for. Carrying it means the renderer never has to guess, and
 * the switch that routes it fails to compile when a fourth kind of subject
 * appears rather than quietly sending it to the app.
 *
 * Each subject carries its own vocabulary, because they are drawn by different
 * surfaces: an Agent's pane speaks `AgentFailureCode`, a workspace's speaks
 * the same `DiagnosticCode` its `unavailable` state already does, and only the
 * app-wide alert speaks `AppErrorCodeWire`. The subject is the discriminant,
 * so a code that does not belong to the surface it is being sent to is a type
 * error rather than a sentence nobody can draw.
 */
export type RefusedOperation =
	| {
			readonly subject: "agent";
			readonly id: AgentId;
			readonly code: AgentFailureCode;
			readonly reason?: Reason;
	  }
	| {
			readonly subject: "workspace";
			readonly id: WorkspaceId;
			readonly code: DiagnosticCode;
	  }
	| {
			/**
			 * A machine that would not answer a round asked about all of its
			 * Agents.
			 *
			 * Its own subject, because it is the one refusal that is not an event:
			 * the round that raised it runs again a cadence tick later and will
			 * raise it again, so what is true is not "this failed" but "how its
			 * Agents are cannot be read". Told as a condition, once while it
			 * stands (`MachineReach.failed`).
			 */
			readonly subject: "machine";
			readonly id: MachineId;
			readonly code: AgentFailureCode;
			readonly reason?: Reason;
	  }
	| {
			readonly subject: "app";
			readonly code: AppErrorCodeWire;
			readonly reason?: Reason;
	  };

/**
 * What the Agent port's refusal is called, kind for kind.
 *
 * Every one of these used to arrive as "the agent runtime is unavailable",
 * which sent the reader to look at a tmux that was working perfectly. They are
 * four different things to do next: the runtime cannot be reached at all, it
 * ran the command and refused it, it did not answer inside the bound, or the
 * session DevHub needs is not the session that is there.
 *
 * `reason` is what the failure says to each of its readers: the Agent's row
 * and page are drawn the person's, `devhub --tell` answers whoever asked's
 * (`Reason`). A failure whose program's words are all there is
 * (`PortFailure.technical`) is, to the person, what its code says.
 */
export function portRefusal(error: unknown): {
	readonly code: AgentFailureCode;
	readonly reason?: Reason;
	readonly secret?: string;
} {
	// The secret a profile names could not be read: which, and what to do.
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
	// Declined, by DevHub or by the person: no runtime was asked for anything.
	if (error instanceof Refusal) {
		return { code: "request_refused", reason: reasonOf(error) };
	}
	if (!(error instanceof PortFailure)) {
		return { code: "tmux_command_failed" };
	}
	const code: AgentFailureCode =
		// A socket tmux cannot use is the runtime not being reachable at all,
		// and its reason says which socket and why.
		error.code === "unavailable" ||
		error.code === "incompatible" ||
		error.code === "socket_path_too_long" ||
		error.code === "socket_unusable"
			? "agent_runtime_unavailable"
			: error.code === "timed_out"
				? "tmux_command_timed_out"
				: error.code === "conflict"
					? "tmux_session_conflict"
					: error.code === "root_missing" || error.code === "root_inaccessible"
						? "workspace_unavailable"
						: "tmux_command_failed";
	const reason =
		error.reason ??
		(error.technical === undefined
			? undefined
			: { message: error.technical, shown: agentFailureSummary(code) });
	return { code, ...(reason === undefined ? {} : { reason }) };
}

/**
 * A profile whose program is not on the machine its Agent starts on, in the
 * sentence that says where it was looked for (`executableMissing`).
 */
export class ProfileUnavailable extends Refusal {
	override readonly name = "ProfileUnavailable";
}

/**
 * Send a failure to the Agent it is about, to the machine when it is about all
 * of them, and to the app when there is not even a machine to name.
 *
 * A reconcile is asked either for one Agent or for every Agent on one machine,
 * and that is exactly the line between the surfaces: a round that could not run
 * is that machine being unreachable for everything, which has no single pane to
 * stand in — but it does have a machine, and the machine is what the person
 * needs told. Only a refusal with no machine either (there is no runtime at
 * all) is the application speaking.
 */
export function agentSubject(
	agentId: AgentId | undefined,
	refusal: { readonly code: AgentFailureCode; readonly reason?: Reason },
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
 * The words a refused operation is answered in.
 *
 * The request that was waiting on it — a page, or `devhub` printing it — is
 * answered with the same code and sentence the failure was drawn with at its
 * subject, so there is one account of it wherever it is read. An Agent's or a
 * machine's refusal is the Agent port's, named as `agentRefusal` names it.
 */
export function refusalWire(failure: OperationRefusal): AppErrorWire {
	return failure.subject === "app"
		? withReason(errorWireAt(failure.code), failure.reason)
		: agentRefusal(failure.code, failure.reason).wire;
}

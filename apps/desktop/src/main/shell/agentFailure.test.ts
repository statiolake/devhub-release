/**
 * Who a refusal is about, and what it is called.
 *
 * The rule under test: a failure is shown at its subject. So
 * what is pinned here is the subject each raising site names and the code each
 * kind of port refusal gets — the two decisions that used to be one answer for
 * everything, and the two that a renderer must never be left to guess at.
 */

import { agentRefusal } from "../../model/requestRefusals.js";
import { machineOfHost } from "../../model/machineId.js";
import { describe, expect, it } from "vitest";
import { agentId as parseAgentId } from "../../model/ids.js";
import { FolderTrustRefused } from "../trust/folderTrust.js";
import { SecretMissing, SecretRefused } from "../secrets/resolver.js";
import { portFailure } from "../terminal/ports.js";
import { agentSubject, portRefusal, refusalWire } from "./agentFailure.js";
import { SessionNotResumable } from "../agent/conversation/failures.js";
import { errorWire, errorWireAt } from "../../model/failure.js";
import { bothRead } from "../../model/refusal.js";
import { agentFailureSummary } from "../../model/agentFailureWords.js";

const AGENT = parseAgentId("550e8400-e29b-41d4-a716-4466554400a0");

describe("what a port refusal is called", () => {
	// Four things to do next, so four codes. Reading them as one is what sent
	// people to look at a tmux that was answering perfectly.
	it.each([
		["unavailable", "agent_runtime_unavailable"],
		["incompatible", "agent_runtime_unavailable"],
		["failed", "tmux_command_failed"],
		["timed_out", "tmux_command_timed_out"],
		["conflict", "tmux_session_conflict"],
		["root_missing", "workspace_unavailable"],
		["root_inaccessible", "workspace_unavailable"],
		// No server was reached, so the runtime is what cannot be reached; the
		// detail says which socket and why.
		["socket_path_too_long", "agent_runtime_unavailable"],
		["socket_unusable", "agent_runtime_unavailable"],
	] as const)("calls a %s port failure %s", (kind, code) => {
		expect(portRefusal(portFailure(kind)).code).toBe(code);
	});

	it("carries what the port says to each of its readers", () => {
		const reason = {
			message: "tmux was not found on the configured PATH.",
			shown: "PATH に tmux が見つかりません。",
		};
		expect(portRefusal(portFailure("unavailable", { reason }))).toEqual({
			code: "agent_runtime_unavailable",
			reason,
		});
	});

	it("says to the person what its code says, where the program's words are all there is", () => {
		expect(
			portRefusal(portFailure("failed", { technical: "write EPIPE" })),
		).toEqual({
			code: "tmux_command_failed",
			reason: {
				message: "write EPIPE",
				shown: agentFailureSummary("tmux_command_failed"),
			},
		});
	});

	it("says nothing it was not told", () => {
		expect(portRefusal(portFailure("failed")).reason).toBeUndefined();
	});

	it("names the secret a start was refused for the want of, and none for one that could not be read", () => {
		const ref = "devhub://local/openai-api-key";
		const missing = portRefusal(new SecretMissing(ref, "登録されていません"));
		expect(missing).toEqual({
			code: "agent_profile_unavailable",
			reason: bothRead("登録されていません"),
			secret: ref,
		});
		expect(
			agentRefusal(missing.code, missing.reason, missing.secret).wire,
		).toMatchObject({ code: "agent_profile_unavailable", secret: ref });
		expect(portRefusal(new SecretRefused("読めませんでした"))).toEqual({
			code: "agent_profile_unavailable",
			reason: bothRead("読めませんでした"),
		});
	});

	it("is no failure of the terminal's where the person did not trust the folder", () => {
		const no = "信頼しなかったため、エージェントを始めませんでした。";
		const refusal = portRefusal(new FolderTrustRefused(no));
		expect(refusal).toEqual({ code: "request_refused", reason: bothRead(no) });
		expect(agentRefusal(refusal.code, refusal.reason).wire).toMatchObject({
			code: "request_refused",
			detail: no,
		});
	});

	it("treats anything that is not a port failure as a refused command", () => {
		expect(portRefusal(new Error("boom"))).toEqual({
			code: "tmux_command_failed",
		});
	});
});

describe("a launch that cannot resume the session it was asked to", () => {
	// Not tmux: the profile cannot start this Agent the way it was asked to.
	it("is the profile's refusal, in the words that say which session and where", () => {
		expect(
			portRefusal(new SessionNotResumable("Claude has no session s1 in /w")),
		).toEqual({
			code: "agent_profile_unavailable",
			reason: bothRead("Claude has no session s1 in /w"),
		});
	});
});

/**
 * A session that could not be resumed was refused under "The native app shell is
 * unavailable.": a refusal DevHub words itself went through the one
 * conversion as an unknown failure. It is drawn as itself, wherever it ends.
 */
describe("a session DevHub cannot go on with, on the wire", () => {
	it("is its own code and title, with the reason as the detail, not the app shell's catch-all", () => {
		const wire = errorWire(
			new SessionNotResumable(
				"DevHub cannot tell which Claude session this terminal Agent is in",
			),
		);
		expect(wire.code).toBe("conversation_not_resumable");
		expect(wire.summary).toBe("このセッションを続けられません。");
		expect(wire.summary).not.toBe(errorWireAt("unexpected_failure").summary);
		expect(wire.detail).toBe(
			"DevHub cannot tell which Claude session this terminal Agent is in",
		);
		expect(wire.module).toBe("agent");
	});
});

describe("who a refusal is about", () => {
	it("is the Agent, when the raising site named one", () => {
		expect(agentSubject(AGENT, { code: "tmux_session_conflict" })).toEqual({
			subject: "agent",
			id: AGENT,
			code: "tmux_session_conflict",
		});
	});

	it("is the app, when the failure is about every Agent there is", () => {
		// A sweep that could not run is the runtime unreachable for everything,
		// which has no single pane to stand in — the one case that is still an
		// app-wide alert.
		expect(agentSubject(undefined, { code: "tmux_command_failed" })).toEqual({
			subject: "app",
			code: "agent_runtime_unavailable",
		});
	});

	it("keeps the reason whichever surface it goes to", () => {
		const reason = { message: "no socket", shown: "ソケットがありません。" };
		const refusal = { code: "agent_runtime_unavailable", reason } as const;
		expect(agentSubject(AGENT, refusal)).toMatchObject({ reason });
		expect(agentSubject(undefined, refusal)).toMatchObject({ reason });
	});
});

/**
 * That the name the port chose is the name the person is shown.
 *
 * Live on a host, a New Agent that hit a session conflict arrived as
 * `{"code":"agent_runtime_unavailable","detail":"terminal runtime conflict"}`:
 * `portRefusal` was never consulted on the launch path, and the wire had
 * nothing to turn "the agent port failed" into but the runtime being
 * unavailable. Two hops, and the code has to survive both.
 */
describe("the code a refused launch reaches the wire with", () => {
	it("is the one the port chose, not the port's own name", () => {
		const refusal = portRefusal(portFailure("conflict"));
		expect(refusal.code).toBe("tmux_session_conflict");

		const wire = agentRefusal(
			refusal.code,
			bothRead("the session DevHub needs is not the one that is there"),
		).wire;
		expect(wire.code).toBe("tmux_session_conflict");
		expect(wire.detail).toBe(
			"the session DevHub needs is not the one that is there",
		);
	});
});

describe("the words a refused operation is answered in", () => {
	// The same words its subject was drawn with, so the request waiting on it
	// — the page, or `devhub` printing it — never reads another sentence.
	it("are the app notice's own for an app-wide refusal", () => {
		expect(
			refusalWire({
				subject: "app",
				code: "workspace_unavailable",
				reason: {
					message: "/src/api: ENOTDIR",
					shown: "/src/api をワークスペースとして開けませんでした。",
				},
			}),
		).toMatchObject({
			code: "workspace_unavailable",
			summary: errorWireAt("workspace_unavailable").summary,
			detail: "/src/api をワークスペースとして開けませんでした。",
			technical: "/src/api: ENOTDIR",
		});
	});

	it("name the Agent port's refusal for an Agent or a machine", () => {
		for (const failure of [
			{
				subject: "agent",
				id: AGENT,
				code: "tmux_command_timed_out",
				reason: bothRead("tmux did not answer."),
			},
			{
				subject: "machine",
				id: machineOfHost("build-box.example.com"),
				code: "tmux_command_timed_out",
				reason: bothRead("tmux did not answer."),
			},
		] as const) {
			expect(refusalWire(failure)).toMatchObject({
				code: "tmux_command_timed_out",
				detail: "tmux did not answer.",
			});
		}
	});
});

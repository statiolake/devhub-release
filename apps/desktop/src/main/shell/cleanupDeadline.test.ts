import { describe, expect, it } from "vitest";
import { errorWireAt, NamedFailure, withSummary } from "../../model/failure.js";
import { signInFailure, unreachableFailure } from "../runtime/sshFailures.js";
import {
	CloseTimeout,
	sessionsLeftRunning,
	sessionsLeftRunningDetail,
	withCloseDeadline,
} from "./cleanupDeadline.js";

describe("a step of a workspace close", () => {
	it("passes through the answer it got", async () => {
		await expect(
			withCloseDeadline("editor", Promise.resolve(true), 50),
		).resolves.toBe(true);
	});

	it("passes through the failure it got", async () => {
		await expect(
			withCloseDeadline("terminal", Promise.reject(new Error("no tmux")), 50),
		).rejects.toThrow("no tmux");
	});

	it("ends by itself when nothing ever answers", async () => {
		const never = new Promise<void>(() => undefined);
		const error: unknown = await withCloseDeadline("agents", never, 10).catch(
			(raw: unknown) => raw,
		);
		expect(error).toBeInstanceOf(CloseTimeout);
		expect((error as CloseTimeout).diagnostic).toBe("close_agents_unknown");
	});
});

describe("a close whose machine does not answer", () => {
	// sshd out of sessions on the ControlMaster: OpenSSH exits 255 with nothing on
	// stdout, and `clientFailure` reads that as the host being unreachable.
	const unreachable = unreachableFailure(
		"build-box.example.com",
		"mux_client_request_session: send fds failed\n",
	);

	it("names what is still running, and on which machine", () => {
		expect(
			sessionsLeftRunning("terminal", "build-box.example.com", unreachable),
		).toBe("build-box.example.com のターミナル");
		expect(
			sessionsLeftRunning("agents", "build-box.example.com", unreachable),
		).toBe("build-box.example.com のエージェント");
	});

	it("says it in one sentence, however many steps left something", () => {
		const said = sessionsLeftRunningDetail([
			"build-box.example.com のエージェント",
			"build-box.example.com のターミナル",
		]);
		expect(said).toContain("build-box.example.com のエージェント");
		expect(said).toContain("build-box.example.com のターミナル");
		// In the person's terms: no word of the system's.
		expect(said).not.toContain("tmux");
		expect(said).toMatch(
			/次にそのマシンへ接続できたときに、DevHub が閉じます。$/u,
		);
	});

	it("continues past a machine DevHub stopped connecting to until it is signed in again", () => {
		expect(
			sessionsLeftRunning(
				"agents",
				"build-box.example.com",
				signInFailure("build-box.example.com", "the person cancelled it"),
			),
		).toBe("build-box.example.com のエージェント");
	});

	it("does not continue past a machine that answered and refused", () => {
		const refused = new NamedFailure(
			withSummary(errorWireAt("tmux_command_failed"), "no such session"),
		);
		expect(
			sessionsLeftRunning("terminal", "build-box.example.com", refused),
		).toBeUndefined();
	});

	it("does not continue past a step that ran out of time", () => {
		expect(
			sessionsLeftRunning(
				"terminal",
				"build-box.example.com",
				new CloseTimeout("close_terminal_unknown"),
			),
		).toBeUndefined();
	});

	it("applies to no other step", () => {
		// Forgetting a workspace whose folder is still on a disk DevHub cannot see is
		// forgetting where the work is.
		for (const step of ["editor", "worktree", "state"] as const) {
			expect(
				sessionsLeftRunning(step, "build-box.example.com", unreachable),
			).toBeUndefined();
		}
	});
});

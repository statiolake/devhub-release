import { sessionId } from "../../model/ids.js";
import { describe, expect, it } from "vitest";
import { guiAgentCli } from "../agent/conversation/hostCommand.js";
import {
	resumedSession,
	withSession,
} from "../agent/conversation/sessionArgs.js";
import {
	forkArgs,
	forksClaudeSession,
} from "../agent/conversation/claude/sessionArgs.js";

const SESSION = sessionId("11111111-2222-4333-8444-555555555555");

describe("the fork's arguments", () => {
	it("fork the session, never resume it in place", async () => {
		expect(forkArgs(SESSION)).toEqual(["--resume", SESSION, "--fork-session"]);
		expect(forksClaudeSession(forkArgs(SESSION))).toBe(true);
		expect(forksClaudeSession(["--resume", SESSION])).toBe(false);
	});

	it("are the orchestrator's profile flags with the fork after them, in stream-json", async () => {
		const profile = {
			kind: "claude" as const,
			command: "/usr/bin/claude",
			args: [
				"--permission-mode",
				"auto",
				"--model",
				"opus",
				...forkArgs(SESSION),
			],
			env: new Map<string, string>(),
		};
		const cli = guiAgentCli(profile, { env: {} });
		expect(cli.args.slice(0, 7)).toEqual([
			"--permission-mode",
			"auto",
			"--model",
			"opus",
			"--resume",
			SESSION,
			"--fork-session",
		]);
		expect(cli.args).toContain("stream-json");
		// Nothing reads the fork as a launch that resumed the orchestrator's session.
		expect(
			resumedSession({ kind: "claude", args: profile.args }),
		).toBeUndefined();
		// Its restart goes on with its own session, and forks nothing again.
		expect(
			withSession({ kind: "claude", args: profile.args }, ["--resume", "own"]),
		).toEqual([
			"--permission-mode",
			"auto",
			"--model",
			"opus",
			"--resume",
			"own",
		]);
	});
});

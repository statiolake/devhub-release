/**
 * A real ACP agent declared `kind = "acp"`, as far as it goes without an
 * account: Google's Gemini CLI (`gemini --acp`), captured
 * (`fixtures/gemini-cli-signed-out.capture.ndjson`; how, in the README
 * there). DevHub writes what the capture's client wrote, and reads the
 * agent's answers into the stop a person sees.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AcpAdapter } from "./adapter.js";

interface Crossed {
	readonly dir: "in" | "out";
	readonly line: string;
}

function capture(name: string): readonly Crossed[] {
	return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Crossed);
}

describe("Gemini CLI over ACP, signed out", () => {
	it("is greeted and asked for a session exactly as captured, and stops not signed in, naming its sign-in methods", () => {
		const target = new AcpAdapter({
			clientVersion: "0.1.0",
			cwd: "/home/user/project",
			resumeSessionId: undefined,
			kind: "acp",
		});
		const queued = [...target.opening()];
		for (const crossed of capture("gemini-cli-signed-out.capture.ndjson")) {
			if (crossed.dir === "in") {
				// What DevHub writes is, line for line, what reached the agent.
				const ours = queued.shift();
				expect(ours).toBe(crossed.line);
				target.sent(ours!);
				continue;
			}
			queued.push(...target.received(crossed.line).replies);
		}
		expect(queued).toEqual([]);
		const { state, session, entries } = target.transcript;
		expect(session.agentVersion).toBe("0.71.1");
		expect(entries).toEqual([]);
		expect(state).toMatchObject({
			phase: "broken",
			failure: { code: "not_signed_in" },
		});
		const detail = state.phase === "broken" ? state.failure.detail : "";
		expect(detail).toContain(
			"Gemini CLI 0.71.1 is not signed in: Gemini API key is missing or not configured.",
		);
		expect(detail).toContain(
			"`oauth-personal` (Log in with Google: Log in with your Google account)",
		);
		expect(detail).toContain(
			"Sign it in as its own documentation says, in a terminal on this Agent's machine, then restart the session.",
		);
	});
});

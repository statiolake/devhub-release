/**
 * The mode an ACP agent's sessions start in (`AcpAdapterOptions.startModes`),
 * on what Antigravity's `agy acp` really answered
 * (`fixtures/antigravity-no-auto.capture.ndjson`). That machine was offered no
 * `auto`; the tests of one that is add it to the capture's own list.
 */

import { sessionId } from "../../../../model/ids.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	acpStartModes,
	BUILT_IN_ANTIGRAVITY_START,
} from "../../../../model/cliDefaults.js";
import { AcpAdapter } from "./adapter.js";

interface Crossed {
	readonly dir: "in" | "out";
	readonly line: string;
}

const CAPTURE: readonly Crossed[] = readFileSync(
	new URL("./fixtures/antigravity-no-auto.capture.ndjson", import.meta.url),
	"utf8",
)
	.split("\n")
	.filter((line) => line.length > 0)
	.map((line) => JSON.parse(line) as Crossed);

/** The capture, its session offering `auto` as well. */
function offeringAuto(): readonly Crossed[] {
	return CAPTURE.map((crossed) => {
		const message = JSON.parse(crossed.line) as {
			result?: {
				modes?: { availableModes: unknown[] };
				configOptions?: { id: string; options: unknown[] }[];
			};
		};
		if (message.result?.modes === undefined) return crossed;
		message.result.modes.availableModes.push({ id: "auto", name: "Auto" });
		message.result.configOptions
			?.find((option) => option.id === "mode")
			?.options.push({ value: "auto", name: "Auto" });
		return { ...crossed, line: JSON.stringify(message) };
	});
}

/** Run the capture through an adapter, and what it still wants to write at its end. */
function open(crossings: readonly Crossed[], mode: string) {
	const target = new AcpAdapter({
		clientVersion: "0.1.0",
		cwd: "/home/user/project",
		resumeSessionId: undefined,
		kind: "acp",
		startModes: acpStartModes({ mode }),
	});
	const queued = [...target.opening()];
	for (const crossed of crossings) {
		if (crossed.dir === "in") {
			expect(queued.shift()).toBe(crossed.line);
			target.sent(crossed.line);
		} else queued.push(...target.received(crossed.line).replies);
	}
	return { target, queued };
}

function warnings(target: AcpAdapter): readonly string[] {
	return target.transcript.entries.flatMap((entry) =>
		entry.kind === "notice" && entry.level === "warning" ? [entry.text] : [],
	);
}

describe("the mode Antigravity's sessions start in", () => {
	it("is auto unless told otherwise, asked for as the session opens", () => {
		const { target, queued } = open(
			offeringAuto(),
			BUILT_IN_ANTIGRAVITY_START.mode,
		);
		expect(queued.map((line) => JSON.parse(line) as unknown)).toEqual([
			{
				jsonrpc: "2.0",
				id: 2,
				method: "session/set_mode",
				params: {
					sessionId: target.transcript.session.sessionId,
					modeId: "auto",
				},
			},
		]);
		target.sent(queued[0]!);
		target.received('{"jsonrpc":"2.0","id":2,"result":{}}');
		expect(target.transcript.session.mode.current).toBe("auto");
		expect(warnings(target)).toEqual([]);
	});

	it("is not asked for where the agent does not offer it, and that is said", () => {
		const { target, queued } = open(CAPTURE, "auto");
		expect(queued).toEqual([]);
		expect(target.transcript.session.mode.current).toBe("default");
		expect(warnings(target)).toEqual([
			"設定にある権限モード「自動」は、この環境かアカウントの Antigravity ACP Server では使えません。「Default」のまま始めます。",
		]);
	});

	it("is asked for again in a session gone on with", () => {
		const resumed = sessionId("92a44c75-a1f3-4257-9394-b64442acdbd3");
		const target = new AcpAdapter({
			clientVersion: "0.1.0",
			cwd: "/home/user/project",
			resumeSessionId: resumed,
			kind: "acp",
			startModes: acpStartModes({ mode: "auto" }),
		});
		const replies: string[] = [];
		for (const line of target.opening()) target.sent(line);
		for (const crossed of offeringAuto()) {
			if (crossed.dir === "in") continue;
			for (const line of target.received(crossed.line).replies) {
				replies.push(line);
				target.sent(line);
			}
		}
		expect(
			replies.map((line) => (JSON.parse(line) as { method: string }).method),
		).toEqual([
			expect.stringMatching(/^session\/(resume|load)$/u),
			"session/set_mode",
		]);
	});

	it("does not disturb a journal written before DevHub asked for one", () => {
		const { target } = open(offeringAuto(), "auto");
		// The request proposed above was never written: id 2 was a message's.
		target.sent(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 2,
				method: "session/prompt",
				params: {
					sessionId: target.transcript.session.sessionId,
					prompt: [{ type: "text", text: "Hello" }],
				},
			}),
		);
		expect(target.transcript.state).toMatchObject({ turn: "running" });
		target.received(
			'{"jsonrpc":"2.0","id":2,"result":{"stopReason":"end_turn"}}',
		);
		expect(target.transcript.state).toMatchObject({ turn: "none" });
		expect(target.transcript.session.mode.current).toBe("default");
	});

	it("is Antigravity's alone: another agent keeps the mode it opens in", () => {
		const other = offeringAuto().map((crossed) => ({
			...crossed,
			line: crossed.line.replaceAll("Antigravity ACP Server", "Another Agent"),
		}));
		const { target, queued } = open(other, "auto");
		expect(queued).toEqual([]);
		expect(warnings(target)).toEqual([]);
	});

	it("is left alone when the session opens in it", () => {
		const { target, queued } = open(CAPTURE, "default");
		expect(queued).toEqual([]);
		expect(warnings(target)).toEqual([]);
	});
});

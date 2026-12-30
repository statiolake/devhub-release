import { describe, expect, it } from "vitest";
import { RecordingRuntime } from "../runtime/recordingRuntime.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { runtimeTranscriptMachine } from "./transcriptMachine.js";

describe("a machine's transcripts", () => {
	it("fails on a listing too long to read whole, where a read's end may be cut", async () => {
		const runtime = new RecordingRuntime();
		const machine = runtimeTranscriptMachine(runtime);
		await machine.list(
			{ machine: THIS_MACHINE, cli: "claude", root: "/home/user/.claude" },
			30,
		);
		await machine.read([{ path: "/a.jsonl", offset: 0, length: 10 }]);
		expect(runtime.execs.map((one) => one.limits?.overflow?.kind)).toEqual([
			"fail",
			"truncate",
		]);
	});
});

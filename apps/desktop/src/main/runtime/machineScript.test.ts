import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { EVERY_PROCESS_FUNCTION } from "./machineScript.js";
import { shellProgram } from "../../model/scratch.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

describe("every process of a machine", () => {
	let bin: string;

	beforeEach(() => {
		bin = makeTempDir("devhub-ps-");
	});
	/** What the function runs where `ps --help` says `help`. */
	function asked(help: string): string {
		shellProgram(
			join(bin, "ps"),
			`[ "$1" = --help ] && { echo "${help}" >&2; exit 1; }\necho "$*"`,
		);
		return execFileSync(
			"/bin/sh",
			["-c", `${EVERY_PROCESS_FUNCTION}\nevery_process -o pid=`],
			{ env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" },
		).trim();
	}

	it("is asked for by -A", () => {
		expect(asked("Usage: ps [options]")).toBe("-A -o pid=");
	});

	it("is what BusyBox lists without it, which it refuses", () => {
		expect(asked("BusyBox v1.36.1 multi-call binary.")).toBe("-o pid=");
	});
});

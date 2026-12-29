import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVERY_PROCESS_FUNCTION } from "./machineScript.js";

describe("every process of a machine", () => {
	let bin: string;

	beforeEach(() => {
		bin = mkdtempSync(join(tmpdir(), "devhub-ps-"));
	});
	afterEach(() => {
		rmSync(bin, { recursive: true, force: true });
	});

	/** What the function runs where `ps --help` says `help`. */
	function asked(help: string): string {
		const ps = join(bin, "ps");
		writeFileSync(
			ps,
			`#!/bin/sh\n[ "$1" = --help ] && { echo "${help}" >&2; exit 1; }\necho "$*"\n`,
		);
		chmodSync(ps, 0o755);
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

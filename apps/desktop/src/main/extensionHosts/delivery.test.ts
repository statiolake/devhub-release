/** The extension host's program put on a place (`delivery.ts`), a real `sh` writing it. */

import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../../model/sha256.js";
import type { ExecRequest, ToolchainRuntime } from "../runtime/runtime.js";
import {
	deliverHostScript,
	hostScriptDigest,
	type HostScript,
} from "./delivery.js";
import { fakeOf } from "../../model/fake.testKit.js";

const bytes = new TextEncoder().encode("run();\n".repeat(100));
const sha256 = sha256Hex(bytes);
const SCRIPT: HostScript = {
	path: "/app/host.js",
	bytes,
	packageJson: '{"type":"commonjs"}\n',
	sha256,
	digest: hostScriptDigest(sha256),
};
const HOSTS = ".devhub-server/extension-host";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "devhub-host-script-"));
});
afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

/** A place that is a folder here; `carried` is what of a stdin its connection brings. */
function place(carried = (stdin: Uint8Array) => stdin) {
	const sent: number[] = [];
	return {
		sent,
		names: { host: "box" },
		home: () => Promise.resolve(home),
		exec: ({ argv, stdin }: ExecRequest) => {
			if (stdin !== undefined) sent.push(stdin.byteLength);
			const { status, stdout, stderr } = spawnSync(
				argv[0] ?? "",
				argv.slice(1),
				{ input: carried(stdin ?? new Uint8Array(0)) },
			);
			return Promise.resolve({ code: status, signal: null, stdout, stderr });
		},
	};
}

const deliver = (to: ReturnType<typeof place>) =>
	deliverHostScript(fakeOf<ToolchainRuntime>("Runtime", to), SCRIPT, HOSTS);

describe("deliverHostScript", () => {
	it("writes it once, with its package.json", async () => {
		const box = place();
		const program = await deliver(box);
		expect(program).toBe(`${home}/${HOSTS}/${SCRIPT.digest}/host.js`);
		expect(new Uint8Array(readFileSync(program))).toEqual(bytes);
		expect(await deliver(box)).toBe(program);
		expect(box.sent).toEqual([bytes.byteLength]);
	});

	it("does not take what came of it before the connection dropped for the whole", async () => {
		await expect(
			deliver(place((stdin) => stdin.subarray(0, 20))),
		).rejects.toThrow(/the connection ended before all of it had come/u);
		expect(readdirSync(join(home, HOSTS))).toEqual([]);
	});

	it("writes again one that is not whole", async () => {
		const program = await deliver(place());
		writeFileSync(program, "run(");
		await deliver(place());
		expect(new Uint8Array(readFileSync(program))).toEqual(bytes);
	});
});

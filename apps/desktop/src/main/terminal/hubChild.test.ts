import { lacksGo, needs } from "../../model/needs.testKit.js";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { identifyFromFile, signalProcess } from "../ownedProcess.testKit.js";

import { runChildHere, type ChildRequest } from "./childRun.js";
import {
	encodeHubFrame,
	FrameReader,
	HUB_LOST,
	HUB_UNAVAILABLE,
	type HubRoute,
} from "./hubChild.js";
import { runStreamHere } from "./streamRun.js";
import { testChannel } from "../../ipc/eventPort.testKit.js";

const CLI = fileURLToPath(new URL("../../../../../cli", import.meta.url));

describe("frames", () => {
	it("are read back whole, however the bytes are cut", () => {
		const bytes = Buffer.concat([
			encodeHubFrame(11, 3, Buffer.from("hello")),
			encodeHubFrame(13, 3, Buffer.from('{"code":0}')),
			encodeHubFrame(3, 4),
		]);
		const reader = new FrameReader();
		const frames = [];
		for (let at = 0; at < bytes.byteLength; at += 3)
			frames.push(...reader.push(bytes.subarray(at, at + 3)));
		expect(
			frames.map((frame) => [frame.type, frame.id, frame.payload.toString()]),
		).toEqual([
			[11, 3, "hello"],
			[13, 3, '{"code":0}'],
			[3, 4, ""],
		]);
	});
});

describe("children through a real hub", needs(lacksGo()), () => {
	let dir = "";
	let devhub = "";
	let routes = 0;

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-hub-"));
		devhub = join(dir, "devhub");
		execFileSync("go", ["build", "-o", devhub, "."], {
			cwd: CLI,
			env: { ...process.env, CGO_ENABLED: "0" },
			stdio: "ignore",
		});
	}, 120_000);
	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	/** A hub of its own per test: the hub is what is under test. */
	const route = (script: string, launch?: HubRoute["launch"]): HubRoute => ({
		key: `test ${String(++routes)}`,
		launch: launch ?? { file: devhub, args: ["__hub"], env: process.env },
		script,
	});

	const request = (hub: HubRoute, stdin?: string): ChildRequest => ({
		file: "unused",
		args: [],
		cwd: undefined,
		env: {},
		stdin: stdin === undefined ? undefined : Buffer.from(stdin),
		stdoutBytes: 1 << 20,
		stderrBytes: 1 << 20,
		overflow: "truncate",
		streamOutput: false,
		hub,
	});

	it("runs a command and answers with what it said and how it ended", async () => {
		const outcome = await runChildHere(
			request(route("printf out; printf err >&2; exit 3")),
		).outcome;
		expect(outcome.kind).toBe("closed");
		if (outcome.kind !== "closed") return;
		expect(Buffer.from(outcome.stdout).toString()).toBe("out");
		expect(Buffer.from(outcome.stderr).toString()).toBe("err");
		expect(outcome.code).toBe(3);
	});

	it("hands a command its stdin", async () => {
		const outcome = await runChildHere(request(route("cat"), "secret")).outcome;
		expect(
			outcome.kind === "closed" && Buffer.from(outcome.stdout).toString(),
		).toBe("secret");
	});

	it(
		"hands a command more than one frame may carry, and the hub stays up",
		{ timeout: 30_000 },
		async () => {
			const hub = route("");
			const beside = runChildHere(
				request({ ...hub, script: "sleep 0.2; echo fine" }),
			);
			const megabytes = 65;
			const taken = runChildHere(
				request({ ...hub, script: "wc -c" }, "x".repeat(megabytes << 20)),
			);
			const said = async (run: typeof taken) => {
				const outcome = await run.outcome;
				return outcome.kind === "closed"
					? Buffer.from(outcome.stdout).toString().trim()
					: outcome;
			};
			expect(await said(taken)).toBe(String(megabytes << 20));
			expect(await said(beside)).toBe("fine");
		},
	);

	it("carries many children on one hub at once", async () => {
		const shared = route("");
		const outcomes = await Promise.all(
			Array.from(
				{ length: 20 },
				(_, n) =>
					runChildHere(
						request({ ...shared, script: `sleep 0.2; echo ${String(n)}` }),
					).outcome,
			),
		);
		expect(
			outcomes.map((one) =>
				one.kind === "closed"
					? Buffer.from(one.stdout).toString().trim()
					: one.kind,
			),
		).toEqual(Array.from({ length: 20 }, (_, n) => String(n)));
	});

	it("streams until killed, and the kill ends it over there", async () => {
		const run = runStreamHere(
			{
				file: "unused",
				args: [],
				cwd: undefined,
				env: {},
				hub: route("while :; do echo tick; sleep 0.05; done"),
			},
			{},
		);
		const reader = run.stdout[Symbol.asyncIterator]();
		const first = await reader.next();
		expect(Buffer.from(first.value as Uint8Array).toString()).toContain("tick");
		run.kill();
		// Drain what was already on the way; the end follows.
		void (async () => {
			for (;;) if ((await reader.next()).done) return;
		})();
		const exit = await run.exit;
		expect(exit.kind).toBe("closed");
		if (exit.kind === "closed") expect(exit.signal ?? exit.code).not.toBe(0);
	});

	it("writes a stream's source to its stdin over there, and the source's close is EOF", async () => {
		const { near, far } = testChannel();
		const run = runStreamHere(
			{
				file: "unused",
				args: [],
				cwd: undefined,
				env: {},
				hub: route("cat; echo eof"),
			},
			{ source: far },
		);
		near.postMessage(new TextEncoder().encode("through the hub\n"));
		near.close();
		const chunks: Uint8Array[] = [];
		for await (const chunk of run.stdout) chunks.push(chunk);
		expect(Buffer.concat(chunks).toString()).toBe("through the hub\neof\n");
		const exit = await run.exit;
		expect(exit).toMatchObject({ kind: "closed", code: 0 });
	});

	it("sends the whole of a stdin longer than what goes ahead of its reader", async () => {
		const outcome = await runChildHere(
			request(route("sleep 0.2; wc -c"), "x".repeat(9 * 1024 * 1024)),
		).outcome;
		expect(outcome.kind).toBe("closed");
		if (outcome.kind === "closed")
			expect(Number(outcome.stdout.toString())).toBe(9 * 1024 * 1024);
	});

	it("goes on with the others while one does not read its stdin", async () => {
		const hub = route("exec sleep 30");
		const stuck = runChildHere(request(hub, "x".repeat(9 * 1024 * 1024)));
		const other = await runChildHere(
			request({ ...hub, script: "printf other" }),
		).outcome;
		expect(other.kind).toBe("closed");
		if (other.kind === "closed") expect(other.stdout.toString()).toBe("other");
		stuck.kill();
	});

	it("fails a child with HUB_UNAVAILABLE when the hub cannot be started", async () => {
		const outcome = await runChildHere(
			request(
				route("true", { file: "/bin/sh", args: ["-c", "exit 2"], env: {} }),
			),
		).outcome;
		expect(outcome.kind).toBe("spawn-error");
		if (outcome.kind === "spawn-error")
			expect(outcome.error.code).toBe(HUB_UNAVAILABLE);
	});

	it("fails the children it carried with HUB_LOST when the hub goes", async () => {
		const marker = join(dir, "hub-pid");
		// A hub that writes its pid, so the test can end it under its children.
		const hub = route("", {
			file: "/bin/sh",
			args: ["-c", `echo $$ > '${marker}'; exec '${devhub}' __hub`],
			env: process.env,
		});
		const child = join(dir, "child-pid");
		const running = runChildHere(
			request({ ...hub, script: `echo $$ > '${child}'; exec sleep 30` }),
		);
		await vi.waitFor(
			() => expect(readFileSync(child, "utf8")).toMatch(/^\d+\n$/u),
			{ timeout: 10_000 },
		);
		const orphan = identifyFromFile(child);
		expect(signalProcess(identifyFromFile(marker), "SIGKILL")).toBe(true);
		// The hub, killed, ends nothing it ran: the test does.
		signalProcess(orphan, "SIGKILL");
		const outcome = await running.outcome;
		expect(outcome.kind).toBe("spawn-error");
		if (outcome.kind === "spawn-error")
			expect(outcome.error.code).toBe(HUB_LOST);
	});
});

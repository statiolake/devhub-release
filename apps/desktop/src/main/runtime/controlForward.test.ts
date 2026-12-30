import { createServer, type Server } from "node:net";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { ControlSocketForward } from "./controlForward.js";
import type { ExecResult } from "./runtime.js";
import { shellProgram } from "../../model/scratch.testKit.js";

/** A host's socket, whose `devhub` answers while the file `answers` is there. */
let remote: string;
let answers: string;
let cli: string;
let bound: Server | undefined;
let forward: ControlSocketForward | undefined;

beforeEach(() => {
	const dir = makeTempDir("forward-");
	remote = join(dir, "control.sock");
	answers = join(dir, "answers");
	cli = shellProgram(join(dir, "devhub"), `[ -e '${answers}' ]`);
});

afterEach(() => {
	forward?.letGo();
	bound?.close();
	bound = undefined;
});

async function heldBy(owner: string, machine: string): Promise<void> {
	bound?.close();
	bound = createServer().listen(remote);
	await new Promise((resolve) => bound!.once("listening", resolve));
	writeFileSync(`${remote}.holder`, `${owner}\n${machine}\n`);
	writeFileSync(answers, "");
}

async function published(
	cancelled: () => void = () => undefined,
	masterPid = () => 1,
) {
	let prepared = 0;
	forward = new ControlSocketForward({
		host: "build-box",
		masterPid: async () => masterPid(),
		mux: async (operation) => {
			if (operation === "cancel") cancelled();
			else await heldBy("mine", "this-mac");
			return ended(0);
		},
		sh: async (script, { args }) => {
			const ran = spawnSync("/bin/sh", ["-c", script, "sh", ...args]);
			return ended(ran.status ?? 1, ran.stdout);
		},
		failed: () => undefined,
	});
	const { unreachable } = await forward.publish({
		remote,
		local: "/local.sock",
		cli,
		holder: { owner: "mine", machine: "this-mac" },
		prepare: async () => {
			prepared += 1;
		},
	});
	return { unreachable, prepared };
}

const ended = (code: number, stdout = Buffer.alloc(0)): ExecResult =>
	({ code, stdout, stderr: Buffer.alloc(0) }) as ExecResult;

describe("a host's socket another DevHub bound", () => {
	it("is left to one that answers, with all that goes with it, and its machine is named", async () => {
		await heldBy("theirs", "other-mac");
		const { unreachable, prepared } = await published();
		expect(unreachable?.shown).toContain("other-mac");
		expect(prepared).toBe(0);
		expect(existsSync(remote)).toBe(true);
	});

	it("is taken from one that answers no more", async () => {
		await heldBy("theirs", "other-mac");
		rmSync(answers);
		expect(await published()).toEqual({ unreachable: undefined, prepared: 1 });
	});

	it("is this DevHub's own where only a connection from before, under an older id of its own, brings it here", async () => {
		await heldBy("mine-before", "this-mac");
		const { unreachable } = await published(() => {
			rmSync(answers, { force: true });
		});
		expect(unreachable).toBeUndefined();
	});
});

it("a forward whose master was replaced while it was made is not taken for one", async () => {
	// Asked for the cancel, before the forward and after it.
	const pids = [1, 1, 2];
	const { unreachable } = await published(undefined, () => pids.shift()!);
	expect(unreachable?.message).toContain("ControlMaster changed");
});

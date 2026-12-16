import { describe, expect, it } from "vitest";
import { IDENTITY_PATH_MAP, pathMapFromMounts } from "../runtime/pathMap.js";
import type {
	ExecRequest,
	Runtime,
	ToolchainRuntime,
} from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	runShellRequests,
	shellArgv,
	ShellJobs,
	type ShellTargets,
} from "./shell.js";

function runtimeWith(exec: (r: ExecRequest) => Promise<unknown>): Runtime {
	return {
		exec,
		paths: IDENTITY_PATH_MAP,
		environment: () => Promise.resolve({ PATH: "/machine/bin" }),
	} as unknown as Runtime;
}

/** A machine that is its own toolchain. */
function machineOnly(machine: Runtime): ShellTargets {
	return { machine, toolchain: () => Promise.resolve(machine) };
}

const OK = {
	code: 0,
	signal: null,
	stdout: Buffer.from("out\n"),
	stderr: Buffer.from(""),
};

/** A fake container over `/home/me/api`, bound at `/workspaces/api`. */
function withContainer(): {
	targets: ShellTargets;
	onMachine: ExecRequest[];
	inContainer: ExecRequest[];
} {
	const onMachine: ExecRequest[] = [];
	const inContainer: ExecRequest[] = [];
	const machine = runtimeWith((r) => {
		onMachine.push(r);
		return Promise.resolve(OK);
	});
	const container = {
		exec: (r: ExecRequest) => {
			inContainer.push(r);
			return Promise.resolve(OK);
		},
		paths: pathMapFromMounts([
			{ type: "bind", source: "/home/me/api", destination: "/workspaces/api" },
		]),
		environment: () => Promise.resolve({ PATH: "/container/bin" }),
	} as unknown as ToolchainRuntime;
	return {
		targets: { machine, toolchain: () => Promise.resolve(container) },
		onMachine,
		inContainer,
	};
}

describe("the Editor's shell", () => {
	it("hands the command as one argv word, with cwd and stdin", async () => {
		const seen: ExecRequest[] = [];
		const runtime = runtimeWith((r) => {
			seen.push(r);
			return Promise.resolve({
				code: 0,
				signal: null,
				stdout: Buffer.from("out\n"),
				stderr: Buffer.from(""),
			});
		});
		const outcome = await runShellRequests(
			machineOnly(runtime),
			"/ws",
			[{ command: "sort; rm 'x y'", stdin: "b\na\n" }],
			new CancellationToken(),
		);
		expect(outcome).toEqual({
			results: [{ output: "out\n", code: 0, signal: null }],
		});
		expect(seen[0].argv).toEqual(shellArgv("sort; rm 'x y'"));
		expect(seen[0].argv.at(-1)).toBe("sort; rm 'x y'");
		expect(seen[0].cwd).toBe("/ws");
		// None named: the runtime runs it in the machine's own environment.
		expect(seen[0].env).toBeUndefined();
		expect(seen[0].stdin?.toString()).toBe("b\na\n");
	});

	it("a cancelled command answers Interrupted; a failure says why", async () => {
		const jobs = new ShellJobs();
		const token = new CancellationToken();
		const pending = runShellRequests(
			machineOnly(
				runtimeWith(() => {
					token.cancel();
					return Promise.reject(new Error("cancelled"));
				}),
			),
			"/ws",
			[{ command: "sleep 9" }],
			token,
		);
		expect(await pending).toEqual({ error: "Interrupted" });
		const failed = await runShellRequests(
			machineOnly(runtimeWith(() => Promise.reject(new Error("no ssh")))),
			"/ws",
			[{ command: "x" }],
			new CancellationToken(),
		);
		expect(failed).toEqual({ error: "E: no ssh" });
		jobs.cancel(1, 1);
	});

	it("runs in the container, in the mapped folder, with `%`'s absolute paths mapped", async () => {
		const { targets, onMachine, inContainer } = withContainer();
		const command = "cat /home/me/api/src/a.rs x";
		const outcome = await runShellRequests(
			targets,
			"/home/me/api",
			[{ command, paths: [{ start: 4, end: 26 }] }],
			new CancellationToken(),
		);
		expect(outcome).toEqual({
			results: [{ output: "out\n", code: 0, signal: null }],
		});
		expect(onMachine).toEqual([]);
		expect(inContainer[0].cwd).toBe("/workspaces/api");
		// None named: the container's own (its login environment).
		expect(inContainer[0].env).toBeUndefined();
		expect(inContainer[0].argv).toEqual(
			shellArgv("cat /workspaces/api/src/a.rs x"),
		);
	});

	it(":machine runs on the machine, in the machine's folder, and never asks for the toolchain", async () => {
		const { targets, onMachine, inContainer } = withContainer();
		let asked = false;
		const outcome = await runShellRequests(
			{
				machine: targets.machine,
				toolchain: () => {
					asked = true;
					return targets.toolchain();
				},
			},
			"/home/me/api",
			[{ command: "git log -1", machine: true }],
			new CancellationToken(),
		);
		expect("results" in outcome).toBe(true);
		expect(asked).toBe(false);
		expect(inContainer).toEqual([]);
		expect(onMachine[0].cwd).toBe("/home/me/api");
		expect(onMachine[0].argv).toEqual(shellArgv("git log -1"));
	});

	it("a path the container does not see, and a container that is down, are errors", async () => {
		const { targets, inContainer } = withContainer();
		const outside = await runShellRequests(
			targets,
			"/home/me/api",
			[{ command: "cat /etc/hosts", paths: [{ start: 4, end: 14 }] }],
			new CancellationToken(),
		);
		expect(outside).toEqual({ error: "E: /etc/hosts is not in the container" });
		const unmounted = await runShellRequests(
			targets,
			"/elsewhere",
			[{ command: "ls" }],
			new CancellationToken(),
		);
		expect(unmounted).toEqual({
			error: "E: the folder /elsewhere is not in the container",
		});
		expect(inContainer).toEqual([]);
		const down = await runShellRequests(
			{
				machine: targets.machine,
				toolchain: () => Promise.reject(new Error("docker is not running")),
			},
			"/home/me/api",
			[{ command: "ls" }],
			new CancellationToken(),
		);
		expect(down).toEqual({ error: "E: docker is not running" });
	});
});

import type { EventPort, PortPair } from "../../ipc/eventPort.js";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { LocalRuntime } from "../runtime/local.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import type { ToolchainConnection } from "./controlServer.js";
import {
	exitStatus,
	runToolchain,
	toolchainTargetFor,
} from "./toolchainRun.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** Entangled in-memory ports, as `MessageChannelMain` makes them. */
class MemoryPort extends EventEmitter implements EventPort {
	peer: MemoryPort | undefined;
	postMessage(message: unknown): void {
		const peer = this.peer;
		queueMicrotask(() => peer?.emit("message", { data: message }));
	}
	start(): void {}
	close(): void {
		const peer = this.peer;
		queueMicrotask(() => peer?.emit("close"));
	}
}

function channel(): PortPair {
	const port1 = new MemoryPort();
	const port2 = new MemoryPort();
	port1.peer = port2;
	port2.peer = port1;
	return { port1, port2 };
}

function connection() {
	const frames: Record<string, string>[] = [];
	let input: ((bytes: Uint8Array | null) => void) | undefined;
	let closed: (() => void) | undefined;
	const fake: ToolchainConnection = {
		send: (frame) => {
			frames.push(frame as Record<string, string>);
			return true;
		},
		drained: () => Promise.resolve(),
		onInput: (listener) => {
			input = listener;
		},
		onClose: (listener) => {
			closed = listener;
		},
	};
	const text = (key: "stdout" | "stderr") =>
		frames
			.filter((frame) => key in frame)
			.map((frame) => Buffer.from(frame[key] ?? "", "base64").toString())
			.join("");
	return {
		fake,
		text,
		send: (bytes: Uint8Array | null) => input?.(bytes),
		close: () => closed?.(),
	};
}

const request = (argv: string[]) => ({
	kind: "toolchain" as const,
	argv,
	cwd: "/tmp",
});

describe("devhub toolchain, app side", () => {
	it("keeps stdout and stderr apart and answers the exit status", async () => {
		const machine = new LocalRuntime();
		const wire = connection();
		const code = await runToolchain(
			request(["/bin/sh", "-c", "echo out; echo err >&2; exit 3"]),
			{ toolchain: machine, cwd: "/tmp" },
			wire.fake,
			channel,
		);
		expect(code).toBe(3);
		expect(wire.text("stdout")).toBe("out\n");
		expect(wire.text("stderr")).toBe("err\n");
	});

	it("passes stdin through to its end, and one word stays one word", async () => {
		const wire = connection();
		const running = runToolchain(
			request(["/bin/sh", "-c", 'cat; printf "%s" "$0"', "a b;$(c)"]),
			{ toolchain: new LocalRuntime(), cwd: "/tmp" },
			wire.fake,
			channel,
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		wire.send(Buffer.from("fed "));
		wire.send(Buffer.from("twice\n"));
		wire.send(null);
		expect(await running).toBe(0);
		expect(wire.text("stdout")).toBe("fed twice\na b;$(c)");
	});

	it("runs in the directory it was given, with the toolchain's environment", async () => {
		const wire = connection();
		await runToolchain(
			request(["pwd"]),
			{ toolchain: new LocalRuntime(), cwd: "/usr" },
			wire.fake,
			channel,
		);
		expect(wire.text("stdout")).toBe("/usr\n");
	});

	it("ends the program when the command goes away", async () => {
		const wire = connection();
		const running = runToolchain(
			request(["sleep", "30"]),
			{ toolchain: new LocalRuntime(), cwd: "/tmp" },
			wire.fake,
			channel,
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		wire.close();
		expect(await running).toBe(128 + 15);
	});

	it("says a program that is not there", async () => {
		await expect(
			runToolchain(
				request(["/no/such/program"]),
				{ toolchain: new LocalRuntime(), cwd: "/tmp" },
				connection().fake,
				channel,
			),
		).rejects.toThrow(/could not be started|unavailable|ENOENT/u);
	});

	it("reads a signal as 128 plus its number", () => {
		expect(exitStatus(null, "SIGKILL")).toBe(137);
		expect(exitStatus(0, null)).toBe(0);
		expect(() => exitStatus(null, null)).toThrow(
			/終了ステータスが分かりません/u,
		);
	});
});

describe("which toolchain, and where", () => {
	const machine = new LocalRuntime();
	const container = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
		paths: pathMapFromMounts([
			{ type: "bind", source: "/home/u/app", destination: "/workspace" },
		]),
	});

	it("is the machine's own directory without a container", async () => {
		const target = await toolchainTargetFor(
			"/home/u/app/src",
			["/home/u/app"],
			() => Promise.resolve(machine),
		);
		expect(target.cwd).toBe("/home/u/app/src");
		expect(target.toolchain).toBe(machine);
	});

	it("names the directory as the container does", async () => {
		const target = await toolchainTargetFor(
			"/home/u/app/src",
			["/home/u/app"],
			() => Promise.resolve(container),
		);
		expect(target.cwd).toBe("/workspace/src");
	});

	it("refuses a directory outside every Workspace", async () => {
		await expect(
			toolchainTargetFor("/home/u/other", ["/home/u/app"], () =>
				Promise.resolve(machine),
			),
		).rejects.toThrow(/開いているどのワークスペースにも入っていない/u);
	});

	it("refuses a directory the container cannot see", async () => {
		const hidden = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			paths: pathMapFromMounts([
				{ type: "bind", source: "/home/u/app/src", destination: "/src" },
			]),
		});
		await expect(
			toolchainTargetFor("/home/u/app/docs", ["/home/u/app"], () =>
				Promise.resolve(hidden),
			),
		).rejects.toThrow(/コンテナの中にありません/u);
	});
});

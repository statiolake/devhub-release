/**
 * The process host's client, against a host that is this process: the same
 * `entry.ts` loop, with its messages passed by hand instead of by Electron.
 * Its commands (`runBounded`) and its streams (`openByteStream`).
 */

import type { EventPort } from "../../ipc/eventPort.js";
import { afterEach, describe, expect, it } from "vitest";
import { Buffer } from "node:buffer";
import { openByteStream, setStreamRunner } from "../runtime/byteStream.js";
import { runChildHere, type ChildRun } from "../terminal/childRun.js";
import {
	runStreamHere,
	type StreamEnds,
	type StreamRun,
} from "../terminal/streamRun.js";
import {
	OperationDeadline,
	runBounded,
	setChildRunner,
} from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { failureText } from "../../model/failure.js";
import { OWN_SSH } from "../terminal/ownSsh.js";
import type { ExecLimits } from "../runtime/runtime.js";
import { testChannel } from "../../ipc/eventPort.testKit.js";
import {
	processHostRunner,
	type HostProcess,
	type ProcessHostRunner,
} from "./client.js";
import { streamEndsOf, type FromHost, type ToHost } from "./protocol.js";

/** A host in this process, which can be made to exit. */
function inProcessHost(): HostProcess & {
	readonly asked: ToHost[];
	exit(code: number): void;
	/** What the host says unasked. */
	says(message: FromHost): void;
} {
	let onMessage: (message: FromHost) => void = () => undefined;
	let onExit: (code: number) => void = () => undefined;
	const runs = new Map<number, ChildRun>();
	const streams = new Map<number, StreamRun>();
	const asked: ToHost[] = [];
	return {
		asked,
		postMessage(message, transfer) {
			asked.push(message);
			if (message.type === "kill") {
				runs.get(message.id)?.kill();
				onMessage({ type: "killed", id: message.id });
				return;
			}
			if (message.type === "stream-kill") {
				streams.get(message.id)?.kill();
				onMessage({ type: "killed", id: message.id });
				return;
			}
			if (message.type === "stream") {
				const { id } = message;
				const ends = streamEndsOf(
					message.ports,
					(transfer ?? []) as readonly EventPort[],
				);
				const stream = runStreamHere(message.spawn, ends);
				streams.set(id, stream);
				if (ends.sink === undefined && ends.link === undefined) {
					void (async () => {
						for await (const chunk of stream.stdout)
							onMessage({ type: "stream-data", id, chunk });
					})();
				}
				void stream.exit.then((exit) =>
					onMessage({ type: "stream-ended", id, exit }),
				);
				return;
			}
			const { id, request } = message;
			const run = runChildHere(
				request,
				request.streamOutput
					? (chunk, stream) => onMessage({ type: "output", id, chunk, stream })
					: undefined,
			);
			runs.set(id, run);
			void run.outcome.then((outcome) =>
				onMessage({ type: "ended", id, outcome }),
			);
		},
		onMessage: (listener) => {
			onMessage = listener;
		},
		onExit: (listener) => {
			onExit = listener;
		},
		kill: () => undefined,
		exit: (code) => onExit(code),
		says: (message) => onMessage(message),
	};
}

const LIMITS: ExecLimits = {
	stdoutBytes: 1024,
	stderrBytes: 1024,
	overflow: { kind: "truncate" },
};

function sh(script: string, limits: ExecLimits = LIMITS, stdin?: Uint8Array) {
	return runBounded(
		{ file: "/bin/sh", args: ["-c", script], cwd: undefined, env: process.env },
		OperationDeadline.in(5_000),
		new CancellationToken(),
		limits,
		stdin,
	);
}

let runner: ProcessHostRunner | undefined;
afterEach(() => {
	setChildRunner(undefined);
	setStreamRunner(undefined);
	runner?.dispose();
	runner = undefined;
});

describe("commands started by the process host", () => {
	it("answer as the ones started here do: output, exit code, input", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setChildRunner(runner);
		const output = await sh(
			"cat; echo err >&2; exit 3",
			LIMITS,
			new TextEncoder().encode("hello"),
		);
		expect(output.stdout.toString()).toBe("hello");
		expect(output.stderr.toString()).toBe("err\n");
		expect(output.code).toBe(3);
		expect(host.asked.map((each) => each.type)).toEqual(["run"]);
	});

	it("are handed to the host with a plain copy of their environment", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setChildRunner(runner);
		await sh("true");
		const [asked] = host.asked;
		if (asked?.type !== "run") throw new Error("no run was asked for");
		// Main's `process.env` is a host object Electron cannot clone.
		expect(asked.request.env).not.toBe(process.env);
		expect(Object.getPrototypeOf(asked.request.env)).toBe(Object.prototype);
		expect(asked.request.env["PATH"]).toBe(process.env["PATH"]);
	});

	it("are DevHub's own ssh when they say so, for as long as they run", async () => {
		runner = processHostRunner(() => inProcessHost());
		setChildRunner(runner);
		const said: string[] = [];
		const ran = runBounded(
			{
				file: "/bin/sh",
				args: ["-c", "echo $$; read end"],
				cwd: undefined,
				env: process.env,
				ownSsh: "build",
			},
			OperationDeadline.in(5_000),
			new CancellationToken(),
			LIMITS,
			undefined,
			(chunk) => said.push(chunk.toString()),
		);
		// With no input `read` ends at once, so the pid may be gone from the
		// list by the time it is read: the list is looked at as it started.
		const [own] = OWN_SSH.now();
		expect(own?.host).toBe("build");
		await ran;
		expect(said.join("").trim()).toBe(String(own!.pid));
		expect(OWN_SSH.now()).toEqual([]);
		// A program that is no ssh of DevHub's is none.
		const other = sh("true");
		expect(OWN_SSH.now()).toEqual([]);
		await other;
	});

	it("are DevHub's own ssh as the host says, until they end or it does", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setChildRunner(runner);
		await sh("true");
		const ssh = { type: "own-ssh", pid: 4242, host: "build" } as const;
		host.says({ ...ssh, running: true });
		expect(OWN_SSH.now()).toEqual([{ pid: 4242, host: "build" }]);
		host.says({ ...ssh, running: false });
		expect(OWN_SSH.now()).toEqual([]);
		host.says({ ...ssh, running: true });
		host.exit(1);
		expect(OWN_SSH.now()).toEqual([]);
	});

	it("keep the caps, and an overflow that fails is the caller's failure", async () => {
		runner = processHostRunner(() => inProcessHost());
		setChildRunner(runner);
		const truncated = await sh("printf 0123456789", {
			...LIMITS,
			stdoutBytes: 4,
		});
		expect(truncated.stdout.toString()).toBe("0123");
		const refused = new Error("too much");
		await expect(
			sh("printf 0123456789", {
				...LIMITS,
				stdoutBytes: 4,
				overflow: { kind: "fail", failure: () => refused },
			}),
		).rejects.toBe(refused);
	});

	it("are ended by their deadline in main, which tells the host to kill them", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setChildRunner(runner);
		await expect(
			runBounded(
				{ file: "/bin/sh", args: ["-c", "sleep 5"], cwd: undefined, env: {} },
				OperationDeadline.in(100),
				new CancellationToken(),
				LIMITS,
			),
		).rejects.toMatchObject({ code: "timed_out" });
		expect(host.asked.map((each) => each.type)).toEqual(["run", "kill"]);
	});

	it("that cannot be started are unavailable, as here", async () => {
		runner = processHostRunner(() => inProcessHost());
		setChildRunner(runner);
		await expect(
			runBounded(
				{ file: "/nonexistent/program", args: [], cwd: undefined, env: {} },
				OperationDeadline.in(5_000),
				new CancellationToken(),
				LIMITS,
			),
		).rejects.toMatchObject({ code: "unavailable" });
	});
});

function stream(
	script: string,
	cancel = new CancellationToken(),
	ends: StreamEnds = {},
) {
	return openByteStream(
		() =>
			Promise.resolve({
				file: "/bin/sh",
				args: ["-c", script],
				cwd: undefined,
				env: process.env,
			}),
		cancel,
		ends,
	);
}

async function readAll(stdout: AsyncIterable<Buffer>): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of stdout) chunks.push(chunk);
	return Buffer.concat(chunks).toString();
}

/** A port's sending end, keeping what was posted on it. */
function sinkKept() {
	const posted: (string | null)[] = [];
	let closed = false;
	return {
		posted,
		closed: () => closed,
		postMessage: (message: Uint8Array | null) => {
			posted.push(message === null ? null : Buffer.from(message).toString());
		},
		close: () => {
			closed = true;
		},
	};
}

describe("streams started by the process host", () => {
	it("send their bytes back to main and end as the ones started here do", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setStreamRunner(runner);
		const running = stream("printf abc; printf def; printf why >&2; exit 4");
		expect(await readAll(running.stdout)).toBe("abcdef");
		const end = await running.ended;
		expect(end).toMatchObject({ code: 4, signal: null });
		expect(end.stderr.toString()).toBe("why");
		expect(host.asked.map((each) => each.type)).toEqual(["stream"]);
	});

	it("given a sink, send it the bytes and main none of them", async () => {
		runner = processHostRunner(() => inProcessHost());
		setStreamRunner(runner);
		const sink = sinkKept();
		const running = stream("printf abc", new CancellationToken(), { sink });
		expect(await readAll(running.stdout)).toBe("");
		expect(await running.ended).toMatchObject({ code: 0 });
		expect(sink.posted.join("")).toBe("abc");
		expect(sink.posted.at(-1)).toBeNull();
		expect(sink.closed()).toBe(true);
	});

	it("given a source, transfer it to the host, which writes it to stdin", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setStreamRunner(runner);
		const { near, far } = testChannel();
		const running = stream("cat; echo eof", new CancellationToken(), {
			source: far,
		});
		near.postMessage(new TextEncoder().encode("in"));
		near.close();
		expect(await readAll(running.stdout)).toBe("ineof\n");
		expect(await running.ended).toMatchObject({ code: 0 });
		expect(host.asked[0]).toMatchObject({
			type: "stream",
			ports: { source: 0 },
		});
	});

	it("given a sink and a source, number each among the ports transferred", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setStreamRunner(runner);
		const sink = sinkKept();
		const { near, far } = testChannel();
		const running = stream("cat", new CancellationToken(), {
			sink,
			source: far,
		});
		near.postMessage(new TextEncoder().encode("both ways"));
		near.close();
		expect(await running.ended).toMatchObject({ code: 0 });
		expect(sink.posted.join("")).toBe("both ways");
		expect(host.asked[0]).toMatchObject({ ports: { sink: 0, source: 1 } });
	});

	it("given a link, transfer its ports with the numbers the program knows them by", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setStreamRunner(runner);
		const three = testChannel();
		const five = testChannel();
		// The program answers port 5 with an end-of-port frame, whatever it hears.
		const running = stream(
			String.raw`head -c 4 >/dev/null; printf '\000\000\000\025{"port":5,"end":true}'; cat >/dev/null`,
			new CancellationToken(),
			{
				link: new Map([
					[3, three.far],
					[5, five.far],
				]),
			},
		);
		const fiveClosed = new Promise((resolve) =>
			five.near.once("close", resolve),
		);
		five.near.postMessage("hello");
		await fiveClosed;
		three.near.close();
		expect(await readAll(running.stdout)).toBe("");
		expect(await running.ended).toMatchObject({ code: 0 });
		expect(host.asked[0]).toMatchObject({ ports: { link: [3, 5] } });
	});

	it("are ended through the host when cancelled", async () => {
		const host = inProcessHost();
		runner = processHostRunner(() => host);
		setStreamRunner(runner);
		const cancel = new CancellationToken();
		const running = stream("exec sleep 5", cancel);
		await new Promise((resolve) => setTimeout(resolve, 100));
		cancel.cancel();
		expect(await running.ended).toMatchObject({ signal: "SIGTERM" });
		expect(host.asked.map((each) => each.type)).toEqual([
			"stream",
			"stream-kill",
		]);
	});

	it("that cannot be started are unavailable, as here", async () => {
		runner = processHostRunner(() => inProcessHost());
		setStreamRunner(runner);
		const running = openByteStream(
			() =>
				Promise.resolve({
					file: "/nonexistent/program",
					args: [],
					cwd: undefined,
					env: {},
				}),
			new CancellationToken(),
			{},
		);
		expect(await readAll(running.stdout)).toBe("");
		await expect(running.ended).rejects.toMatchObject({ code: "unavailable" });
	});
});

describe("a link's stream that ends inside a frame", () => {
	/** A program that writes half a frame, then does `then`. */
	function cutOff(
		then: string,
		cancel: CancellationToken,
		refusal?: (end: { code: number | null }) => Error | undefined,
	) {
		const { far } = testChannel();
		return openByteStream(
			() =>
				Promise.resolve({
					file: "/bin/sh",
					args: ["-c", `printf '\\000\\000\\000\\077{"po'; ${then}`],
					cwd: undefined,
					env: process.env,
					...(refusal === undefined ? {} : { refusal }),
				}),
			cancel,
			{ link: new Map([[1, far]]) },
		);
	}

	it("fails for it when the program ended on its own", async () => {
		const running = cutOff("exit 0", new CancellationToken());
		await expect(running.ended).rejects.toThrow(/inside a link frame/u);
	});

	it("is the transport's refusal when the transport refused", async () => {
		const running = cutOff("exit 255", new CancellationToken(), (end) =>
			end.code === 255
				? new Error("the host dropped the connection")
				: undefined,
		);
		await expect(running.ended).rejects.toThrow(
			"the host dropped the connection",
		);
	});

	it("is the signal when the caller stopped it", async () => {
		const cancel = new CancellationToken();
		const running = cutOff("exec sleep 5", cancel);
		await new Promise((resolve) => setTimeout(resolve, 100));
		cancel.cancel();
		expect(await running.ended).toMatchObject({ signal: "SIGTERM" });
	});
});

describe("what the process host was told to kill", () => {
	/** A host that has not read a kill yet, until `read`. */
	function slowHost() {
		const host = inProcessHost();
		const unread: ToHost[] = [];
		const slow: HostProcess = {
			...host,
			postMessage: (message, transfer) => {
				if (message.type === "kill" || message.type === "stream-kill")
					unread.push(message);
				else host.postMessage(message, transfer);
			},
		};
		return {
			host: slow,
			exit: host.exit,
			read: () => {
				for (const message of unread.splice(0)) host.postMessage(message);
			},
		};
	}

	/** A command and a stream, both under way and then cancelled. */
	async function cancelled(): Promise<void> {
		const cancel = new CancellationToken();
		const command = runBounded(
			{ file: "/bin/sh", args: ["-c", "sleep 5"], cwd: undefined, env: {} },
			OperationDeadline.in(5_000),
			cancel,
			LIMITS,
		);
		void stream("exec sleep 5", cancel).ended.catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 50));
		cancel.cancel();
		await expect(command).rejects.toMatchObject({ code: "cancelled" });
	}

	it("is waited for until the host has done it", async () => {
		const slow = slowHost();
		runner = processHostRunner(() => slow.host);
		setChildRunner(runner);
		setStreamRunner(runner);
		// Nothing to wait for before anything was.
		await runner.killed();
		await cancelled();
		let done = false;
		const killed = runner.killed().then(() => {
			done = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(done).toBe(false);
		slow.read();
		await killed;
	});

	it("is not waited for once the host is gone", async () => {
		const slow = slowHost();
		runner = processHostRunner(
			() => slow.host,
			() => undefined,
		);
		setChildRunner(runner);
		setStreamRunner(runner);
		await cancelled();
		const killed = runner.killed();
		slow.exit(9);
		await killed;
		slow.read();
	});
});

describe("a process host that ends", () => {
	it("fails the streams it held, which their readers open again on a new one", async () => {
		const hosts: ReturnType<typeof inProcessHost>[] = [];
		runner = processHostRunner(
			() => {
				const host = inProcessHost();
				hosts.push(host);
				return host;
			},
			() => undefined,
		);
		setStreamRunner(runner);
		const cancel = new CancellationToken();
		const held = stream("exec sleep 5", cancel);
		await new Promise((resolve) => setTimeout(resolve, 50));
		hosts[0]!.exit(9);
		await expect(held.ended).rejects.toMatchObject({ code: "failed" });
		const again = stream("printf again");
		expect(await readAll(again.stdout)).toBe("again");
		expect(hosts).toHaveLength(2);
		// The child of the host that "ended" here is still this process's.
		cancel.cancel();
	});

	it("fails what it held, and the next command starts a new one", async () => {
		const hosts: ReturnType<typeof inProcessHost>[] = [];
		const lines: string[] = [];
		runner = processHostRunner(
			() => {
				const host = inProcessHost();
				hosts.push(host);
				return host;
			},
			(line) => lines.push(line),
		);
		setChildRunner(runner);
		const held = sh("sleep 5");
		hosts[0]!.exit(9);
		const failure: unknown = await held.catch((error: unknown) => error);
		expect(failure).toMatchObject({ code: "failed" });
		// Said in its own words: the toast that showed it read only
		// "terminal runtime failed".
		expect(failureText(failure)).toContain(
			"/bin/sh could not be started: the process host ended (exit code 9)",
		);
		expect((await sh("echo again")).stdout.toString()).toBe("again\n");
		expect(hosts).toHaveLength(2);
		expect(lines).toEqual([
			"[devhub] process host ended with exit code 9; the next command starts it again",
		]);
	});

	it("and is given up on has commands and streams start in main, until it is started again", async () => {
		const hosts: ReturnType<typeof inProcessHost>[] = [];
		runner = processHostRunner(
			() => {
				const host = inProcessHost();
				hosts.push(host);
				return host;
			},
			() => undefined,
		);
		let told = 0;
		runner.onGaveUp(() => {
			told += 1;
		});
		setChildRunner(runner);
		setStreamRunner(runner);
		for (let round = 0; round < 3; round += 1) {
			expect(told).toBe(0);
			await sh("true");
			hosts.at(-1)!.exit(1);
		}
		expect(told).toBe(1);
		// Started here, and still running when the host is started again.
		const here = stream("sleep 0.2; printf here");
		expect((await sh("echo here")).stdout.toString()).toBe("here\n");
		expect(hosts).toHaveLength(3);
		expect(hosts.at(-1)!.asked.map((each) => each.type)).toEqual(["run"]);
		runner.restart();
		expect((await sh("echo there")).stdout.toString()).toBe("there\n");
		expect(hosts).toHaveLength(4);
		expect(hosts.at(-1)!.asked.map((each) => each.type)).toEqual(["run"]);
		expect(await readAll(here.stdout)).toBe("here");
	});
});

describe("the process host's entry", () => {
	it("is its loader beside main's, in the app's output", async () => {
		const { PROCESS_HOST_ENTRY } = await import("./client.js");
		const { APP_ROOT } = await import("../shell/appRoot.js");
		expect(PROCESS_HOST_ENTRY).toBe(`${APP_ROOT}/out/bundle/processHost.js`);
	});
});

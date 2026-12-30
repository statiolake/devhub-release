/**
 * Over a real unix socket, because the framing, the permissions, a stale socket
 * file and a handler that throws are properties of the real one.
 */

import { hushed } from "../../model/console.testKit.js";
import {
	type MachineId,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";
import { withTroubleLine } from "../../model/injectedTexts.js";
import { parseMarkedTaskNumber } from "../../model/orchestrationNumbers.js";
import { connect, Socket } from "node:net";
import { lstatSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	errorWireAt,
	NamedFailure,
	withDetail,
	withSummary,
} from "../../model/failure.js";
import { portFailure } from "../terminal/ports.js";
import {
	answerControlRequest,
	startControlServer,
	type ControlHandlers,
	type ControlServer,
} from "./controlServer.js";
import { DevhubStart } from "./devhubStart.js";
import { startedWith } from "./devhubStart.testKit.js";
import { MAX_CLIPBOARD_BYTES, type ControlResponse } from "./protocol.js";
import { TasksOff } from "../orchestrator/taskStore.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import { APP_ERROR_SUMMARY } from "../../model/failureCatalogue.js";
import { makeSocketDir } from "../../model/temp.testKit.js";

function everythingSaysOk(): ControlHandlers {
	return {
		activate: () => Promise.resolve({ message: "ok" }),
		open: () => Promise.resolve({ message: "ok" }),
		waitEnded: () => Promise.resolve("ok"),
		addAgent: () => Promise.resolve("ok"),
		metrics: () => Promise.resolve("ok"),
		tell: () => Promise.resolve({ message: "ok", data: {} }),
		taskOf: () => Promise.resolve(undefined),
		version: () => Promise.resolve("ok"),
		toolchain: () => Promise.resolve(0),
		clipboardWrite: () => Promise.resolve(),
		clipboardRead: () => Promise.resolve("from the Mac"),
	};
}

function serverOf(
	socketPath: string,
	handlers: ControlHandlers,
	machine: MachineId = THIS_MACHINE,
): Promise<ControlServer> {
	return startControlServer(socketPath, startedWith(handlers), machine);
}

/**
 * Says `first` once it is connected: the lines that come back, each heard as it
 * comes, until the server closes.
 */
function client(
	socketPath: string,
	first: string,
	heard: (line: object) => void = () => undefined,
) {
	const socket = connect(socketPath);
	const lines: object[] = [];
	// The line being heard, in the pieces it came in, joined once it is whole:
	// joined at each piece, one of 16 MB takes seconds where a socket hands out
	// 8 KB at a time (macOS).
	let pieces: string[] = [];
	socket.setEncoding("utf8");
	socket.on("connect", () => socket.write(first));
	socket.on("data", (chunk: string) => {
		const [end = "", ...begun] = chunk.split("\n");
		pieces.push(end);
		for (const next of begun) {
			const line = JSON.parse(pieces.join("")) as object;
			pieces = [next];
			lines.push(line);
			heard(line);
		}
	});
	const closed = new Promise<object[]>((resolve, reject) => {
		socket.on("error", reject);
		socket.on("close", () => {
			resolve(lines);
		});
	});
	return {
		lines,
		closed,
		say: (text: string) => void socket.write(text),
		leave: () => void socket.destroy(),
	};
}

async function ask(socketPath: string, line: string): Promise<ControlResponse> {
	const [answer] = await client(socketPath, line).closed;
	if (answer === undefined) throw new Error("closed without an answer");
	return answer as ControlResponse;
}

/**
 * Lines sent one after another on one connection, each once the one before it
 * is answered; `closed`: the server closed after the last.
 */
async function converse(
	socketPath: string,
	[first = "", ...rest]: readonly string[],
): Promise<{ answers: ControlResponse[]; closed: boolean }> {
	const answered = Promise.withResolvers<void>();
	const one = client(socketPath, first, () => {
		const next = rest.shift();
		if (next === undefined) answered.resolve();
		else one.say(next);
	});
	await Promise.race([answered.promise, one.closed]);
	// A moment for a close that follows the last answer to arrive.
	const closed = await Promise.race([
		one.closed.then(() => true),
		new Promise<false>((resolve) => {
			setTimeout(() => resolve(false), 50);
		}),
	]);
	one.leave();
	return { answers: one.lines as ControlResponse[], closed };
}

describe("the DevHub control socket", () => {
	let scratch: string;
	let socketPath: string;
	let server: ControlServer | undefined;
	let calls: string[];

	beforeEach(async () => {
		scratch = makeSocketDir();
		socketPath = join(scratch, "c.sock");
		calls = [];
		server = await serverOf(socketPath, {
			...everythingSaysOk(),
			activate: ({ tty, terminalMarkerPath }) => {
				calls.push(
					tty === undefined
						? "activate"
						: `activate ${tty} ${terminalMarkerPath ?? ""}`,
				);
				return Promise.resolve(
					tty === undefined
						? { message: "DevHub is in front." }
						: {
								message: "An empty editor is open over this terminal.",
								waiting: true,
							},
				);
			},
			open: ({
				path,
				cwd,
				position,
				waitMarkerPath,
				tty,
				terminalMarkerPath,
			}) => {
				calls.push(
					`open ${path} ${cwd}${position ? ` @${position.line}:${position.column}` : ""}${waitMarkerPath ? ` wait=${waitMarkerPath}` : ""}${tty ? ` tty=${tty}` : ""}${terminalMarkerPath ? ` offered=${terminalMarkerPath}` : ""}`,
				);
				return Promise.resolve({
					message: `opened ${path}`,
					// Over the asker's own terminal: it is to wait.
					...(tty === undefined ? {} : { waiting: true as const }),
				});
			},
			waitEnded: (waitMarkerPath, machine) => {
				calls.push(`wait-ended ${waitMarkerPath} on ${machine}`);
				return Promise.resolve("back where it was");
			},
			addAgent: (
				{ profileId, args, cwd, origin },
				_machine,
				_gone,
				connection,
			) => {
				calls.push(
					`agent ${profileId} [${args.join(" ")}] ${cwd}${origin === undefined ? "" : ` from ${origin}`}`,
				);
				// Who runs it is read from its connection.
				expect(connection).toBeDefined();
				if (profileId === "nowhere") {
					return Promise.reject(new Refusal("an agent needs a workspace"));
				}
				return Promise.resolve(`agent ${profileId} started`);
			},
			version: () => Promise.resolve("DevHub 0.1.0\nabc123"),
			tell: (command, { origin }) => {
				calls.push(`tell ${command.verb}${origin ? ` from=${origin}` : ""}`);
				if (command.verb === "agent-answer")
					return Promise.reject(new Refusal("only questions"));
				return Promise.resolve({
					message: "2 agents",
					data: { agents: ["a", "b"] },
				});
			},
			metrics: () => {
				calls.push("metrics");
				return Promise.resolve('{"processes":[]}');
			},
			clipboardWrite: (text) => {
				calls.push(`copy ${String(text.length)}`);
				macClipboard = text;
				return Promise.resolve();
			},
			clipboardRead: (machine) => {
				calls.push(`paste on=${machine}`);
				if (readingOff) return Promise.reject(new Refusal("reading is off"));
				return Promise.resolve(macClipboard);
			},
		});
	});
	let macClipboard = "";
	let readingOff = false;

	afterEach(async () => {
		await server?.close();
	});

	it("is readable by its owner and nobody else", () => {
		expect(statSync(socketPath).mode & 0o777).toBe(0o600);
	});

	it("carries the clipboard both ways, up to its limit", async () => {
		const big = "x".repeat(MAX_CLIPBOARD_BYTES);
		expect(
			await ask(
				socketPath,
				`${JSON.stringify({ kind: "clipboard-copy", text: big })}\n`,
			),
		).toEqual({ ok: true, message: "" });
		const pasted = await ask(
			socketPath,
			`${JSON.stringify({ kind: "clipboard-paste" })}\n`,
		);
		expect(pasted.ok).toBe(true);
		expect((pasted.data as { text: string }).text.length).toBe(big.length);
		const over = await ask(
			socketPath,
			`${JSON.stringify({ kind: "clipboard-copy", text: `${big}é` })}\n`,
		);
		expect(over.ok).toBe(false);
		expect(over.message).toMatch(
			/何も実行していません \(request\.text is not at most 16 MB of text\)/u,
		);
		readingOff = true;
		expect(
			await ask(socketPath, `${JSON.stringify({ kind: "clipboard-paste" })}\n`),
		).toEqual({ ok: false, message: "reading is off" });
		expect(calls).toEqual([
			"copy 16777216",
			"paste on=local",
			"paste on=local",
		]);
	});

	it("answers a bare activate request", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "activate" })}\n`,
		);
		expect(answer).toEqual({ ok: true, message: "DevHub is in front." });
		expect(calls).toEqual(["activate"]);
	});

	it("hands an activate its terminal and marker, and says the command waits", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "activate", tty: "/dev/pts/7", terminalMarkerPath: "/tmp/devhub-wait-abc/marker" })}\n`,
		);
		expect(answer).toEqual({
			ok: true,
			message: "An empty editor is open over this terminal.",
			waiting: true,
		});
		expect(calls).toEqual(["activate /dev/pts/7 /tmp/devhub-wait-abc/marker"]);
	});

	it("answers an open request with one line and closes", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "open", path: "/work/a/f.txt", cwd: "/work/a" })}\n`,
		);
		expect(answer).toEqual({ ok: true, message: "opened /work/a/f.txt" });
		expect(calls).toEqual(["open /work/a/f.txt /work/a"]);
	});

	it("an open from a terminal carries its tty and the marker it offers, and the answer says whether the command waits", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "open", path: "/work/a/f.txt", cwd: "/work/a", tty: "/dev/pts/7", terminalMarkerPath: "/tmp/devhub-wait-abc/marker" })}\n`,
		);
		expect(answer).toEqual({
			ok: true,
			message: "opened /work/a/f.txt",
			waiting: true,
		});
		expect(calls).toEqual([
			"open /work/a/f.txt /work/a tty=/dev/pts/7 offered=/tmp/devhub-wait-abc/marker",
		]);
		const refused = await ask(
			socketPath,
			`${JSON.stringify({ kind: "open", path: "/work/a/f.txt", cwd: "/work/a", terminalMarkerPath: "marker" })}\n`,
		);
		expect(refused.ok).toBe(false);
		expect(refused.message).toMatch(
			/terminalMarkerPath is not an absolute path/,
		);
	});

	it("hands each request the machine of its socket, whatever the request says", async () => {
		const heard: string[] = [];
		const told = (what: string, machine: MachineId) => {
			heard.push(`${what} ${machine}`);
			return Promise.resolve({ message: "ok" });
		};
		const road = join(scratch, "h.sock");
		const host = await serverOf(
			road,
			{
				...everythingSaysOk(),
				activate: (_request, machine) => told("activate", machine),
				open: (_request, machine) => told("open", machine),
				addAgent: async (_request, machine) =>
					(await told("add-agent", machine)).message,
				clipboardRead: async (machine) =>
					(await told("paste", machine)).message,
				tell: async (_command, from) => ({
					...(await told("tell", from.machine)),
					data: {},
				}),
				toolchain: async (_request, _connection, machine) => {
					await told("toolchain", machine);
					return 0;
				},
			},
			machineOfHost("box"),
		);
		try {
			for (const request of [
				{ kind: "activate" },
				{ kind: "open", path: "/srv/app/f", cwd: "/srv/app" },
				{ kind: "add-agent", profileId: "p", args: [], cwd: "/srv/app" },
				{ kind: "clipboard-paste" },
				{ kind: "tell", argv: ["agent", "list"], cwd: "/", home: "/" },
				{ kind: "toolchain", argv: ["true"], cwd: "/srv/app" },
			])
				await ask(
					road,
					`${JSON.stringify({ ...request, machine: THIS_MACHINE })}\n`,
				);
		} finally {
			await host.close();
		}
		expect(heard).toEqual([
			"activate ssh:box",
			"open ssh:box",
			"add-agent ssh:box",
			"paste ssh:box",
			"tell ssh:box",
			"toolchain ssh:box",
		]);
	});

	it("carries a wait marker through to the handler", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "open",
				path: "/work/a/COMMIT_EDITMSG",
				cwd: "/work/a",
				waitMarkerPath: "/tmp/devhub-wait-abc/marker",
			})}\n`,
		);
		expect(answer.ok).toBe(true);
		expect(calls).toEqual([
			"open /work/a/COMMIT_EDITMSG /work/a wait=/tmp/devhub-wait-abc/marker",
		]);
	});

	it("carries the end of a wait through to the handler", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "wait-ended",
				waitMarkerPath: "/tmp/devhub-wait-abc/marker",
			})}\n`,
		);
		expect(answer).toEqual({ ok: true, message: "back where it was" });
		expect(calls).toEqual(["wait-ended /tmp/devhub-wait-abc/marker on local"]);
	});

	it("refuses the end of a wait whose marker is not an absolute path", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "wait-ended", waitMarkerPath: "marker" })}\n`,
		);
		expect(answer.ok).toBe(false);
		expect(answer.message).toMatch(/waitMarkerPath is not an absolute path/);
		expect(calls).toEqual([]);
	});

	it("refuses a wait marker that is not an absolute path", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "open",
				path: "/work/a/f.txt",
				cwd: "/work/a",
				waitMarkerPath: "marker",
			})}\n`,
		);
		expect(answer.ok).toBe(false);
		expect(answer.message).toMatch(/waitMarkerPath is not an absolute path/);
		expect(calls).toEqual([]);
	});

	/** Each would have had DevHub remove what it names. */
	it.each([
		{ kind: "open", path: "/a", cwd: "/", waitMarkerPath: "/home/user/work" },
		{ kind: "open", path: "/a", cwd: "/", terminalMarkerPath: "/home/user" },
		{ kind: "activate", terminalMarkerPath: "/home/user/marker" },
		{ kind: "wait-ended", waitMarkerPath: "/tmp/devhub-wait-abc" },
	])("refuses a path that is no marker of devhub's: %o", async (request) => {
		const answer = await ask(socketPath, `${JSON.stringify(request)}\n`);
		expect(answer.ok).toBe(false);
		expect(answer.message).toMatch(/is not a marker devhub makes/);
		expect(calls).toEqual([]);
	});

	it("carries the agent's own arguments through untouched", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "add-agent",
				profileId: "claude",
				args: ["--help", "--", "-x"],
				cwd: "/work/a",
			})}\n`,
		);
		expect(answer.ok).toBe(true);
		expect(calls).toEqual(["agent claude [--help -- -x] /work/a"]);
	});

	it("says who asks for an Agent, as for a tell", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "add-agent",
				profileId: "claude",
				args: [],
				cwd: "/work/a",
				origin: "local\tf0000000-0000-4000-8000-000000000001\ta1",
			})}\n`,
		);
		expect(answer.ok).toBe(true);
		expect(calls).toEqual([
			"agent claude [] /work/a from local\tf0000000-0000-4000-8000-000000000001\ta1",
		]);
	});

	it("reports a handler's refusal instead of pretending it worked", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "add-agent",
				profileId: "nowhere",
				args: [],
				cwd: "/tmp",
			})}\n`,
		);
		expect(answer).toEqual({
			ok: false,
			message: "an agent needs a workspace",
		});
	});

	it("carries a --goto position through to the handler", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({
				kind: "open",
				path: "/work/a/f.txt",
				cwd: "/work/a",
				position: { line: 42, column: 7 },
			})}\n`,
		);
		expect(answer.ok).toBe(true);
		expect(calls).toEqual(["open /work/a/f.txt /work/a @42:7"]);
	});

	it("refuses a position that is not a place in a file", async () => {
		for (const position of [
			{ line: 0, column: 1 },
			{ line: 1, column: 0 },
			{ line: 2.5, column: 1 },
			{ line: "3", column: 1 },
		]) {
			const answer = await ask(
				socketPath,
				`${JSON.stringify({
					kind: "open",
					path: "/work/a/f.txt",
					cwd: "/work/a",
					position,
				})}\n`,
			);
			expect(answer.ok).toBe(false);
			expect(answer.message).toMatch(/whole number of 1 or more/);
		}
		expect(calls).toEqual([]);
	});

	it("answers a version request with the lines it was given", async () => {
		expect(
			await ask(socketPath, `${JSON.stringify({ kind: "version" })}\n`),
		).toEqual({ ok: true, message: "DevHub 0.1.0\nabc123" });
	});

	it("answers a metrics request with the reading the app assembled", async () => {
		expect(
			await ask(socketPath, `${JSON.stringify({ kind: "metrics" })}\n`),
		).toEqual({ ok: true, message: '{"processes":[]}' });
		expect(calls).toEqual(["metrics"]);
	});

	const tell = (argv: string[], extra: Record<string, unknown> = {}) =>
		`${JSON.stringify({ kind: "tell", argv, cwd: "/work", home: "/home/d", ...extra })}\n`;

	it("answers a tell request with its sentence and its data", async () => {
		expect(
			await ask(
				socketPath,
				tell(["agent", "list"], {
					origin: "local\tf0000000-0000-4000-8000-000000000001\tA1",
				}),
			),
		).toEqual({
			ok: true,
			message: "2 agents",
			data: { agents: ["a", "b"] },
			json: false,
		});
		expect(calls).toEqual([
			"tell agent-list from=local\tf0000000-0000-4000-8000-000000000001\tA1",
		]);
	});

	it("says when --json was asked for, on success and on failure", async () => {
		expect(
			await ask(socketPath, tell(["--json", "agent", "list"])),
		).toMatchObject({
			ok: true,
			json: true,
		});
		expect(
			await ask(
				socketPath,
				tell(["--json", "agent", "answer", "a", "r", "--option", "1"]),
			),
		).toEqual({
			ok: false,
			message: withTroubleLine("only questions", "断り"),
			json: true,
		});
	});

	it("names the asking member's own task in a refusal, of its words too, and none before DevHub has started", async () => {
		const task = parseMarkedTaskNumber("%12")!;
		const member = startedWith<ControlHandlers>({
			...everythingSaysOk(),
			tell: () => Promise.reject(new Refusal("not yours")),
			taskOf: () => Promise.resolve(task),
		});
		const said = async (argv: string[], start: DevhubStart<ControlHandlers>) =>
			(
				(await answerControlRequest(tell(argv), start, THIS_MACHINE)) as {
					readonly message: string;
				}
			).message;
		expect(await said(["agent", "list"], member)).toBe(
			withTroubleLine("not yours", "断り", task),
		);
		expect(await said(["agent", "nonsense"], member)).toContain("--task 12 ");
		expect(await said(["agent", "nonsense"], new DevhubStart())).toContain(
			"--task <タスク> ",
		);
	});

	it("does not send who is told the board is off to a 困りごと, which is on it", async () => {
		const other = join(dirname(socketPath), "off.sock");
		const off = await serverOf(other, {
			...everythingSaysOk(),
			tell: () => Promise.reject(new TasksOff("/data/tasks.json")),
		});
		try {
			expect(await ask(other, tell(["task", "list"]))).toEqual({
				ok: false,
				message: new TasksOff("/data/tasks.json").message,
				json: false,
			});
		} finally {
			await off.close();
		}
	});

	it("reports a tell the app refused, as a failure", async () => {
		const answer = await ask(
			socketPath,
			tell(["agent", "answer", "a", "r", "--option", "1"]),
		);
		expect(answer.ok).toBe(false);
		expect(answer.message).toContain("only questions");
		// Every refusal ends with the one line on 困りごと.
		expect(answer.message).toMatch(/trouble new .*困りごと/u);
		expect(answer.usage).toBeUndefined();
	});

	it("refuses words that are not a command as a command line, and runs nothing", async () => {
		const answer = await ask(socketPath, tell(["rm", "-rf"]));
		expect(answer).toMatchObject({ ok: false, usage: true });
		expect(calls).toEqual([]);
	});

	it("answers help with the usage, and runs nothing", async () => {
		const answer = await ask(socketPath, tell(["help"]));
		expect(answer.ok).toBe(true);
		expect(answer.message).toContain("devhub --tell");
		expect(calls).toEqual([]);
	});

	it("asks for what is piped in when a '-' is text, then uses it", async () => {
		expect(
			await ask(
				socketPath,
				tell(["agent", "send", "a", "--text", "-"], { stdin: "hi\n" }),
			),
		).toMatchObject({ ok: true });
		expect(calls).toEqual(["tell agent-send"]);
	});

	it("asks for the piped text on the connection that will carry it", async () => {
		const { answers, closed } = await converse(socketPath, [
			tell(["agent", "send", "a", "--text", "-"]),
			tell(["agent", "send", "a", "--text", "-"], { stdin: "hi\n" }),
		]);
		expect(answers).toMatchObject([
			{ ok: false, stdin: true },
			{ ok: true, message: "2 agents" },
		]);
		expect(calls).toEqual(["tell agent-send"]);
		// Answered, it closes as every connection does.
		expect(closed).toBe(true);
	});

	it("asks three times at most on one connection", async () => {
		const again = tell(["agent", "send", "a", "--text", "-"]);
		const { answers, closed } = await converse(socketPath, [
			again,
			again,
			again,
			again,
		]);
		expect(answers).toHaveLength(3);
		expect(closed).toBe(true);
		expect(calls).toEqual([]);
	});

	it("carries out nothing sent ahead of an answer, and closes", async () => {
		await server?.close();
		const tells = vi.fn(() => new Promise<never>(() => undefined));
		server = await serverOf(socketPath, {
			...everythingSaysOk(),
			tell: tells,
		});
		const one = client(socketPath, tell(["pane", "list"]));
		await vi.waitFor(() => {
			expect(tells).toHaveBeenCalledOnce();
		});
		one.say(tell(["agent", "list"]));
		expect(await one.closed).toEqual([]);
		expect(tells).toHaveBeenCalledOnce();
	});

	it("refuses a line longer than any request before it ends", async () => {
		expect(await ask(socketPath, "x".repeat(37 * 1024 * 1024))).toMatchObject({
			ok: false,
			message: expect.stringMatching(
				/^渡された内容が大きすぎるため \(36 MB まで\)/u,
			),
		});
	});

	it("closes after an answer that asks for nothing", async () => {
		const { answers, closed } = await converse(socketPath, [
			`${JSON.stringify({ kind: "version" })}\n`,
		]);
		expect(answers).toMatchObject([{ ok: true }]);
		expect(closed).toBe(true);
	});

	it("reads a large request whole, in time linear in its size", async () => {
		const text = "x".repeat(20 * 1024 * 1024);
		const started = performance.now();
		const answer = await ask(
			socketPath,
			tell(["agent", "send", "a", "--text", "-"], { stdin: text }),
		);
		expect(answer).toMatchObject({ ok: true });
		expect(calls).toEqual(["tell agent-send"]);
		expect(performance.now() - started).toBeLessThan(5_000);
	});

	it("carries the orchestration commands to the app", async () => {
		for (const argv of [
			["agent", "stop", "a"],
			["agent", "restart", "a"],
			["agent", "show", "a"],
			["agent", "wait", "--any"],
			["session", "list"],
			["agent", "resume", "abcd"],
		])
			expect(await ask(socketPath, tell(argv))).toMatchObject({ ok: true });
		expect(calls).toEqual([
			"tell agent-stop",
			"tell agent-restart",
			"tell agent-show",
			"tell agent-wait-many",
			"tell session-list",
			"tell agent-resume",
		]);
	});

	it("refuses a tell without the directory its paths were typed in", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "tell", argv: ["agent", "list"] })}\n`,
		);
		expect(answer.ok).toBe(false);
		expect(calls).toEqual([]);
	});

	it("refuses a request it does not understand", async () => {
		const unknown = await ask(
			socketPath,
			`${JSON.stringify({ kind: "eval" })}\n`,
		);
		expect(unknown.ok).toBe(false);
		expect(unknown.message).toMatch(/\(request\.kind is not one of ping, /u);

		const relative = await ask(
			socketPath,
			`${JSON.stringify({ kind: "open", path: "f.txt", cwd: "/work" })}\n`,
		);
		expect(relative).toEqual({
			ok: false,
			message:
				"DevHub への要求が読めないため、何も実行していません (request.path is not an absolute path)。要求は devhub コマンドが組み立てるので、devhub から実行してください (devhub --help)。",
		});

		const garbage = await ask(socketPath, "not json\n");
		expect(garbage.ok).toBe(false);

		const retired = await ask(
			socketPath,
			`${JSON.stringify({ kind: "install-extensions", targets: ["a.b"] })}\n`,
		);
		expect(retired.ok).toBe(false);
	});

	it("waits for a whole line before answering", async () => {
		const one = client(socketPath, '{"kind":"ver');
		setTimeout(() => one.say('sion"}\n'), 20);
		const [answer] = await one.closed;
		expect(answer).toEqual({
			ok: true,
			message: "DevHub 0.1.0\nabc123",
		});
	});

	it("sends a tell what it waits for, in a line before its answer", async () => {
		await server?.close();
		server = await serverOf(socketPath, {
			...everythingSaysOk(),
			tell: async (_command, _from, _as, asker) => {
				asker?.held("答えを待っています。");
				return { message: "done", data: {} };
			},
		});
		expect(await client(socketPath, tell(["pane", "list"])).closed).toEqual([
			{ held: true, message: "答えを待っています。" },
			expect.objectContaining({ ok: true, message: "done" }),
		]);
	});

	it("tells a tell still at work that its command went away (a browser ask's request is withdrawn then)", async () => {
		await server?.close();
		let seen: AbortSignal | undefined;
		const aborted = new Promise<void>((resolve) => {
			server = undefined;
			void serverOf(socketPath, {
				...everythingSaysOk(),
				tell: (_command, _from, _as, asker) => {
					seen = asker?.gone;
					seen?.addEventListener("abort", () => resolve(), { once: true });
					// Waits on the person, as `browser ask` does.
					return new Promise(() => undefined);
				},
			}).then((started) => {
				server = started;
				const one = client(
					socketPath,
					tell(["browser", "ask", "--text", "Sign in"]),
				);
				// The command interrupted while it waits.
				setTimeout(one.leave, 50);
			});
		});
		await aborted;
		expect(seen?.aborted).toBe(true);
	});

	it("hands a tell the connection it came on: who runs the command is read off it", async () => {
		await server?.close();
		let seen: unknown;
		server = await serverOf(socketPath, {
			...everythingSaysOk(),
			tell: (_command, _from, _as, _gone, connection) => {
				seen = connection;
				return Promise.resolve({ message: "ok", data: {} });
			},
		});
		await ask(socketPath, tell(["agent", "list"]));
		expect(seen).toBeInstanceOf(Socket);
	});

	it("takes over a socket file a crashed run left behind", async () => {
		await server?.close();
		server = undefined;
		writeFileSync(socketPath, "");
		server = await serverOf(socketPath, everythingSaysOk());
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "version" })}\n`,
		);
		expect(answer.ok).toBe(true);
	});

	it("does not take over a socket it cannot tell is nobody's", async () => {
		const loop = join(scratch, "loop.sock");
		symlinkSync(loop, loop);
		await expect(serverOf(loop, everythingSaysOk())).rejects.toThrow(
			/別の DevHub がすでに動いています/u,
		);
		expect(lstatSync(loop).isSymbolicLink()).toBe(true);
	});

	it("refuses to take a socket another DevHub is answering on", async () => {
		await expect(serverOf(socketPath, everythingSaysOk())).rejects.toThrow(
			/別の DevHub がすでに動いています/u,
		);
	});
});

describe("a request while DevHub starts", () => {
	let scratch: string;
	let socketPath: string;
	let server: ControlServer;
	let start: DevhubStart<ControlHandlers>;

	beforeEach(async () => {
		scratch = makeSocketDir();
		socketPath = join(scratch, "c.sock");
		start = new DevhubStart();
		server = await startControlServer(socketPath, start, THIS_MACHINE);
	});

	afterEach(async () => {
		start.failed(new Error("the test is over"));
		await server.close();
	});

	const tell = (...argv: string[]) => ({
		kind: "tell",
		argv,
		cwd: "/work",
		home: "/home/user",
	});

	const asked = (request: object) =>
		client(socketPath, `${JSON.stringify(request)}\n`);

	it("is told that it waits, and answered once DevHub has started", async () => {
		const version = asked({ kind: "version" });
		const list = asked(tell("agent", "list"));
		await vi.waitFor(() => {
			expect([version.lines, list.lines]).toEqual([
				[{ held: true }],
				[{ held: true }],
			]);
		});
		start.done(everythingSaysOk());
		expect(await version.closed).toEqual([
			{ held: true },
			{ ok: true, message: "ok" },
		]);
		expect((await list.closed)[1]).toMatchObject({ ok: true, message: "ok" });
		// And from then on nothing is said of waiting.
		expect(await asked({ kind: "version" }).closed).toEqual([
			{ ok: true, message: "ok" },
		]);
	});

	it("answers at once what needs no DevHub: a ping, a command line refused, help", async () => {
		expect(await asked({ kind: "ping" }).closed).toEqual([
			{ ok: true, message: "DevHub is starting.", starting: true },
		]);
		expect(await asked(tell("no-such-command")).closed).toMatchObject([
			{ ok: false, usage: true },
		]);
		expect(await asked(tell("help")).closed).toMatchObject([{ ok: true }]);
		start.done(everythingSaysOk());
		expect(await asked({ kind: "ping" }).closed).toEqual([
			{ ok: true, message: "DevHub is running." },
		]);
	});

	it("is refused with why DevHub did not start, as it asked to be answered", async () => {
		const version = asked({ kind: "version" });
		const list = asked(tell("--json", "agent", "list"));
		await vi.waitFor(() => {
			expect(version.lines.length + list.lines.length).toBe(2);
		});
		start.failed(new Error("state.json は使えません"));
		expect((await version.closed)[1]).toMatchObject({
			ok: false,
			message: expect.stringContaining("state.json は使えません") as string,
		});
		expect((await list.closed)[1]).toMatchObject({
			ok: false,
			json: true,
			message: expect.stringContaining("state.json は使えません") as string,
		});
	});

	it("is told that DevHub was quit, when it is quit before it has started", async () => {
		const held = [
			asked({ kind: "version" }),
			asked(tell("--json", "agent", "list")),
			asked({ kind: "toolchain", argv: ["make"], cwd: "/work" }),
		];
		await vi.waitFor(() => {
			expect(held.map(({ lines }) => lines)).toEqual([
				[{ held: true }],
				[{ held: true }],
				[{ held: true }],
			]);
		});
		start.quit();
		for (const { closed } of held)
			expect((await closed)[1]).toMatchObject({
				ok: false,
				message: expect.stringContaining("起動の途中で終了しました") as string,
			});
	});

	it("is never carried out for a command that went away", async () => {
		const ran = vi.fn<() => Promise<{ message: string }>>(() =>
			Promise.resolve({ message: "ok" }),
		);
		const gone = asked({ kind: "activate" });
		await vi.waitFor(() => {
			expect(gone.lines).toEqual([{ held: true }]);
		});
		gone.leave();
		await gone.closed;
		// The other end hears of it a moment later.
		await new Promise((later) => setTimeout(later, 50));
		start.done({ ...everythingSaysOk(), activate: ran });
		await asked({ kind: "version" }).closed;
		expect(ran).not.toHaveBeenCalled();
	});
});

describe("a refusal the devhub command prints", () => {
	function refusingOpen(failure: unknown): ControlHandlers {
		return { ...everythingSaysOk(), open: () => Promise.reject(failure) };
	}

	async function printed(failure: unknown): Promise<string> {
		const response = await answerControlRequest(
			JSON.stringify({ kind: "open", path: "/srv/api", cwd: "/srv" }),
			startedWith(refusingOpen(failure)),
			THIS_MACHINE,
		);
		expect(response.ok).toBe(false);
		return response.message;
	}

	it("prints a named failure as its title and its detail", async () => {
		expect(
			await printed(
				new NamedFailure(
					withDetail(
						errorWireAt("workspace_unavailable"),
						"/srv/api is not there any more.",
					),
				),
			),
		).toBe("ワークスペースを使用できません。/srv/api is not there any more.");
	});

	it("prints a domain's kind under the title its code gives it", async () => {
		expect(
			await printed(
				portFailure("unavailable", {
					reason: bothRead("build-box did not answer."),
				}),
			),
		).toBe("マシンを使用できません。build-box did not answer.");
	});

	it("prints a failure with a title of its own as that title", async () => {
		expect(
			await printed(
				new NamedFailure(
					withSummary(
						errorWireAt("workspace_unavailable"),
						"fatal: repository 'x' not found",
					),
				),
			),
		).toBe("fatal: repository 'x' not found");
	});

	it("prints a failure nobody worded as its own message", async () => {
		expect(await printed(new Error("boom"))).toBe(
			`${APP_ERROR_SUMMARY.unexpected_failure}boom`,
		);
	});
});

describe("a toolchain request on the socket", () => {
	let scratch: string;
	let socketPath: string;
	let server: ControlServer | undefined;
	let closed: () => void;

	beforeEach(async () => {
		scratch = makeSocketDir();
		socketPath = join(scratch, "c.sock");
		// This server's own: one before may hear of its last close later.
		const heard = vi.fn();
		closed = heard;
		server = await serverOf(socketPath, {
			...everythingSaysOk(),
			toolchain: (_request, connection) =>
				new Promise((resolve) => {
					connection.onClose(heard);
					connection.onInput((bytes) => {
						if (bytes === null) {
							connection.send({ stderr: Buffer.from("e").toString("base64") });
							resolve(5);
						} else {
							connection.send({
								stdout: Buffer.from(
									`got ${Buffer.from(bytes).toString()}`,
								).toString("base64"),
							});
						}
					});
				}),
		});
	});

	afterEach(async () => {
		await server?.close();
	});

	const request = `${JSON.stringify({ kind: "toolchain", argv: ["ls", "-l"], cwd: "/w" })}\n`;

	const b64 = (text: string) => Buffer.from(text).toString("base64");

	/**
	 * A command with `input` to send: it says nothing until its stdin is asked
	 * for.
	 */
	function command(input: readonly string[], seen?: (frame: object) => void) {
		const one = client(socketPath, request, (frame) => {
			seen?.(frame);
			if (!("stdin" in frame)) return;
			for (const text of input)
				one.say(`${JSON.stringify({ stdin: b64(text) })}\n`);
			one.say('{"stdinEnd":true}\n');
		});
		return one;
	}

	it("asks for what is piped in once the program is there for it", async () => {
		await server?.close();
		const start = new DevhubStart<ControlHandlers>();
		server = await startControlServer(socketPath, start, THIS_MACHINE);
		const got: (string | null)[] = [];
		const piped = command(["a"], () => {
			if (start.over) return;
			start.done({
				...everythingSaysOk(),
				toolchain: async (_request, connection) => {
					// The program is looked for first.
					await new Promise((later) => setTimeout(later, 20));
					return new Promise((ended) => {
						connection.onInput((bytes) => {
							got.push(bytes === null ? null : Buffer.from(bytes).toString());
							if (bytes === null) ended(0);
						});
					});
				},
			});
		});
		expect(await piped.closed).toEqual([
			{ held: true },
			{ stdin: true },
			{ ok: true, code: 0 },
		]);
		expect(got).toEqual(["a", null]);
	});

	it("runs nothing for a command that left while DevHub started, whatever it had to send", async () => {
		await server?.close();
		const start = new DevhubStart<ControlHandlers>();
		server = await startControlServer(socketPath, start, THIS_MACHINE);
		const ran = vi.fn(() => Promise.resolve(0));
		const held = new Promise<void>((resolve) => {
			const piped = command(["x".repeat(4 * 1024 * 1024)], () => {
				piped.leave();
				void piped.closed.then(() => {
					resolve();
				});
			});
		});
		await held;
		// The other end hears of it a moment later.
		await new Promise((later) => setTimeout(later, 50));
		start.done({ ...everythingSaysOk(), toolchain: ran });
		await new Promise((later) => setTimeout(later, 20));
		expect(ran).not.toHaveBeenCalled();
	});

	it("ends a connection that sends its input unasked, and says why", async () => {
		await server?.close();
		server = await startControlServer(
			socketPath,
			new DevhubStart(),
			THIS_MACHINE,
		);
		const logged = hushed("error");
		const frames = await client(socketPath, `${request}{"stdinEnd":true}\n`)
			.closed;
		expect(frames.at(-1)).toEqual({
			ok: false,
			message: expect.stringContaining("もう一度実行してください") as string,
		});
		expect(String(logged.mock.calls[0]?.[0])).toContain("版が違い");
	});

	it("ends what it runs when a line is not input", async () => {
		hushed("error");
		const said = await new Promise<string>((resolve, reject) => {
			const socket = connect({ path: socketPath, allowHalfOpen: true });
			let buffer = "";
			socket.on("connect", () => socket.write(request));
			socket.on("data", (chunk) => {
				if (buffer === "") socket.write(`{"stdin":"?"}\n`);
				buffer += String(chunk);
			});
			socket.on("error", reject);
			// This end stays open: the program is not to wait for it.
			socket.on("end", () => {
				resolve(buffer);
			});
		});
		expect(said).toContain('"ok":false');
		await vi.waitFor(() => {
			expect(closed).toHaveBeenCalledOnce();
		});
	});

	it("streams frames both ways and ends with the status", async () => {
		expect(await command(["a", "b"]).closed).toEqual([
			{ stdin: true },
			{ stdout: b64("got a") },
			{ stdout: b64("got b") },
			{ stderr: b64("e") },
			{ ok: true, code: 5 },
		]);
	});

	it("tells the handler when the command goes away mid-run", async () => {
		setTimeout(client(socketPath, request).leave, 20);
		await vi.waitFor(() => {
			expect(closed).toHaveBeenCalledOnce();
		});
	});

	it("refuses a request without a program", async () => {
		const answer = await ask(
			socketPath,
			`${JSON.stringify({ kind: "toolchain", argv: [], cwd: "/w" })}\n`,
		);
		expect(answer).toMatchObject({ ok: false });
	});
});

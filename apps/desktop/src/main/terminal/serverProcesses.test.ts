/**
 * What runs on DevHub's PTY server, as the Task Manager reads it: the
 * server's own pid, every client's, and every PTY window with its pid and
 * whose it is — in one client's answer.
 */

import { describe, expect, it } from "vitest";
import { parseServerProcesses } from "./tmux.js";

const FS = "\u001f";
const RS = "\u001e";
const WS = "550e8400-e29b-41d4-a716-446655440000";
const AGENT = "550e8400-e29b-41d4-a716-4466554400a0";
const OWNER = "0123456789abcdef0123456789abcdef";

function output(...records: string[]): Buffer {
	return Buffer.from(records.map((record) => `${record}${RS}\n`).join(""));
}
const server = (protocol: string, sessions: string, pid: string) =>
	["process-server", protocol, sessions, pid].join(FS);
const client = (pid: string) => ["process-client", pid].join(FS);
/** One PTY window's record, in `PTY_WINDOW_FIELDS` order. */
const window = (id: string, kind: string, pid: string) =>
	[
		"pty",
		id,
		"%1",
		OWNER,
		WS,
		kind,
		pid,
		"80",
		"24",
		"1700000000",
		"0",
		"",
		"",
		"0",
		"0",
		"0",
		"0",
		"zsh",
		"/work",
		"",
		"/bin/zsh",
		"/dev/pts/3",
		"10:0:5",
		"",
		"title",
	].join(FS);

describe("reading the processes on DevHub's PTY server", () => {
	it("names the server, every client and every PTY with its pid", () => {
		const read = parseServerProcesses(
			output(
				server("1", "1", "200"),
				client("131"),
				window("rterm0001", "terminal", "201"),
				window(AGENT, "agent", "210"),
			),
		);
		if (read === "wrong") throw new Error("read as another server's");
		expect(read.sessions).toBe(1);
		expect(read.serverPid).toBe(200);
		expect(read.clients).toEqual([131]);
		expect(
			read.windows.map((one) => [
				one.id,
				one.kind,
				one.pid,
				one.written,
				one.shell,
			]),
		).toEqual([
			["rterm0001", "terminal", 201, "10:0:5", "/bin/zsh"],
			[AGENT, "agent", 210, "10:0:5", "/bin/zsh"],
		]);
	});

	it("gives the session count an empty server answers with", () => {
		const read = parseServerProcesses(output(server("1", "0", "200")));
		expect(read).toEqual({
			sessions: 0,
			serverPid: 200,
			clients: [],
			windows: [],
		});
	});

	it("reads nothing from a server DevHub does not own", () => {
		expect(parseServerProcesses(output(server("", "1", "200")))).toBe("wrong");
	});

	it("refuses an answer that is not the shape it asked for", () => {
		expect(() =>
			parseServerProcesses(output(`marker${FS}1`, client("131"))),
		).toThrow();
		expect(() =>
			parseServerProcesses(output(server("1", "1", "200"), "pty")),
		).toThrow();
	});
});

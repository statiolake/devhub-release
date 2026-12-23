/**
 * What is on DevHub's tmux server, in one client's answer: the server's own
 * pid, its sessions, every client's pid, and every PTY window with its pid
 * and whose it is.
 */

import { describe, expect, it } from "vitest";
import { portFailure } from "./ports.js";
import { NO_SERVER, readServerLook } from "./serverLook.js";

const FS = "\u001f";
const RS = "\u001e";
const WS = "550e8400-e29b-41d4-a716-446655440000";
const AGENT = "550e8400-e29b-41d4-a716-4466554400a0";
const OWNER = "0123456789abcdef0123456789abcdef";

/** What tmux answered: these records, and then a refusal if any. */
function answer(records: readonly string[], refused?: string) {
	return {
		stdout: Buffer.from(records.map((record) => `${record}${RS}\n`).join("")),
		success: refused === undefined,
		noServer: refused === "no server",
		refusal: () => portFailure("failed", { technical: refused ?? "" }),
	};
}
const marker = (protocol: string) => ["server-look", protocol, "200"].join(FS);
const session = ["session", "devhub-pty", "pty", "", "", "", "/work"].join(FS);
const LISTED = "listed";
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
		"zsh",
		"/work",
		"",
		"/bin/zsh",
		"/dev/pts/3",
		"10:0:5",
		"",
		"title",
	].join(FS);

describe("one look at the server", () => {
	it("names the server, its sessions, every client and every PTY with its pid", () => {
		const seen = readServerLook(
			answer([
				...[marker("1"), session, LISTED, "131", LISTED],
				window("rterm0001", "terminal", "201"),
				...[window(AGENT, "agent", "210"), LISTED],
			]),
		);
		if (seen === "wrong") throw new Error("read as another server's");
		expect(seen.sessions.map((one) => one.name)).toEqual(["devhub-pty"]);
		expect(seen.serverPid).toBe("200");
		expect(seen.clients).toEqual([131]);
		expect(
			seen.windows.map((one) => [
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

	it("finds no window on a server with no session, which refuses their listing", () => {
		expect(
			readServerLook(answer([marker("1"), LISTED], "no current target")),
		).toEqual({ serverPid: "200", sessions: [], clients: [], windows: [] });
	});

	it("throws a refusal of any other listing, and of the windows where there is a session", () => {
		expect(() =>
			readServerLook(answer([marker("1")], "sessions refused")),
		).toThrow();
		expect(() =>
			readServerLook(
				answer([marker("1"), session, LISTED, LISTED], "windows refused"),
			),
		).toThrow();
	});

	it("finds nothing where there is no server, or it went meanwhile", () => {
		expect(readServerLook(answer([], "no server"))).toBe(NO_SERVER);
		expect(readServerLook(answer([marker("1")], "no server"))).toMatchObject({
			sessions: [],
			windows: [],
		});
	});

	it("reads nothing from a server DevHub does not own", () => {
		expect(readServerLook(answer([marker(""), session, LISTED]))).toBe("wrong");
	});

	it("refuses an answer that is not the shape it asked for", () => {
		expect(() => readServerLook(answer([`other${FS}1`, "131"]))).toThrow();
		expect(() =>
			readServerLook(
				answer([marker("1"), session, LISTED, LISTED, "pty", LISTED]),
			),
		).toThrow();
		expect(() =>
			readServerLook(answer([marker("1"), session, LISTED, "x", LISTED])),
		).toThrow();
	});
});

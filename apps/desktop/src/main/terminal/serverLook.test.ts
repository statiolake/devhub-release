import { aNumberedPtyId } from "../../model/ids.testKit.js";
import { OWNER } from "./tmux.testKit.js";
import { describe, expect, it } from "vitest";
import { portFailure } from "./ports.js";
import { NO_SERVER, readServerLook } from "./serverLook.js";

const FS = "\u001f";
const RS = "\u001e";
const WS = "550e8400-e29b-41d4-a716-446655440000";
const AGENT = "550e8400-e29b-41d4-a716-4466554400a0";
const TERMINAL_PTY = aNumberedPtyId(1);
const AGENT_PTY = aNumberedPtyId(2);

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
const window = (id: string, kind: string, agent: string, pid: string) =>
	[
		"pty",
		id,
		"%1",
		OWNER,
		WS,
		kind,
		agent,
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
		const read = readServerLook(
			answer([
				...[marker("1"), session, LISTED, "131", LISTED],
				window(TERMINAL_PTY, "terminal", "", "201"),
				...[window(AGENT_PTY, "agent", AGENT, "210"), LISTED],
			]),
		);
		if (read.kind === "foreign") throw new Error("read as another server's");
		const seen = read.look;
		expect(seen.sessions.map((one) => one.name)).toEqual(["devhub-pty"]);
		expect(seen.serverPid).toBe("200");
		expect(seen.clients).toEqual([131]);
		expect(
			seen.windows.map((one) => [
				one.id,
				one.owner,
				one.pid,
				one.written,
				one.shell,
			]),
		).toEqual([
			[TERMINAL_PTY, { kind: "terminal" }, 201, "10:0:5", "/bin/zsh"],
			[AGENT_PTY, { kind: "agent", agentId: AGENT }, 210, "10:0:5", "/bin/zsh"],
		]);
	});

	it("finds no window on a server with no session, which refuses their listing", () => {
		expect(
			readServerLook(answer([marker("1"), LISTED], "no current target")),
		).toEqual({ kind: "ours", look: { ...NO_SERVER, serverPid: "200" } });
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
		expect(readServerLook(answer([], "no server"))).toEqual({
			kind: "ours",
			look: NO_SERVER,
		});
		expect(readServerLook(answer([marker("1")], "no server"))).toMatchObject({
			look: { sessions: [], windows: [] },
		});
	});

	it("reads nothing from a server DevHub does not own", () => {
		expect(readServerLook(answer([marker(""), session, LISTED]))).toEqual({
			kind: "foreign",
		});
	});

	it("refuses an answer that is not the shape it asked for", () => {
		expect(() => readServerLook(answer([`other${FS}1`, "131"]))).toThrow();
		expect(() =>
			readServerLook(answer([marker("1"), session, LISTED, "x", LISTED])),
		).toThrow();
	});

	it("names a PTY that is not, and answers with the rest", () => {
		expect(
			readServerLook(
				answer([marker("1"), session, LISTED, "7", LISTED, "pty", LISTED]),
			),
		).toMatchObject({
			look: { clients: [7], windows: [], unread: [expect.any(String)] },
		});
	});
});

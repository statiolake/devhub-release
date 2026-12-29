import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorSessions, sessionKey } from "./session.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

describe("the Editor's sessions", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-editor-sessions-"));
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		rmSync(dir, { recursive: true, force: true });
	});

	const file = () => join(dir, "editor-sessions.json");
	const A = sessionKey({ machine: THIS_MACHINE, root: "/work/a" });
	const B = sessionKey({ machine: machineOfHost("host"), root: "/work/a" });

	it("keeps one session per Workspace folder and machine, written once things settle", async () => {
		const sessions = new EditorSessions(dir, 100);
		sessions.set(A, "one");
		sessions.set(A, "two");
		sessions.set(B, "other");
		expect(existsSync(file())).toBe(false);
		vi.advanceTimersByTime(100);
		await vi.waitFor(() => {
			expect(existsSync(file())).toBe(true);
		});
		const again = new EditorSessions(dir);
		expect(again.get(A)).toBe("two");
		expect(again.get(B)).toBe("other");
		expect(
			again.get(sessionKey({ machine: THIS_MACHINE, root: "/work/b" })),
		).toBeUndefined();
	});

	it("leaves the file tree's place an older DevHub kept: the layout tree has it now", () => {
		writeFileSync(
			file(),
			JSON.stringify({
				version: 1,
				sessions: { [A]: "kept" },
				trees: { [A]: { open: true, width: 260 } },
			}),
		);
		const sessions = new EditorSessions(dir, 10_000);
		expect(sessions.refused).toBeUndefined();
		expect(sessions.get(A)).toBe("kept");
		sessions.set(B, "other");
		sessions.flush();
		expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
			version: 1,
			sessions: { [A]: "kept", [B]: "other" },
		});
	});

	it("writes what is pending at once on flush", () => {
		const sessions = new EditorSessions(dir, 10_000);
		sessions.set(A, "kept");
		sessions.flush();
		expect(new EditorSessions(dir).get(A)).toBe("kept");
	});

	it("moves a file that is not its own aside and starts empty, saying so", () => {
		writeFileSync(file(), "{ not json");
		const sessions = new EditorSessions(dir);
		expect(sessions.get(A)).toBeUndefined();
		expect(sessions.refused?.summary).toMatch(/を読めませんでした/u);
		expect(readFileSync(`${file()}.corrupt`, "utf8")).toBe("{ not json");
		sessions.set(A, "fresh");
		sessions.flush();
		expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
			version: 1,
			sessions: { [A]: "fresh" },
		});
	});
});

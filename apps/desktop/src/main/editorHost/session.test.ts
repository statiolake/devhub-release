import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorSessions, sessionKey } from "./session.js";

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
	const A = sessionKey("local", "/work/a");
	const B = sessionKey("ssh:host", "/work/a");

	it("keeps one session per Workspace folder and machine, written once things settle", () => {
		const sessions = new EditorSessions(dir, 100);
		sessions.set(A, "one");
		sessions.set(A, "two");
		sessions.set(B, "other");
		expect(existsSync(file())).toBe(false);
		vi.advanceTimersByTime(100);
		const again = new EditorSessions(dir);
		expect(again.get(A)).toBe("two");
		expect(again.get(B)).toBe("other");
		expect(again.get(sessionKey("local", "/work/b"))).toBeUndefined();
	});

	it("keeps the file tree's place per Workspace beside its session", () => {
		const sessions = new EditorSessions(dir, 10_000);
		expect(sessions.tree(A)).toBeUndefined();
		sessions.setTree(A, { open: true, width: 260 });
		sessions.setTree(B, { open: false, width: 200 });
		sessions.flush();
		const again = new EditorSessions(dir);
		expect(again.tree(A)).toEqual({ open: true, width: 260 });
		expect(again.tree(B)).toEqual({ open: false, width: 200 });
		expect(again.refused).toBeUndefined();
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
		expect(sessions.refused).toMatch(/could not be read/u);
		expect(readdirSync(dir).some((name) => name.includes(".unreadable-"))).toBe(
			true,
		);
		sessions.set(A, "fresh");
		sessions.flush();
		expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
			version: 1,
			sessions: { [A]: "fresh" },
		});
	});
});

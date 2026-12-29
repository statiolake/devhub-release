/**
 * What is in each of DevHub's record files, `{ version, <name>: … }`: read
 * by the DevHub of tomorrow, and written by the one of yesterday.
 */

import { agentIdWritten } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { aLoginEntry } from "../secrets/logins.testKit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { AgentRecords } from "../agent/conversation/agentRecords.js";
import { EditorSessions } from "../editorHost/session.js";
import { ExtensionLock } from "../extensions/lock.js";
import { LoginBook } from "../secrets/logins.js";
import { SecretUsed } from "../secrets/secretUsed.js";
import { WebSessions } from "../web/webSessions.js";

const NOTES = {
	key: "notes",
	called: "",
	lost: "メモは空から始めます",
	id: agentIdWritten,
	written: (id: string) => id,
	decode: (value: unknown) => value,
};
const LOCKED = {
	repository: "alice/sample.devhub",
	tag: "v1.0.0",
	sha256: "0".repeat(64),
	installedAt: "2026-01-01T00:00:00Z",
};

/** Each file: written by its store, then read by it: what it gives back. */
const FILES: Record<
	string,
	{
		readonly write: (path: string, folder: string) => void;
		readonly read: (path: string, folder: string) => unknown;
		readonly holds: unknown;
		readonly gives: unknown;
	}
> = {
	"notes.json": {
		write: (path) => {
			AgentRecords.load(
				path,
				NOTES,
				() => new Set([anAgentId("a1")]),
			).records.set(anAgentId("a1"), {
				text: "x",
			});
		},
		read: (path) =>
			AgentRecords.load(
				path,
				NOTES,
				() => new Set([anAgentId("a1")]),
			).records.get(anAgentId("a1")),
		holds: { version: 1, notes: { a1: { text: "x" } } },
		gives: { text: "x" },
	},
	"logins.json": {
		write: (path) => {
			new LoginBook(path).add(
				aLoginEntry({
					ref: "devhub://local/example",
					origins: ["https://example.com"],
					user: "alice",
				}),
			);
		},
		read: (path) => new LoginBook(path).list().map((one) => one.user),
		holds: {
			version: 1,
			logins: [
				{
					ref: "devhub://local/example",
					origins: ["https://example.com"],
					user: "alice",
					hints: [],
				},
			],
		},
		gives: ["alice"],
	},
	"secret-uses.json": {
		write: (path) => {
			new SecretUsed(path, () => 5).used("devhub://local/example");
		},
		read: (path) => new SecretUsed(path).last("devhub://local/example"),
		holds: { version: 1, uses: { "devhub://local/example": 5 } },
		gives: 5,
	},
	"web-sessions.json": {
		write: (path) => {
			const sessions = new WebSessions(path, () => 5);
			sessions.redeem(sessions.mintCode().code);
		},
		read: (path) => new WebSessions(path, () => 5).list().length,
		holds: {
			version: 2,
			sessions: [
				{
					id: expect.any(String) as string,
					hash: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
					pageHash: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
					createdAt: 5,
					expiresAt: expect.any(Number) as number,
				},
			],
		},
		gives: 1,
	},
	"lock.json": {
		write: (path) => {
			new ExtensionLock(path).record(LOCKED);
		},
		read: (path) => new ExtensionLock(path).get(LOCKED.repository)?.tag,
		holds: { version: 1, extensions: [LOCKED] },
		gives: "v1.0.0",
	},
	"editor-sessions.json": {
		write: (_path, folder) => {
			const sessions = new EditorSessions(folder);
			sessions.set("local\n/w", "{}");
			sessions.flush();
		},
		read: (_path, folder) => new EditorSessions(folder).get("local\n/w"),
		holds: { version: 1, sessions: { "local\n/w": "{}" } },
		gives: "{}",
	},
};

describe("a record file of DevHub's", () => {
	it.each(Object.keys(FILES))("%s holds what it always has", (name) => {
		const { write, read, holds, gives } = FILES[name]!;
		const folder = makeTempDir("devhub-records-");
		const path = join(folder, name);
		write(path, folder);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(holds);
		expect(read(path, folder)).toEqual(gives);
		// However it is laid out.
		writeFileSync(path, JSON.stringify(JSON.parse(readFileSync(path, "utf8"))));
		expect(read(path, folder)).toEqual(gives);
	});

	it("web-sessions.json of the version before the page's secret is DevHub's, and signs nobody in", () => {
		const path = join(makeTempDir("devhub-records-"), "web-sessions.json");
		const before = JSON.stringify({
			version: 1,
			sessions: [
				{ id: "a", hash: "0".repeat(64), createdAt: 1, expiresAt: 9e15 },
			],
		});
		writeFileSync(path, before);
		const sessions = new WebSessions(path, () => 5);
		expect(sessions.list()).toEqual([]);
		expect(sessions.problem).toBeUndefined();
		expect(readFileSync(path, "utf8")).toBe(before);
	});
});

/**
 * An update taken back: each store finds its file written by a DevHub one
 * version on. It goes on without it, says so with what to do, and whatever is
 * changed meanwhile, the file is as the newer DevHub left it.
 */

import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { API_BILLING_RECORDS } from "../agent/claudeBilling.js";
import { ACCOUNT_RECORDS } from "../agent/claudeAccounts.js";
import {
	AgentRecords,
	type AgentRecordsKind,
} from "../agent/conversation/agentRecords.js";
import { HELD_RECORDS } from "../agent/conversation/heldMessages.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { Drafts, type DraftOwners } from "../drafts/drafts.js";
import { EditorHotExit, HOT_EXIT_DIRECTORY } from "../editorHost/hotExit.js";
import { EditorSessions } from "../editorHost/session.js";
import { ExtensionLock } from "../extensions/lock.js";
import { ExtensionStorage } from "../extensions/storage.js";
import { groupsOnDisk } from "../group/groupStore.js";
import { TASKS_FILE_VERSION } from "../../model/tasksStorage/current/file.js";
import { TOKEN_INDEX_VERSION } from "../../model/tokenIndex.js";
import { TASKS_FILE, TaskStore } from "../orchestrator/taskStore.js";
import { paneOwnersFile } from "../pane/owners.js";
import { LoginBook } from "../secrets/logins.js";
import { SecretUsed } from "../secrets/secretUsed.js";
import { startTokenUsage } from "../tokenUsage/tokenUsageWiring.js";
import { WebSessions } from "../web/webSessions.js";
import type { FileSaid } from "./fileSaid.js";
import { readFolderTrust, writeFolderTrust } from "./folderTrustFile.js";
import { JsonStateStore } from "./stateStore.js";
import { flushUnwrittenFiles } from "./unwrittenFiles.js";
import { WRITTEN } from "./written.testKit.js";

const made: string[] = [];
afterEach(() => {
	for (const directory of made.splice(0)) removeScratchDir(directory);
});

const EVERY = { has: () => true };
const NONE = { has: () => false };
const OWNERS: DraftOwners = {
	agents: () => EVERY,
	workspaces: () => EVERY,
	sessionOf: () => undefined,
	startedOn: () => new Map(),
	holds: () => false,
	places: () => new Map(),
};

/** Whatever the store says of its file, once it was started on it and changed. */
type Use = (
	path: string,
	directory: string,
) => FileSaid | undefined | Promise<FileSaid | undefined>;

/** Records of Agents, one of them changed and every other gone. */
const records =
	<T>(kind: AgentRecordsKind<T>, one: T): Use =>
	(path) => {
		const { records: kept, refused } = AgentRecords.load(
			path,
			kind,
			() => EVERY,
		);
		kept.set("agent", one);
		AgentRecords.load(path, kind, () => NONE);
		return refused;
	};

/** What a store that refuses to be used says of its file. */
async function refusal(ask: () => unknown): Promise<FileSaid> {
	try {
		await ask();
	} catch (error: unknown) {
		const { shown } = error as { readonly shown: string };
		return { summary: shown, detail: shown };
	}
	throw new Error("it was not refused");
}

const TASKS = "2026-12-22/orchestrator-tasks-troubles.json";
const TOKENS = "2026-12-22/token-usage-whole.json";
/** The next version, for a file that was written in an earlier one than today's. */
const NEXT: Readonly<Record<string, number>> = {
	[TASKS]: TASKS_FILE_VERSION + 1,
	[TOKENS]: TOKEN_INDEX_VERSION + 1,
};

const STORES: readonly (readonly [written: string, at: string, Use])[] = [
	[
		TASKS,
		TASKS_FILE,
		(_path, directory) => {
			const { store, refused } = TaskStore.load(directory);
			expect(store.lost && store.off !== undefined).toBe(true);
			expect(() => store.createTask({ title: "new" }, 1)).toThrow(
				"何も変えていません",
			);
			store.setReviewedAt(5);
			store.writeThrough();
			expect(store.foldersHeld().holds({ kind: "task", id: 1 as never })).toBe(
				true,
			);
			return refused;
		},
	],
	[
		"2026-12-22/folder-trust.json",
		"folder-trust.json",
		(path) => {
			const { remembered, refused } = readFolderTrust(path);
			expect(remembered.grants).toEqual([]);
			writeFolderTrust(path, remembered);
			return refused;
		},
	],
	[
		"2026-12-23/held-messages.json",
		"held-messages.json",
		records(HELD_RECORDS, []),
	],
	[
		"2026-12-23/claude-backend.json",
		"claude-backend.json",
		records(API_BILLING_RECORDS, {} as never),
	],
	[
		"2026-12-23/claude-accounts.json",
		"claude-accounts.json",
		records(ACCOUNT_RECORDS, {} as never),
	],
	[
		"2026-12-23/unsent.json",
		"unsent.json",
		(_path, directory) => {
			const picture = join(directory, "unsent-pictures", "a".repeat(64));
			mkdirSync(dirname(picture));
			writeFileSync(picture, "x");
			const { drafts, refused } = Drafts.load(directory, OWNERS);
			drafts.set({ kind: "agent", agentId: "another" }, "words");
			expect(existsSync(picture)).toBe(true);
			return refused[0];
		},
	],
	[
		"2026-12-23/session-meta.json",
		"session-meta.json",
		(path) => {
			const { index, refused } = SessionMetaFile.load(path);
			index.remember("claude", "s" as never, { description: "d" } as never, {
				name: "n",
				named: true,
			});
			return refused;
		},
	],
	[
		"2026-12-22/editor-sessions.json",
		"editor-sessions.json",
		(_path, directory) => {
			const sessions = new EditorSessions(directory);
			sessions.set("local\n/other", "{}");
			sessions.flush();
			return sessions.refused;
		},
	],
	[
		"2026-12-22/hot-exit-3.backup",
		"",
		(_path, directory) => {
			const backups = new EditorHotExit(directory);
			backups.discard("local\n/work/a", 1);
			backups.drop("local\n/work/a");
			return backups.refused[0];
		},
	],
	[
		"2026-12-23/pane-owners.json",
		"pane-owners.json",
		(path) => {
			const file = paneOwnersFile(path);
			file.value.clear();
			file.changedAtOnce();
			return file.refused;
		},
	],
	[
		"2026-12-22/secret-uses.json",
		"secret-uses.json",
		(path) => {
			const uses = new SecretUsed(path);
			uses.used("devhub://work/another");
			return uses.refused;
		},
	],
	[
		"2026-12-23/web-sessions.json",
		"web-sessions.json",
		(path) => {
			const sessions = new WebSessions(path);
			sessions.redeem(sessions.mintCode().code);
			return sessions.problem;
		},
	],
	[
		TOKENS,
		"token-usage.json",
		async (_path, directory) => {
			const said: FileSaid[] = [];
			const usage = startTokenUsage({
				userDataPath: directory,
				profiles: () => [],
				machines: () => [],
				agents: () => [],
				sessionOf: () => Promise.resolve(undefined),
				context: () => ({}) as never,
				fileSaid: (one) => said.push(one),
			});
			usage.apiBilledCost(0, 1, {
				billed: () => false,
				asides: () => [],
			});
			await usage.spendRead();
			await usage.save();
			return said[0];
		},
	],
	[
		"2026-12-22/logins.json",
		"logins.json",
		(path) => refusal(() => new LoginBook(path).list()),
	],
	[
		"2026-12-22/extensions-lock.json",
		"lock.json",
		(path) => refusal(() => new ExtensionLock(path)),
	],
	[
		"2026-12-22/extension-storage.json",
		"alice__sample.json",
		(_path, directory) =>
			refusal(() =>
				new ExtensionStorage(directory).set(
					"alice/sample",
					undefined,
					"theme",
					"x",
				),
			),
	],
];

/** `text` as a DevHub one version on writes it: every version in it is one more, or `next`. */
const nextVersion = (text: string, next?: number): string =>
	text.replace(
		/(\\?"(?:schema_)?version\\?":\s*)(\d+)/gu,
		(_all, key: string, version: string) =>
			`${key}${String(next ?? +version + 1)}`,
	);

function placed(at: string, text: string) {
	const directory = makeScratchDir("newer");
	made.push(directory);
	chmodSync(directory, 0o700);
	const path = join(directory, at === "" ? hotExitPlace(text) : at);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, { mode: 0o600 });
	return { directory, path };
}

function hotExitPlace(text: string): string {
	const { key, number } = JSON.parse(text.split("\n")[0] ?? "") as {
		key: string;
		number: number;
	};
	const folder = createHash("sha256").update(key).digest("hex").slice(0, 32);
	return join(HOT_EXIT_DIRECTORY, folder, `${String(number)}.backup`);
}

describe("a file of a newer DevHub", () => {
	it.each(STORES)("%s is left as it is, and said", async (written, at, use) => {
		const today = readFileSync(join(WRITTEN, written), "utf8");
		const text = nextVersion(today, NEXT[written]);
		expect(text).not.toBe(today);
		const { directory, path } = placed(at, text);
		const said = await use(path, directory);
		flushUnwrittenFiles();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(said?.summary).toContain("新しい DevHub が書いた");
		expect(said?.detail).toContain("更新");
		expect(readFileSync(path, "utf8")).toBe(text);
		expect(
			readdirSync(directory, { recursive: true, encoding: "utf8" }).filter(
				(name) => name.includes(".corrupt") || name.includes(".migrated"),
			),
		).toEqual([]);
	});

	it("keeps the logs of the groups with them", () => {
		const { directory, path } = placed(
			"groups.json",
			JSON.stringify({ version: 2, groups: {} }),
		);
		const log = join(directory, "groups", "w1.jsonl");
		mkdirSync(dirname(log));
		writeFileSync(log, "{}\n");
		const store = groupsOnDisk(directory, () => new Set(["w1"]), {
			set: () => true,
		});
		const { refused } = store.load();
		expect(refused[0]?.summary).toContain("新しい DevHub が書いた");
		store.append("w1", [{} as never]);
		store.save("w1", undefined);
		expect(readFileSync(log, "utf8")).toBe("{}\n");
		expect(readFileSync(path, "utf8")).toContain('"version":2');
	});

	it("ends the start where it is state.json", async () => {
		const text = nextVersion(
			nextVersion(
				readFileSync(join(WRITTEN, "2026-12-22/state-whole.json"), "utf8"),
			).replace(/"schema_version":\s*\d+/u, '"schema_version": 23'),
		);
		const { path } = placed("state.json", text);
		await expect(new JsonStateStore(path).loadState()).rejects.toThrow(
			"STATE_NEWER_VERSION",
		);
		expect(readFileSync(path, "utf8")).toBe(text);
	});
});

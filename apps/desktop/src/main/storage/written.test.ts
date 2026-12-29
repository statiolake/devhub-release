/**
 * Files as earlier DevHubs wrote them (`test/fixtures/written`), read by
 * today's readers: nothing in one is refused, and nothing it says is left
 * unread but what is named here.
 */

import type { SessionKey } from "../../model/tokenRequest.js";
import { type NodeRef, nodeText } from "../../model/plan.js";
import type { Condition } from "../../model/condition.js";
import { subjectKey, type Subject } from "../../model/subject.js";
import { conditionJson } from "../../model/tasksStorage/current/condition.js";
import { gitHubItemUrl } from "../../model/github.js";
import type { GitHubItem } from "../../model/github.js";
import { nothingLeftOut } from "./jsonFile.testKit.js";
import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { readArchive } from "../../model/tasksStorage/archive.js";
import { readTasksFile } from "../../model/tasksStorage/read.js";
import { readStored } from "../../model/editorSessionFile.js";
import { ACCOUNT_RECORDS } from "../agent/claudeAccounts.js";
import { API_BILLING_RECORDS, type ApiPeriod } from "../agent/claudeBilling.js";
import {
	AgentRecords,
	type AgentRecordsKind,
} from "../agent/conversation/agentRecords.js";
import { HELD_RECORDS } from "../agent/conversation/heldMessages.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { BrowserFile } from "../browser/browserFile.js";
import { Drafts, type DraftOwners } from "../drafts/drafts.js";
import { EditorHotExit } from "../editorHost/hotExit.js";
import { EditorSessions } from "../editorHost/session.js";
import { ExtensionLock } from "../extensions/lock.js";
import { ExtensionStorage } from "../extensions/storage.js";
import { PackageLock } from "../languageServers/lock.js";
import { ownerText, paneOwnersFile } from "../pane/owners.js";
import { TerminalPlaces } from "../pane/terminalPlaces.js";
import { LoginBook } from "../secrets/logins.js";
import { SecretUsed } from "../secrets/secretUsed.js";
import { PassphraseBook } from "../secrets/ssh/passphrases.js";
import { billingIn } from "../shell/agentBilling.testKit.js";
import { CommandLineHistory } from "../shell/commandLineHistoryFile.js";
import { mainWindowPlace } from "../shell/mainWindowPlace.js";
import { noticesInto } from "../shell/notices.testKit.js";
import { takeQueuedInjections } from "../shell/queuedInjections.js";
import { SaidNotices } from "../shell/saidNotices.js";
import { importAsides, importIndex } from "../tokenUsage/importEarlier.js";
import { UsageStore } from "../tokenUsage/usageStore.js";
import { WebSessions } from "../web/webSessions.js";
import { readFolderTrust } from "./folderTrustFile.js";
import { JsonStateStore } from "./stateStore.js";
import { hotExitPlace, WRITTEN } from "./written.testKit.js";
import { sha256Hex } from "../../model/sha256.js";
import { fakeOf, unasked } from "../../model/fake.testKit.js";
import type { AppModel } from "../../model/appModel.js";
import type { BoardNotice } from "../shell/noticeBoard.js";

/** The display the window was on is there still. */
vi.mock("../electron.js", () => ({
	electron: {
		screen: {
			getDisplayNearestPoint: () => ({
				workArea: { x: 0, y: 25, width: 1440, height: 875 },
			}),
		},
	},
}));

/** The conversations among them are `writtenConversation.test.ts`'s. */
const isConversation = (file: string) => file.includes("/conversation-");
const FILES = readdirSync(WRITTEN, { recursive: true, encoding: "utf8" })
	.filter((file) => /^\d.*\..*/u.test(file))
	.sort();

const made: string[] = [];
afterEach(() => {
	for (const directory of made.splice(0)) removeScratchDir(directory);
});

const EVERY = { has: () => true };
const OWNERS: DraftOwners = {
	agents: () => EVERY,
	workspaces: () => EVERY,
	sessionOf: () => undefined,
	startedOn: () => new Map(),
	holds: () => false,
	places: () => new Map(),
};

interface Read {
	/** What the reader says it could not take. */
	readonly refused: unknown;
	readonly value: unknown;
}
/** A file at `path`, of what `name` is in `directory`, as today's DevHub reads it. */
type Reader = (path: string, directory: string) => Read | Promise<Read>;

const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

/** By what the file's name begins with: where it is in its folder, and its reader. */
const READERS: readonly (readonly [name: string, at: string, Reader])[] = [
	[
		"state-",
		"state.json",
		async (path) => {
			const { metadata, ...value } = await new JsonStateStore(path).loadState();
			const { mended, setAside, corruptionDetail } = metadata;
			return {
				refused: mended ?? corruptionDetail ?? setAside[0],
				value,
			};
		},
	],
	[
		"orchestrator-tasks-",
		"orchestrator-tasks.json",
		(path) => ({
			refused: undefined,
			value: readTasksFile(json(path), 9e12).file,
		}),
	],
	[
		"orchestrator-archive",
		"orchestrator-archive.jsonl",
		(path) => {
			const { records, unread } = readArchive(readFileSync(path, "utf8"));
			return { refused: unread || undefined, value: [...records.values()] };
		},
	],
	[
		"held-messages",
		"held-messages.json",
		(path) => agentRecords(path, HELD_RECORDS),
	],
	[
		"injections",
		"injections.json",
		(path, directory) => {
			const { records: held } = AgentRecords.load(
				join(directory, "held-messages.json"),
				HELD_RECORDS,
				() => EVERY,
			);
			const said: BoardNotice[] = [];
			takeQueuedInjections({
				path,
				held,
				accounted: () => EVERY,
				model: () => fakeOf<AppModel>("AppModel", { agent: () => undefined }),
				notices: noticesInto(said),
				agentCalled: (agent) => agent,
			});
			return {
				refused: said[0],
				value: held.ids().map((agent) => held.get(agent)),
			};
		},
	],
	[
		"unsent",
		"unsent.json",
		(path, directory) => {
			const { refused } = Drafts.load(directory, OWNERS);
			return { refused: refused[0], value: json(path) };
		},
	],
	[
		"session-meta",
		"session-meta.json",
		(path) => {
			const { index, refused, mended } = SessionMetaFile.load(path);
			return { refused: refused ?? mended, value: index.records };
		},
	],
	[
		"folder-trust",
		"folder-trust.json",
		(path) => {
			const { remembered, refused, dropped } = readFolderTrust(path);
			return { refused: refused ?? dropped[0], value: remembered };
		},
	],
	[
		"logins",
		"logins.json",
		(path) => ({ refused: undefined, value: new LoginBook(path).list() }),
	],
	[
		"ssh-passphrases",
		"ssh-passphrases.json",
		(path) => ({
			refused: undefined,
			value: new PassphraseBook(path, unasked("SecretStore")).list(),
		}),
	],
	[
		"secret-uses",
		"secret-uses.json",
		(path) => {
			const uses = new SecretUsed(path);
			const ref = "devhub://work/openai-api-key";
			return { refused: uses.refused, value: { [ref]: uses.last(ref) } };
		},
	],
	[
		"web-sessions",
		"web-sessions.json",
		(path) => {
			const sessions = new WebSessions(path, () => 1);
			return { refused: sessions.problem, value: sessions.list() };
		},
	],
	[
		"browser",
		"browser.json",
		(_path, directory) => {
			const file = new BrowserFile(directory);
			return { refused: file.refused, value: file.tabs(aWorkspaceId("w3")) };
		},
	],
	[
		"terminal-places",
		"terminal-places.json",
		(path) => {
			const places = new TerminalPlaces(path);
			return {
				refused: places.refused,
				value: ["r1", "r2"].map((pane) => places.of(aPageId(pane))),
			};
		},
	],
	[
		"window",
		"devhub/window.json",
		(_path, directory) => {
			const { place, refused } = mainWindowPlace(directory);
			return { refused, value: place.opening() };
		},
	],
	[
		"command-line-history",
		"command-line-history.json",
		(_path, directory) => {
			const history = new CommandLineHistory(directory);
			return { refused: history.refused, value: [...history.lines] };
		},
	],
	[
		"said-notices",
		"said-notices.json",
		async (path, directory) => {
			const said = new SaidNotices(directory);
			// What it holds is told by what it writes with one more.
			said.keep("another", "state");
			await vi.waitFor(() => {
				expect(json(path)).toHaveProperty("another");
			});
			return { refused: said.refused, value: json(path) };
		},
	],
	[
		"editor-sessions",
		"editor-sessions.json",
		(_path, directory) => {
			const sessions = new EditorSessions(directory);
			return {
				refused: sessions.refused,
				value: readStored(sessions.get("local\n/work")),
			};
		},
	],
	[
		"hot-exit-",
		"",
		(_path, directory) => {
			const backups = new EditorHotExit(directory);
			return {
				refused: backups.refused[0],
				value: backups.get("local\n/work/a"),
			};
		},
	],
	[
		"extensions-lock",
		"lock.json",
		(path) => ({ refused: undefined, value: new ExtensionLock(path).list() }),
	],
	[
		"language-servers-lock",
		"lock.json",
		(path) => ({
			refused: undefined,
			value: new PackageLock(path).get("typescript-language-server"),
		}),
	],
	[
		"token-usage",
		"token-usage.json",
		async (path) => {
			const store = UsageStore.in();
			const read = json(path) as object;
			// One of the two is the index alone.
			const file = "index" in read ? read : { index: read };
			await importIndex(store, file, () => false, nothingLeftOut);
			return { refused: undefined, value: asIndexed(store, file) };
		},
	],
	[
		"pane-owners",
		"pane-owners.json",
		(path) => {
			const file = paneOwnersFile(path);
			return {
				refused: file.refused,
				value: Object.fromEntries(
					[...file.value].map(([pane, { owner, granted, ...rest }]) => [
						pane,
						{
							...rest,
							...(owner === undefined ? {} : { owner: ownerText(owner) }),
							...(granted === undefined
								? {}
								: { granted: granted.map(ownerText) }),
						},
					]),
				),
			};
		},
	],
	[
		"claude-backend",
		"claude-backend.json",
		(path) => agentRecords(path, API_BILLING_RECORDS),
	],
	[
		"claude-accounts",
		"claude-accounts.json",
		(path) => agentRecords(path, ACCOUNT_RECORDS),
	],
	[
		"api-periods",
		"api-periods.json",
		(path, directory) => {
			const { billing, said } = billingIn(directory, {});
			// A period is told by what it bills: from its start to its end, and
			// no later.
			const billed = (json(path) as readonly ApiPeriod[]).filter(
				({ session, from, to }) => {
					const on = (at: number) =>
						session !== undefined &&
						billing.apiFallback.billedAt(session.machine, session.id, at);
					return (
						on(from) && on(to ?? 9e12) && (to === undefined || !on(to + 1))
					);
				},
			);
			return { refused: said[0], value: billed };
		},
	],
	[
		"api-asides",
		"api-asides.json",
		async (path) => {
			const store = UsageStore.in();
			await importAsides(store, json(path), nothingLeftOut);
			return {
				refused: undefined,
				value: [...store.requests(0, 9e15, "api")],
			};
		},
	],
	[
		"extension-storage",
		"alice__sample.json",
		async (_path, directory) => {
			const storage = new ExtensionStorage(directory);
			const of = (workspace: string | undefined, key: string) =>
				storage.get("alice/sample", workspace, key);
			return {
				refused: undefined,
				value: {
					theme: await of(undefined, "theme"),
					last: await of("local\u0000/work/a", "last"),
				},
			};
		},
	],
];

/** The records of Agents at `path`, by Agent. */
function agentRecords<T>(path: string, kind: AgentRecordsKind<T>): Read {
	const { records, refused } = AgentRecords.load(path, kind, () => EVERY);
	return {
		refused,
		value: Object.fromEntries(
			records.ids().map((agent) => [agent, records.get(agent)]),
		),
	};
}

/**
 * What a reader leaves unread of its files, or of one file, and why: each by its
 * key and the one it is under (`*`: an Agent).
 */
const LEFT: Readonly<Record<string, readonly string[]>> = {
	"state-": [
		// The folder as it was picked: a Workspace is where it is.
		"workspaces.selected_path",
		// How an Agent was as DevHub ended is no reading of how it is now.
		"agents.status",
		"agents.runtime_health",
		"agents.provider_mapping",
		"control_state.kind",
		"control_state.diagnostic",
		// A name is a person's when it is there (`migrateToVersion23`).
		"agents.named",
		"agents.temporary_name",
		// A change of socket that was interrupted: the sessions are on the one
		// it left, which is what is read.
		"transition.kind",
		"transition.old_socket_name",
		"transition.requested_socket_name",
		"transition.target_preflight",
		"required.kind",
		"required.session_name",
		"session.kind",
		"session.session_name",
		"sessions.status",
	],
	"orchestrator-tasks-": [
		// Who raised a bug, in the words there were: `rule` is DevHub, `agent` whose task it is.
		"troubles.origin",
		// The bug a draft waited for is found by its task.
		"held.trouble",
	],
	// It was being sent: it waits, said to have been sent maybe.
	// One whose sending failed for now waits like any other.
	"held-messages": ["*.writing", "*.refused"],
	// The version of the session itself.
	"editor-sessions": ["local\n/work.version"],
	injections: ["*.sending", "*.pictures"],
	// Made of the server again.
	"folder-trust": ["servers.key"],
	"web-sessions": ["sessions.hash", "sessions.pageHash"],
	// Sessions with no secret their page keeps: each phone signs in once more.
	"2026-12-22/web-sessions.json": [
		"sessions.id",
		"sessions.createdAt",
		"sessions.expiresAt",
	],
	// The display it was on, and whether it filled it: asked of a window.
	window: ["area.x", "area.y", "area.width", "area.height", ".fills"],
	// Each transcript that is still there is read again from its start; who
	// says a request besides its first only decides who paid (`billed`).
	"token-usage": [
		"files.session",
		"files.path",
		"files.offset",
		"files.size",
		"files.mtimeMs",
		"files.copies",
		"state.session",
		"state.model",
		"index.version",
		"owners.at",
	],
	"hot-exit-": [".key", ".length", ".savedAt"],
};

/** What `store` holds of the index `file`, in that file's form. */
function asIndexed(store: UsageStore, file: unknown): unknown {
	const { owners = [] } = file as { owners?: readonly [string, unknown][] };
	return {
		owners: owners.map(([name]) => {
			const [machine, cli, session] = name.split("\u0000") as [
				SessionKey["machine"],
				SessionKey["cli"],
				SessionKey["session"],
			];
			return [name, store.ownerOf({ machine, cli, session })];
		}),
		files: [...store.requests(0, 9e15)].map((one) => ({
			machine: one.machine,
			cli: one.cli,
			session: one.session,
			subagent: one.subagent,
			subagentLabel: one.subagentLabel,
			state: { cwd: one.cwd },
			records: [
				{
					k: one.key,
					t: one.at,
					m: one.model,
					c: Object.values(one.counts),
					f: one.fast === true ? 1 : undefined,
					s: one.subagent,
				},
			],
		})),
	};
}

/** What a file keeps under one name and the model has under another. */
const CALLED: Readonly<Record<string, string>> = {
	// A task's member (`tasksStorage/current/task.ts`).
	"tasks.primary": "member",
	// A closed task's end (`model/archive.ts`).
	".how": "what",
};

const isItem = (value: object): value is GitHubItem =>
	"owner" in value && "repository" in value && "number" in value;

const isSubject = (value: object): value is Subject =>
	"kind" in value &&
	(("id" in value && Object.keys(value).length === 2) ||
		("key" in value && Object.keys(value).length === 2) ||
		(value.kind === "devhub" && Object.keys(value).length === 1));

/** The end of an edge of the plan: a task or a gate. */
const isEnd = (value: object, under: string): value is NodeRef =>
	under === "edges" && "kind" in value && "id" in value;

/**
 * What `value` says: each with its key, and that key under which. Text that is
 * JSON, by what it says; a reference to a secret, by its text, an Issue or a
 * pull request, by its page, and a condition's subject and marks and an edge's
 * ends, by their text, as a file has them.
 */
function said(
	value: unknown,
	key = "",
	under = "",
): readonly { readonly at: string; readonly says: string }[] {
	if (Array.isArray(value))
		return value.flatMap((one) => said(one, key, under));
	if (typeof value === "object" && value !== null)
		return isEnd(value, under)
			? said(nodeText(value), key, under)
			: isSubject(value)
				? said(subjectKey(value), key, under)
				: "kind" in value && "marks" in value && typeof value.marks !== "string"
					? said(conditionJson(value as Condition), key, under)
					: "scheme" in value && "uri" in value
						? said(value.uri, key, under)
						: isItem(value)
							? said(gitHubItemUrl(value), key, under)
							: Object.entries(value).flatMap(([next, one]) =>
									said(one, next, key),
								);
	if (typeof value === "string" && value.startsWith("{"))
		return said(JSON.parse(value), key, under);
	return value === undefined
		? []
		: [{ at: `${under}.${key}`, says: `${key}: ${String(value)}` }];
}

describe("what an earlier DevHub wrote", () => {
	it("is as it wrote it: no file of it was edited, and none is missing", () => {
		const sums = FILES.map((file) => {
			const bytes = readFileSync(join(WRITTEN, file));
			return `${sha256Hex(bytes)}  ${file}\n`;
		});
		expect(sums.join("")).toBe(
			readFileSync(join(WRITTEN, "SHA256SUMS"), "utf8"),
		);
	});

	it.each(FILES.filter((file) => !isConversation(file)))(
		"%s is read whole",
		async (file) => {
			const name = file.split("/").at(-1) ?? "";
			const reader = READERS.find(([begins]) => name.startsWith(begins));
			if (reader === undefined) throw new Error(`nothing reads ${file}`);
			const directory = makeScratchDir("written");
			made.push(directory);
			chmodSync(directory, 0o700);
			const text = readFileSync(join(WRITTEN, file), "utf8");
			const at = reader[1] === "" ? hotExitPlace(text) : reader[1];
			const path = join(directory, at);
			mkdirSync(dirname(path), { recursive: true });
			copyFileSync(join(WRITTEN, file), path);
			chmodSync(path, 0o600);

			const { refused, value } = await reader[2](path, directory);
			expect(refused).toBeUndefined();
			const read = new Set(said(value).map((one) => one.says));
			const lines = name.endsWith(".json")
				? [text]
				: text.split("\n").filter((line) => line.startsWith("{"));
			const left = lines
				.flatMap((line) => said(JSON.parse(line)))
				.filter(
					({ at, says }) =>
						!read.has(says) &&
						!read.has(says.replace(/^\w+/u, (key) => CALLED[at] ?? key)) &&
						!/^\.(schema_)?version$/u.test(at),
				)
				.filter(
					({ at }) =>
						![...(LEFT[reader[0]] ?? []), ...(LEFT[file] ?? [])].includes(
							at.replace(/^[0-9a-f-]{36}\./u, "*."),
						),
				);
			expect(left).toEqual([]);
		},
	);
});

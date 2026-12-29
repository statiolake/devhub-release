import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentIdWritten } from "../../model/ids.js";
import { anAgentId, aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { ACCOUNT_RECORDS } from "../agent/claudeAccounts.js";
import {
	AgentRecords,
	type AgentRecordsKind,
} from "../agent/conversation/agentRecords.js";
import { API_BILLING_RECORDS } from "../agent/claudeBilling.js";
import { HELD_RECORDS } from "../agent/conversation/heldMessages.js";
import { BrowserFile } from "../browser/browserFile.js";
import { EditorSessions, sessionKey } from "../editorHost/session.js";
import { paneOwnersFile } from "../pane/owners.js";
import { TerminalPlaces } from "../pane/terminalPlaces.js";
import { SecretUsed } from "../secrets/secretUsed.js";
import { CommandLineHistory } from "../shell/commandLineHistoryFile.js";
import { SaidNotices } from "../shell/saidNotices.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { sha256Hex } from "../../model/sha256.js";
import { WebSessions } from "../web/webSessions.js";
import type { FileSaid } from "./fileSaid.js";
import { STATE_FILES, USER_DATA_FILES } from "./recordFiles.js";
import { flushUnwrittenFiles } from "./unwrittenFiles.js";

interface Read {
	readonly refused: FileSaid | undefined;
	/** What is left of the good record. */
	readonly good: unknown;
}

const agents =
	<T>(kind: AgentRecordsKind<T>) =>
	(path: string): Read => {
		const { records, refused } = AgentRecords.load(
			path,
			kind,
			() => new Set([anAgentId("a1"), anAgentId("a2")]),
		);
		return { refused, good: records.get(anAgentId("a1")) };
	};

const HELD = { id: "held:1", text: "do it", images: [] };

/** Each file, with one record that reads and one that does not. */
const FILES: Readonly<
	Record<
		string,
		{
			readonly name?: string;
			readonly holds: unknown;
			readonly read: (path: string, folder: string) => Read;
			readonly good: unknown;
			/** Of what the person is told. */
			readonly said: string;
		}
	>
> = {
	"terminal places": {
		holds: { r1: { cwd: "/work" }, "r 2": { cwd: "/other" } },
		read: (path) => {
			const places = new TerminalPlaces(path);
			return { refused: places.refused, good: places.of(aPageId("r1")) };
		},
		good: { cwd: "/work" },
		said: "ターミナル r 2 の場所",
	},
	"pane owners": {
		holds: {
			version: 1,
			panes: { r1: { workspaceId: "w1" }, r2: { owner: "agent:a1" } },
		},
		read: (path) => {
			const file = paneOwnersFile(path);
			return { refused: file.refused, good: file.value.get(aPageId("r1")) };
		},
		good: { workspaceId: "w1" },
		said: "ペーン r2 の記録",
	},
	"held messages, one Agent's": {
		holds: { version: 1, held: { a1: [HELD], a2: "words" } },
		read: (path) => {
			const read = agents(HELD_RECORDS)(path);
			return { ...read, good: (read.good as unknown[]).length };
		},
		good: 1,
		said: "エージェントに送るために預かっていたメッセージ（a2）",
	},
	"held messages, one of an Agent's": {
		holds: { version: 1, held: { a1: [{ id: 3 }, HELD] } },
		read: (path) => {
			const read = agents(HELD_RECORDS)(path);
			return {
				...read,
				good: (read.good as { text: string }[]).map(({ text }) => text),
			};
		},
		good: ["do it"],
		said: "エージェント a1 に送るために預かっていた 1 件目のメッセージ",
	},
	"Agents on the API": {
		holds: { version: 1, api: { a1: { since: 1 }, "a 2": { since: 1 } } },
		read: agents(API_BILLING_RECORDS),
		good: { since: 1 },
		said: "API に切り替えたエージェントの記録（a 2）",
	},
	"Agents' accounts": {
		holds: {
			version: 1,
			account: { a1: { account: "work", since: 1 }, a2: { account: 2 } },
		},
		read: (path) => {
			const read = agents(ACCOUNT_RECORDS)(path);
			return { ...read, good: (read.good as { account: string }).account };
		},
		good: "work",
		said: "エージェントのアカウントの記録（a2）",
	},
	"notices said": {
		name: USER_DATA_FILES.saidNotices,
		holds: { one: sha256Hex("state"), two: 2 },
		read: (_path, folder) => {
			const said = new SaidNotices(folder);
			return { refused: said.refused, good: said.holds("one", "state") };
		},
		good: true,
		said: "前に伝えた通知（two）",
	},
	"the Editor's sessions": {
		name: STATE_FILES.editorSessions,
		holds: {
			version: 1,
			sessions: {
				[sessionKey({ machine: THIS_MACHINE, root: "/work" })]: "{}",
				[sessionKey({ machine: THIS_MACHINE, root: "/other" })]: 3,
			},
		},
		read: (_path, folder) => {
			const sessions = new EditorSessions(folder);
			return {
				refused: sessions.refused,
				good: sessions.get(
					sessionKey({ machine: THIS_MACHINE, root: "/work" }),
				),
			};
		},
		good: "{}",
		said: "/other で Editor に開いていたファイル",
	},
	"uses of secrets": {
		holds: {
			version: 1,
			uses: { "devhub://a": 5, "devhub://b": "yesterday" },
		},
		read: (path) => {
			const used = new SecretUsed(path);
			return { refused: used.refused, good: used.last("devhub://a") };
		},
		good: 5,
		said: "devhub://b を最後に使った日時",
	},
	"command lines": {
		name: USER_DATA_FILES.commandLineHistory,
		holds: ["one", 2, "three"],
		read: (_path, folder) => {
			const history = new CommandLineHistory(folder);
			return { refused: history.refused, good: history.lines };
		},
		good: ["one", "three"],
		said: "2 番目のコマンドライン",
	},
	"sign-ins of phones": {
		holds: {
			version: 2,
			sessions: [
				{
					id: "0123456789ab",
					name: "phone",
					hash: sha256Hex("cookie"),
					pageHash: sha256Hex("page"),
					createdAt: 1,
					expiresAt: 9e15,
				},
				{ id: "abcdef012345" },
			],
		},
		read: (path) => {
			const sessions = new WebSessions(path);
			return {
				refused: sessions.problem,
				good: (
					JSON.parse(readFileSync(path, "utf8")) as { sessions: unknown[] }
				).sessions.length,
			};
		},
		good: 1,
		said: "2 台目のスマートフォンのサインイン",
	},
	"the browser's permissions": {
		name: STATE_FILES.browser,
		holds: {
			permissions: { "https://a.example": { geolocation: true }, b: 1 },
		},
		read: (_path, folder) => {
			const file = new BrowserFile(folder);
			return {
				refused: file.refused,
				good: file.permission("https://a.example", "geolocation"),
			};
		},
		good: true,
		said: "b の許可",
	},
	"the browser's tabs": {
		name: STATE_FILES.browser,
		holds: {
			tabs: {
				w1: { urls: ["https://a.example/"], ids: [4], front: 0 },
				w2: { urls: "none" },
			},
		},
		read: (_path, folder) => {
			const file = new BrowserFile(folder);
			return {
				refused: file.refused,
				good: file.tabs(aWorkspaceId("w1"))?.ids,
			};
		},
		good: [4],
		said: "ワークスペース w2 の残したタブ",
	},
};

describe("one record of a file that does not read", () => {
	it.each(Object.entries(FILES))(
		"costs itself alone and is said once: %s",
		(_what, { name = "record.json", holds, read, good, said }) => {
			const folder = makeTempDir("devhub-one-bad-");
			const path = join(folder, name);
			const text = JSON.stringify(holds);
			writeFileSync(path, text);
			const first = read(path, folder);
			flushUnwrittenFiles();
			expect(first.good).toEqual(good);
			expect(first.refused?.summary).toBe(
				`DevHub の記録 ${name} のうち 1 件を読めませんでした。`,
			);
			expect(first.refused?.detail).toContain(`読めなかったもの: ${said}。`);
			expect(first.refused?.technical).toContain(`${path}: ${said}: `);
			expect(readFileSync(`${path}.corrupt`, "utf8")).toBe(text);
			const next = read(path, folder);
			flushUnwrittenFiles();
			expect(next).toEqual({ refused: undefined, good });
			expect(existsSync(`${path}.corrupt.1`)).toBe(false);
		},
	);

	it("is no Agent's to be a record of, whatever its value", () => {
		expect(agentIdWritten("a 2")).toBeUndefined();
	});
});

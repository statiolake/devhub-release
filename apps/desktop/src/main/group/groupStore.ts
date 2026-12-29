/**
 * Where the Workspaces' group chats are kept across a restart of DevHub
 * (`docs/group-chat.md`, rule 10), beside `state.json`:
 *
 * - `groups.json`: each Workspace's group but its log — the members (their
 *   handles and cursors), the round, the queue, what is held, the turn in
 *   flight and the budget the control is at — written whole on every
 *   change (`AgentRecords`, keyed by Workspace), a file that does not read
 *   moved to `.corrupt` and said, with every log beside it (as they are where
 *   it is not there at all), a Workspace gone pruned. A group that does not read costs itself and its log.
 * - `groups/<workspace>.jsonl`: its log, one entry a line, appended to; put
 *   back whole only when Agents put together are taken apart again before
 *   anything was said (`GroupService.joinTogether`).
 *
 * What the person was writing to each and has not sent is a draft
 * (`drafts/drafts.ts`), apart from the group: writing changes nothing of it (a
 * group just made can still be taken back), and what is not sent is no Agent's
 * to read. It ends with its group.
 *
 * Both are on disk when a call returns: a member's cursor in the one is a
 * line of the other.
 */

import { isWhole } from "../../model/wholeNumber.js";
import { isRecord } from "../../model/record.js";
import { AGENT_PROFILE_KINDS } from "../../model/agentProfile.js";
import {
	checked,
	detailOf,
	listOf,
	memberOf,
	number,
	optional,
	readAs,
	record,
	StateError,
	tagged,
	text,
	yesOrNo,
	type Read,
} from "../../model/stateReading.js";
import {
	workspaceIdWritten,
	agentIdWritten,
	isWorkspaceId,
	type WorkspaceId,
} from "../../model/ids.js";
import { type FileSaid, goneFile, unreadFile } from "../storage/fileSaid.js";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	AgentRecords,
	RecordRefused,
	type AgentRecordsKind,
	type KeptIds,
} from "../agent/conversation/agentRecords.js";
import type { Drafts } from "../drafts/drafts.js";
import {
	whyUnread,
	appendPrivate,
	goneOnWithoutSome,
	setAside,
	type RecordLeftOut,
	CORRUPT,
} from "../storage/jsonFile.js";
import {
	leaveAsItIs,
	removeFile,
	writeFileAtomic,
} from "../../model/atomicFile.js";
import {
	type GroupEntry,
	type GroupState,
	FLOOR_STAGES,
} from "../../model/group.js";
import { STATE_FILES, STATE_FOLDERS } from "../storage/recordFiles.js";

/** A group as `groups.json` keeps it: everything but its log. */
export type GroupRecord = Omit<GroupState, "log">;

/** What the service keeps its groups in. */
export interface GroupStore {
	/** Every group kept, with its log; `refused`: what could not be read, for the person. */
	load(): {
		readonly groups: ReadonlyMap<WorkspaceId, GroupState>;
		readonly refused: readonly FileSaid[];
	};
	/** The group of `workspaceId` is now `state` (its log apart); undefined: none, and its draft goes too. */
	save(workspaceId: WorkspaceId, state: GroupState | undefined): void;
	/** These entries were added to its log. */
	append(workspaceId: WorkspaceId, entries: readonly GroupEntry[]): void;
	/** The group of `workspaceId` is again as it was: `state`, its log whole. */
	putBack(workspaceId: WorkspaceId, state: GroupState): void;
}

/** A store that keeps nothing across a restart: a test's. */
export function groupsInMemory(
	kept: Map<WorkspaceId, GroupState> = new Map(),
): GroupStore & { readonly kept: Map<WorkspaceId, GroupState> } {
	return {
		kept,
		load: () => ({ groups: new Map(kept), refused: [] }),
		save: (workspaceId, state) => {
			if (state === undefined) kept.delete(workspaceId);
			else kept.set(workspaceId, state);
		},
		append: () => {},
		putBack: (workspaceId, state) => {
			kept.set(workspaceId, state);
		},
	};
}

/** What a log's name ends in, after its Workspace's id. */
const LOG_END = ".jsonl";

/**
 * The files beside `state.json` in `folder`, for the Workspaces `open` says are
 * there. One `kept` keeps that is not open stays in the files, and is no group
 * of this run.
 */
export function groupsOnDisk(
	folder: string,
	open: () => ReadonlySet<WorkspaceId>,
	drafts: Pick<Drafts, "set">,
	kept: () => KeptIds<WorkspaceId> = open,
): GroupStore {
	const logs = join(folder, STATE_FOLDERS.groupLogs);
	const logOf = (workspaceId: WorkspaceId) =>
		join(logs, `${encodeURIComponent(workspaceId)}${LOG_END}`);
	let records: AgentRecords<GroupRecord, WorkspaceId> | undefined;
	const linesOf = (entries: readonly GroupEntry[]) =>
		entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
	const save: GroupStore["save"] = (workspaceId, state) => {
		if (records === undefined) throw new Error("the groups are not loaded");
		if (state === undefined) {
			records.set(workspaceId, undefined);
			removeFile(logOf(workspaceId));
			// Taken back by the person, its draft goes with it. Closed with its
			// Workspace, what was being written waits for that (`Drafts.follow`).
			if (open().has(workspaceId))
				drafts.set({ kind: "group", workspaceId }, "");
			return;
		}
		const { log: _log, ...kept } = state;
		records.set(workspaceId, kept);
	};
	return {
		load: () => {
			const refused: FileSaid[] = [];
			const at = join(folder, STATE_FILES.groups);
			const loaded = AgentRecords.load(at, GROUP_RECORDS, kept);
			records = loaded.records;
			if (loaded.refused !== undefined) refused.push(loaded.refused);
			const groups = new Map<WorkspaceId, GroupState>();
			const there = open();
			for (const workspaceId of records.ids()) {
				if (!there.has(workspaceId)) continue;
				const group = records.get(workspaceId)!;
				const path = logOf(workspaceId);
				let log: GroupEntry[] = [];
				if (existsSync(path)) {
					try {
						const read = readLog(readFileSync(path, "utf8"));
						log = read.log;
						if (read.left.length > 0) {
							refused.push(goneOnWithoutSome(path, read.left));
							writeFileAtomic(path, linesOf(log));
						}
					} catch (error: unknown) {
						if (!(error instanceof RecordRefused)) throw error;
						const aside = setAside(path);
						refused.push(
							unreadFile(
								path,
								whyUnread(path, error),
								aside,
								"そのワークスペースのグループは空から始めます",
							),
						);
						records.set(workspaceId, undefined);
						continue;
					}
				}
				groups.set(workspaceId, { ...group, log });
			}
			// A log whose group is gone (its Workspace closed) goes with it. With
			// a group unread, or no file at all, no log's is known to be: each
			// that no group read is of is set aside too, out of the way of the
			// group its Workspace starts next. A file by any other name is not
			// DevHub's to touch.
			let aside = false;
			if (existsSync(logs))
				for (const file of readdirSync(logs)) {
					if (!file.endsWith(LOG_END)) continue;
					const path = join(logs, file);
					const workspaceId = file.slice(0, -LOG_END.length);
					// A newer DevHub's groups stay as they are, and so do their logs.
					if (loaded.read === "newer") leaveAsItIs(path);
					else if (
						!isWorkspaceId(workspaceId) ||
						records.get(workspaceId) !== undefined
					)
						continue;
					else if (loaded.read === "unread") {
						setAside(path);
						aside = true;
					} else rmSync(path);
				}
			if (aside && loaded.refused === undefined)
				refused.push(goneFile(at, GROUP_RECORDS.lost));
			return { groups, refused };
		},
		save,
		append: (workspaceId, entries) => {
			if (entries.length === 0) return;
			appendPrivate(logOf(workspaceId), linesOf(entries));
		},
		putBack: (workspaceId, state) => {
			writeFileAtomic(logOf(workspaceId), linesOf(state.log));
			save(workspaceId, state);
		},
	};
}

const GROUP_RECORDS: AgentRecordsKind<GroupRecord, WorkspaceId> = {
	id: workspaceIdWritten,
	written: (id) => id,
	key: "groups",
	called: "ワークスペースのグループ",
	lost: `ワークスペースのグループは空から始めます（ログは groups フォルダに .${CORRUPT} を付けて残しています）`,
	decode: (value) => groupRecord("the group", value),
};

const agent = readAs(agentIdWritten, "an Agent's id");
const count = checked(number, (value) => isWhole(value, 0), "a whole number");

const why = tagged("kind", { person: { n: count }, ask: { by: text } });

/** A receipt is one run's: after a restart the turn is read off its conversation alone (rule 7). */
const groupRecord: Read<GroupRecord> = record({
	members: listOf(
		record({
			agentId: agent,
			handle: text,
			kind: memberOf(AGENT_PROFILE_KINDS),
			cursor: count,
			rulesIn: optional(text),
		}),
	),
	budget: count,
	round: record({ id: count, left: count }),
	queue: listOf(record({ agentId: agent, why })),
	held: listOf(record({ agentId: agent, by: text })),
	floor: optional(
		record({
			agentId: agent,
			why,
			round: count,
			upTo: count,
			stage: memberOf(FLOOR_STAGES),
			asked: listOf(record({ agentId: agent, held: yesOrNo })),
			since: count,
		}),
	),
});

/** What a line of a log says besides its place. */
const logEntry = tagged("kind", {
	person: { at: count, text, to: listOf(text), drawn: yesOrNo },
	said: { at: count, agentId: agent, handle: text, text, asked: listOf(text) },
	note: { at: count, text },
});

/**
 * A log's entries, and the lines that do not read. Entries are found by their
 * place, so a note stands in the place of each of those; a line that is not in
 * its own place refuses the log.
 */
function readLog(lines: string): {
	readonly log: GroupEntry[];
	readonly left: RecordLeftOut[];
} {
	const left: RecordLeftOut[] = [];
	const log: GroupEntry[] = [];
	for (const [index, line] of lines
		.split("\n")
		.filter((one) => one !== "")
		.entries()) {
		const n = index + 1;
		let value: unknown;
		try {
			value = JSON.parse(line);
			if (isRecord(value) && value["n"] !== undefined && value["n"] !== n)
				throw new LogOutOfOrder(
					`log entry ${String(n)} is numbered ${String(value["n"])}`,
				);
			log.push({ n, ...logEntry("the entry", value) });
		} catch (error: unknown) {
			if (!(error instanceof SyntaxError || error instanceof StateError))
				throw error;
			left.push({
				record: `${String(n)} 番目の発言`,
				why: error instanceof SyntaxError ? "it is not JSON" : detailOf(error),
			});
			log.push({
				n,
				at: log.at(-1)?.at ?? 0,
				kind: "note",
				text: "ここにあった発言は、記録を読めなかったため残っていません。",
			});
		}
	}
	return { log, left };
}

/** An entry that is not where its number says: what refers to entries by number cannot go on. */
class LogOutOfOrder extends RecordRefused {}

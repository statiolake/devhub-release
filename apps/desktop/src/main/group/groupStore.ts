/**
 * Where the Workspaces' group chats are kept across a restart of DevHub
 * (`docs/group-chat.md`, rule 10), beside `state.json`:
 *
 * - `groups.json`: each Workspace's group but its log — the members (their
 *   handles and cursors), the round, the queue, what is held, the turn in
 *   flight and the budget the control is at — written whole on every
 *   change (`AgentRecords`, keyed by Workspace), a file that does not read
 *   moved to `.corrupt` and said, with every log beside it, a Workspace gone
 *   pruned. A group that does not read costs itself and its log.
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

import { isWhole } from "../../model/jsonValue.js";
import { failureText } from "../../model/failure.js";
import { isRecord } from "../../model/record.js";
import {
	workspaceIdWritten,
	agentIdWritten,
	isWorkspaceId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import { type FileSaid, unreadFile } from "../storage/fileSaid.js";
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
} from "../storage/jsonFile.js";
import {
	isLeftAsItIs,
	leaveAsItIs,
	removeFile,
	writeFileAtomic,
} from "../../model/atomicFile.js";
import type {
	GroupDue,
	GroupEntry,
	GroupFloor,
	GroupHeld,
	GroupMember,
	GroupState,
	GroupWhy,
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
		join(logs, `${encodeURIComponent(workspaceId)}.jsonl`);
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
		const { log: _log, ...record } = state;
		records.set(workspaceId, record);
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
				const record = records.get(workspaceId)!;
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
				groups.set(workspaceId, { ...record, log });
			}
			// A log whose group is gone (its Workspace closed) goes with it. With
			// a group unread, no log's is known to be: each that no group read is
			// of is set aside too, out of the way of the group its Workspace starts
			// next. A file by any other name is not DevHub's to touch.
			if (existsSync(logs))
				for (const file of readdirSync(logs)) {
					if (!file.endsWith(".jsonl")) continue;
					const path = join(logs, file);
					const workspaceId = file.slice(0, -".jsonl".length);
					// A newer DevHub's groups stay as they are, and so do their logs.
					if (isLeftAsItIs(at)) leaveAsItIs(path);
					else if (
						!isWorkspaceId(workspaceId) ||
						records.get(workspaceId) !== undefined
					)
						continue;
					else if (loaded.refused !== undefined) setAside(path);
					else rmSync(path);
				}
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
	key: "groups",
	called: "ワークスペースのグループ",
	lost: "ワークスペースのグループは空から始めます（ログは groups フォルダに .corrupt を付けて残しています）",
	decode: (value, workspaceId) => decodeRecord(value, workspaceId),
};

function refuse(what: string): never {
	throw new RecordRefused(what);
}

function object(value: unknown, what: string): Record<string, unknown> {
	if (!isRecord(value)) refuse(`${what} is not an object`);
	return value as Record<string, unknown>;
}

function string(value: unknown, what: string): string {
	if (typeof value !== "string") refuse(`${what} is not a string`);
	return value;
}

/** An Agent's id, as DevHub wrote it. */
function agent(value: unknown, what: string): AgentId {
	return agentIdWritten(value) ?? refuse(`${what} is not an id`);
}

function count(value: unknown, what: string): number {
	if (!isWhole(value, 0)) refuse(`${what} is not a whole number`);
	return value;
}

function list(value: unknown, what: string): readonly unknown[] {
	if (!Array.isArray(value)) refuse(`${what} is not a list`);
	return value;
}

function decodeWhy(value: unknown, what: string): GroupWhy {
	const why = object(value, what);
	if (why["kind"] === "person")
		return { kind: "person", n: count(why["n"], `${what}.n`) };
	if (why["kind"] === "ask")
		return { kind: "ask", by: string(why["by"], `${what}.by`) };
	return refuse(`${what} is neither the person's nor a 指名`);
}

function decodeRecord(value: unknown, workspaceId: WorkspaceId): GroupRecord {
	const at = `the group of ${workspaceId}`;
	const record = object(value, at);
	const members = list(record["members"], `${at}'s members`).map(
		(each, index): GroupMember => {
			const one = object(each, `${at}'s member ${String(index)}`);
			return {
				agentId: agent(one["agentId"], "a member's agent"),
				handle: string(one["handle"], "a member's handle"),
				kind: string(one["kind"], "a member's kind"),
				cursor: count(one["cursor"], "a member's cursor"),
				...(one["rulesIn"] === undefined
					? {}
					: { rulesIn: string(one["rulesIn"], "a member's context") }),
			};
		},
	);
	const round = object(record["round"], `${at}'s round`);
	const queue = list(record["queue"], `${at}'s queue`).map((each): GroupDue => {
		const one = object(each, `${at}'s queue`);
		return {
			agentId: agent(one["agentId"], "a due turn's agent"),
			why: decodeWhy(one["why"], "a due turn's reason"),
		};
	});
	const held = list(record["held"], `${at}'s held 指名`).map(
		(each): GroupHeld => {
			const one = object(each, `${at}'s held 指名`);
			return {
				agentId: agent(one["agentId"], "a held 指名's agent"),
				by: string(one["by"], "a held 指名's asker"),
			};
		},
	);
	let floor: GroupFloor | undefined;
	if (record["floor"] !== undefined) {
		const one = object(record["floor"], `${at}'s floor`);
		const stage = one["stage"];
		if (stage !== "queued" && stage !== "written")
			refuse(`${at}'s floor is neither queued nor written`);
		floor = {
			agentId: agent(one["agentId"], "the floor's agent"),
			why: decodeWhy(one["why"], "the floor's reason"),
			round: count(one["round"], "the floor's round"),
			upTo: count(one["upTo"], "the floor's range"),
			stage,
			// A receipt is this run's: after a restart the turn is read off
			// its conversation alone (rule 7).
			asked: list(one["asked"], "the floor's 指名").map((each) => {
				const ask = object(each, "a 指名");
				if (typeof ask["held"] !== "boolean")
					refuse("a 指名 is not held or not");
				return {
					agentId: agent(ask["agentId"], "a 指名's agent"),
					held: ask["held"],
				};
			}),
			since: count(one["since"], "the floor's start"),
		};
	}
	return {
		members,
		budget: count(record["budget"], `${at}'s budget`),
		round: {
			id: count(round["id"], `${at}'s round`),
			left: count(round["left"], `${at}'s budget left`),
		},
		queue,
		held,
		...(floor === undefined ? {} : { floor }),
	};
}

/**
 * A log's entries, and the lines that do not read. Entries are found by their
 * place, so a note stands in the place of each of those; a line that is not in
 * its own place refuses the log.
 */
function readLog(text: string): {
	readonly log: GroupEntry[];
	readonly left: { readonly record: string; readonly why: string }[];
} {
	const left: { readonly record: string; readonly why: string }[] = [];
	const log: GroupEntry[] = [];
	for (const [index, line] of text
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
			log.push(decodeEntry(value, n));
		} catch (error: unknown) {
			if (
				error instanceof LogOutOfOrder ||
				!(error instanceof SyntaxError || error instanceof RecordRefused)
			)
				throw error;
			left.push({
				record: `${String(n)} 番目の発言`,
				why:
					error instanceof SyntaxError ? "it is not JSON" : failureText(error),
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

function decodeEntry(value: unknown, n: number): GroupEntry {
	const entry = object(value, `log entry ${String(n)}`);
	const at = count(entry["at"], "an entry's time");
	switch (entry["kind"]) {
		case "person":
			if (typeof entry["drawn"] !== "boolean")
				refuse("a message's order is not said");
			return {
				n,
				at,
				kind: "person",
				text: string(entry["text"], "a message's words"),
				to: list(entry["to"], "a message's addressees").map((one) =>
					string(one, "an addressee"),
				),
				drawn: entry["drawn"],
			};
		case "said":
			return {
				n,
				at,
				kind: "said",
				agentId: agent(entry["agentId"], "a 発言's agent"),
				handle: string(entry["handle"], "a 発言's handle"),
				text: string(entry["text"], "a 発言's words"),
				asked: list(entry["asked"], "a 発言's 指名").map((one) =>
					string(one, "a 指名"),
				),
			};
		case "note":
			return { n, at, kind: "note", text: string(entry["text"], "a note") };
		default:
			return refuse(`log entry ${String(n)} is of no kind the log has`);
	}
}

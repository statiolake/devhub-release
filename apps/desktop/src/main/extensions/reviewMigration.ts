/**
 * The in-tree Review tab's `<userData>/review.json`, converted once into
 * the Review extension's Workspace storage (`docs/review.md`, "A review
 * kept by an earlier DevHub"). A loader's work: nothing after it reads the
 * old shape.
 *
 * - Each entry (`<machine>\n<folder>`, its machine `local` or `ssh:<host>`)
 *   becomes the extension's `ReviewState` v1 under `review` at the same
 *   Workspace's `workspaceKey`, and its viewed marks, per diff, a
 *   `ReviewImport` under `REVIEW_IMPORT_KEY`: what the extension's machine
 *   part hands to its core's import on that machine, where the snapshot
 *   blobs are (`refs/devhub-review/<id>` keeps them from `git gc`).
 * - The extension empties the import's `diffs` once its core has them.
 *   `settleReviewImports` then deletes the ref on that machine and the key:
 *   level-triggered, at startup and on each write of the key, so a crash or
 *   an unreachable host between leaves it to the next time.
 * - What cannot be taken (a malformed entry, comment or mark, an entry for
 *   a Workspace the extension already keeps a state for) is dropped and said
 *   with its content, in the log, and in one startup notice. `review.json`
 *   is deleted once every entry is written or dropped; a write that fails
 *   keeps it, to be converted again at the next start.
 */

import { isRecord } from "../../model/record.js";
import { machineIdOf, machineId, machinePlace } from "../../model/machineId.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { drawnLine } from "../../model/notice.js";
import { type MachineId } from "../../model/machineId.js";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { failureText } from "../../model/failure.js";
import {
	JsonShapeRefused,
	readJsonFileAsync,
	recordForm,
} from "../storage/jsonFile.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { parseWorkspaceKey, workspaceKey } from "./storage.js";

/**
 * The Review extension's repository: where DevHub's own レビュー tab went
 * (`docs/review.md`). Named only to carry what the person had there
 * over to it (the `show_review` chord's diagnostic, `review.json`); nothing
 * is bundled.
 */
export const REVIEW_EXTENSION = "statiolake/review-relay";

/** The extension's state key (its `STATE_KEY`). */
export const REVIEW_STATE_KEY = "review";
/** What DevHub hands the extension to import: `ReviewImport`. */
export const REVIEW_IMPORT_KEY = "devhub-import";

/** The extension's scope (`Scope` in its `protocol.ts`). */
export type ReviewImportScope =
	| { readonly kind: "branch" }
	| { readonly kind: "uncommitted" }
	| { readonly kind: "revision"; readonly revision: string };

/**
 * The marks of one Workspace still to import: per diff, each path's
 * snapshot blob id, or `-` for a file viewed as deleted. `ref` keeps the
 * blobs until DevHub deletes it, once `diffs` is empty.
 */
export interface ReviewImport {
	readonly version: 1;
	readonly ref: string;
	readonly diffs: readonly {
		readonly scope: ReviewImportScope;
		readonly marks: Readonly<Record<string, string>>;
	}[];
}

/** The extension's `ReviewState` v1, as its `parseState` takes it. */
interface ReviewState {
	readonly version: 1;
	readonly scope: ReviewImportScope;
	readonly recent: readonly string[];
	readonly list: "tree" | "paths";
	readonly sinceViewed: boolean;
	readonly onlyUnviewed: boolean;
	readonly mode: "review" | "single";
	readonly nextId: number;
	readonly comments: readonly JsonValue[];
}

export interface ReviewMigrationStorage {
	get(
		repository: string,
		workspace: string,
		key: string,
	): Promise<JsonValue | undefined>;
	set(
		repository: string,
		workspace: string,
		key: string,
		value: JsonValue | undefined,
	): Promise<void>;
	entries(
		repository: string,
		key: string,
	): Promise<readonly (readonly [string, JsonValue])[]>;
}

export interface ReviewMigrationPorts {
	readonly userData: string;
	readonly storage: ReviewMigrationStorage;
	/** git in `folder` on `machine`: its stdout. */
	git(
		machine: MachineId,
		folder: string,
		args: readonly string[],
	): Promise<string>;
	/** One line for the log, loudly. */
	log(line: string): void;
	/** Once, for the person: what was dropped or could not be done. */
	said(what: FileSaid): void;
}

/** How many revisions the extension keeps (its `RECENT_KEPT`). */
const RECENT_KEPT = 10;
const BLOB = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

/** The ref the Review tab kept a folder's snapshots under. */
export function reviewSnapshotRef(entryKey: string): string {
	const id = createHash("sha256").update(entryKey).digest("hex").slice(0, 32);
	return `refs/devhub-review/${id}`;
}

/** `review.json`'s key as the storage's `workspaceKey`. */
function storageKeyOf(entryKey: string): string {
	const cut = entryKey.indexOf("\n");
	const machine = entryKey.slice(0, cut);
	const folder = entryKey.slice(cut + 1);
	if (cut < 0 || !folder.startsWith("/"))
		throw new Error("its key is not <machine>\\n<folder>");
	return workspaceKey(machinePlace(machineId(machine)), folder);
}

function scopeOfDiff(diff: string): ReviewImportScope | undefined {
	if (diff === "branch" || diff === "uncommitted") return { kind: diff };
	if (diff.startsWith("revision:"))
		return { kind: "revision", revision: diff.slice("revision:".length) };
	return undefined;
}

function comment(value: unknown): Record<string, unknown> | undefined {
	if (!isRecord(value)) return undefined;
	const int = (v: unknown, least: number) =>
		typeof v === "number" && Number.isInteger(v) && v >= least;
	const ok =
		int(value.id, 1) &&
		typeof value.path === "string" &&
		(value.side === "new" || value.side === "old") &&
		int(value.start, 1) &&
		int(value.end, value.start as number) &&
		typeof value.quote === "string" &&
		typeof value.body === "string" &&
		(value.kind === "comment" || value.kind === "question") &&
		(value.state === "pending" || value.state === "sent") &&
		(value.sentAt === undefined || int(value.sentAt, 0));
	if (!ok) return undefined;
	return {
		id: value.id,
		path: value.path,
		side: value.side,
		start: value.start,
		end: value.end,
		quote: value.quote,
		body: value.body,
		kind: value.kind,
		state: value.state,
		...(value.sentAt === undefined ? {} : { sentAt: value.sentAt }),
	};
}

/**
 * One entry as the extension's state and import; `dropped` says each part
 * of it that could not be taken, with what it was.
 */
export function convertReviewEntry(
	entryKey: string,
	kept: unknown,
): { state: ReviewState; marks: ReviewImport | undefined; dropped: string[] } {
	if (!isRecord(kept)) throw new Error("it is not an object");
	const dropped: string[] = [];
	const drop = (what: string, value: unknown) =>
		dropped.push(`${what}: ${JSON.stringify(value)}`);

	let scope: ReviewImportScope = { kind: "branch" };
	if (kept.scope === "branch" || kept.scope === "uncommitted")
		scope = { kind: kept.scope };
	else if (kept.scope === "revision" && typeof kept.revision === "string")
		scope = { kind: "revision", revision: kept.revision };
	else
		drop("its scope (ブランチ now)", {
			scope: kept.scope,
			revision: kept.revision,
		});

	const recent: string[] = [];
	if (Array.isArray(kept.recent)) {
		for (const one of kept.recent) {
			if (typeof one === "string") recent.push(one);
			else drop("a revision written", one);
		}
	} else if (kept.recent !== undefined)
		drop("the revisions written", kept.recent);
	if (recent.length > RECENT_KEPT)
		drop("the revisions written past ten", recent.splice(RECENT_KEPT));

	const choose = <T>(
		what: string,
		value: unknown,
		given: Readonly<Record<string, T>>,
		absent: T,
	): T => {
		if (value === undefined) return absent;
		if (typeof value === "string" && Object.hasOwn(given, value))
			return given[value]!;
		drop(what, value);
		return absent;
	};
	const list = choose<"tree" | "paths">(
		"its list",
		kept.list,
		{ tree: "tree", flat: "paths" },
		"tree",
	);
	const mode = choose<"review" | "single">(
		"its send mode",
		kept.mode,
		{ review: "review", single: "single" },
		"review",
	);
	const flag = (what: string, value: unknown, absent: boolean) => {
		if (value === undefined) return absent;
		if (typeof value === "boolean") return value;
		drop(what, value);
		return absent;
	};
	const sinceViewed = flag("sinceViewed", kept.sinceViewed, true);
	const onlyUnviewed = flag("onlyUnviewed", kept.onlyUnviewed, false);

	const comments: Record<string, unknown>[] = [];
	const used = new Set<number>();
	if (Array.isArray(kept.comments)) {
		for (const one of kept.comments) {
			const taken = comment(one);
			if (taken === undefined) drop("a comment", one);
			else if (used.has(taken.id as number))
				drop("a comment whose id is another's", one);
			else {
				used.add(taken.id as number);
				comments.push(taken);
			}
		}
	} else if (kept.comments !== undefined) drop("its comments", kept.comments);
	const above = Math.max(0, ...used) + 1;
	const nextId =
		typeof kept.nextId === "number" &&
		Number.isInteger(kept.nextId) &&
		kept.nextId >= above
			? kept.nextId
			: above;

	const diffs: { scope: ReviewImportScope; marks: Record<string, string> }[] =
		[];
	if (isRecord(kept.viewed)) {
		for (const [diff, given] of Object.entries(kept.viewed)) {
			const of = scopeOfDiff(diff);
			if (of === undefined || !isRecord(given)) {
				drop(`the viewed marks of ${JSON.stringify(diff)}`, given);
				continue;
			}
			const marks: Record<string, string> = {};
			for (const [path, blob] of Object.entries(given)) {
				if (typeof blob === "string" && (blob === "-" || BLOB.test(blob)))
					marks[path] = blob;
				else drop(`the viewed mark of ${path} in ${diff}`, blob);
			}
			if (Object.keys(marks).length > 0) diffs.push({ scope: of, marks });
		}
	} else if (kept.viewed !== undefined) drop("its viewed marks", kept.viewed);

	return {
		state: {
			version: 1,
			scope,
			recent,
			list,
			sinceViewed,
			onlyUnviewed,
			mode,
			nextId,
			comments: comments as JsonValue[],
		},
		marks:
			diffs.length === 0
				? undefined
				: { version: 1, ref: reviewSnapshotRef(entryKey), diffs },
		dropped,
	};
}

/**
 * One entry into the storage, or dropped and said. Throws when a write
 * fails, so the entry stays in `review.json`.
 */
async function convertEntry(
	ports: ReviewMigrationPorts,
	entryKey: string,
	entry: unknown,
	where: string,
	say: (line: string) => void,
): Promise<void> {
	let storageKey: string;
	let converted: ReturnType<typeof convertReviewEntry>;
	try {
		storageKey = storageKeyOf(entryKey);
		converted = convertReviewEntry(entryKey, entry);
	} catch (failure: unknown) {
		say(
			`${where} is dropped (${failureText(failure)}): ${JSON.stringify(entry)}`,
		);
		return;
	}
	for (const line of converted.dropped) say(`${where}: dropped ${line}`);
	const state = converted.state as unknown as JsonValue;
	const marks = converted.marks as unknown as JsonValue | undefined;
	const get = (key: string) =>
		ports.storage.get(REVIEW_EXTENSION, storageKey, key);
	const set = (key: string, value: JsonValue) =>
		ports.storage.set(REVIEW_EXTENSION, storageKey, key, value);
	const there = await get(REVIEW_STATE_KEY);
	// An import already there is never written over: its marks may still be
	// on their way to the core.
	const importing = (await get(REVIEW_IMPORT_KEY)) !== undefined;
	if (there !== undefined && !isDeepStrictEqual(there, state)) {
		// The extension's own, written since: the person's newer review. The
		// snapshots' ref goes all the same.
		say(
			`${where} is dropped, as the Review extension keeps its own review of that folder: ${JSON.stringify(entry)}`,
		);
		if (!importing)
			await set(REVIEW_IMPORT_KEY, {
				version: 1,
				ref: reviewSnapshotRef(entryKey),
				diffs: [],
			});
		return;
	}
	// The import first: a state already there that is this one is a
	// conversion cut short, never the extension's own.
	if (!importing && marks !== undefined) await set(REVIEW_IMPORT_KEY, marks);
	await set(REVIEW_STATE_KEY, state);
}

const REVIEWS = recordForm(1, "reviews");

function decodeReviews(value: unknown): Record<string, unknown> {
	const reviews = REVIEWS.body(value);
	if (!isRecord(reviews))
		throw new JsonShapeRefused("its reviews are not by folder");
	return reviews;
}

/**
 * Converts `<userData>/review.json`, when there is one, and deletes it.
 * Run before the extension's parts start, so none reads the state while
 * it is written.
 */
export async function convertReviewFile(
	ports: ReviewMigrationPorts,
): Promise<void> {
	const path = join(ports.userData, "review.json");
	const { value: reviews, refused } = await readJsonFileAsync(
		path,
		decodeReviews,
		"Review 拡張はそこからのコメントや印なしで始めます",
	);
	const said: string[] = [];
	const say = (line: string) => {
		ports.log(`review.json: ${line}`);
		said.push(line);
	};
	if (refused !== undefined) {
		ports.log(`review.json: ${drawnLine(refused)}`);
		ports.said(refused);
	}
	if (reviews === undefined) return;
	// What is left to convert: each entry leaves the file once it is written
	// or dropped, so a start after a failed write offers only what failed.
	const left: Record<string, unknown> = { ...reviews };
	let failed = 0;
	const keepLeft = () => {
		writeFileAtomic(path, REVIEWS.text(left));
	};
	for (const [entryKey, entry] of Object.entries(reviews)) {
		const where = JSON.stringify(entryKey.replace("\n", ":"));
		try {
			await convertEntry(ports, entryKey, entry, where, say);
		} catch (failure: unknown) {
			failed += 1;
			say(
				`${where} could not be written to the Review extension's storage (${failureText(failure)}); it is kept in ${path} and converted again at the next start`,
			);
			continue;
		}
		delete left[entryKey];
		if (Object.keys(left).length > 0) keepLeft();
	}
	if (Object.keys(left).length === 0) {
		await fs.rm(path);
		ports.log(
			`review.json: converted into the Review extension's storage and deleted`,
		);
	}
	if (said.length > 0)
		ports.said({
			summary: "以前のレビューの一部を Review 拡張に移せませんでした。",
			detail: [
				...(failed === 0
					? []
					: [
							`書き込めなかったものは ${path} に残し、次の起動でもう一度移します。`,
						]),
				...(said.length === failed
					? []
					: [
							"読めないものと、Review 拡張ですでに新しいレビューを始めたフォルダのものは、移さずに外しました。外した内容は「詳細をコピー」で取り出せます。",
						]),
			].join("\n"),
			technical: said.join("\n"),
		});
}

function parseImport(value: JsonValue): ReviewImport {
	if (
		!isRecord(value) ||
		value.version !== 1 ||
		typeof value.ref !== "string" ||
		!/^refs\/devhub-review\/[0-9a-f]{32}$/u.test(value.ref) ||
		!Array.isArray(value.diffs)
	)
		throw new Error(
			`${REVIEW_IMPORT_KEY} is not { version: 1, ref: refs/devhub-review/<id>, diffs }: ${JSON.stringify(value)}`,
		);
	return value as unknown as ReviewImport;
}

/**
 * Each Workspace whose import the extension has taken (`diffs` empty): its
 * snapshots' ref deleted on its machine, then the key. Only those of
 * `workspace` when it is given. A failure is said and left for the next.
 */
export async function settleReviewImports(
	ports: Pick<ReviewMigrationPorts, "storage" | "git" | "log">,
	workspace?: string,
): Promise<void> {
	for (const [key, value] of await ports.storage.entries(
		REVIEW_EXTENSION,
		REVIEW_IMPORT_KEY,
	)) {
		if (workspace !== undefined && key !== workspace) continue;
		try {
			const taken = parseImport(value);
			if (taken.diffs.length > 0) continue;
			const { machine, folder } = parseWorkspaceKey(key);
			const id = machineIdOf(machine);
			const there = await ports.git(id, folder, [
				"for-each-ref",
				"--format=%(refname)",
				taken.ref,
			]);
			if (there.trim() !== "")
				await ports.git(id, folder, ["update-ref", "-d", taken.ref]);
			await ports.storage.set(
				REVIEW_EXTENSION,
				key,
				REVIEW_IMPORT_KEY,
				undefined,
			);
			ports.log(
				`review.json: the Review tab's snapshots (${taken.ref}) of ${id}:${folder} are deleted, as the Review extension has its marks`,
			);
		} catch (failure: unknown) {
			ports.log(
				`review.json: the Review tab's snapshots of ${JSON.stringify(key.replace("\u0000", ":"))} are not deleted yet (${failureText(failure)}); tried again at the next start`,
			);
		}
	}
}

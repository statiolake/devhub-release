/**
 * `<userData>/extensions/lock.json`: what each install pinned
 * (`docs/extensions.md`, "Packaging, versions, updates").
 *
 * One entry per repository: the tag, the sha256 of the asset, the
 * capabilities the person approved for that version, and when. An asset
 * whose bytes differ for a tag already locked is refused (the tag was
 * moved); `forget` lets the person accept it again
 * (`devhub --tell extensions forget <repo>`).
 */

import { forgetApprovalTitle } from "../../model/commands.js";
import { isSha256Hex } from "../../model/sha256.js";
import { isRecord } from "../../model/record.js";
import { JsonShapeRefused, recordForm } from "../storage/jsonFile.js";
import { PinnedFile } from "../storage/pinnedFile.js";
import { Refusal } from "../../model/refusal.js";
import {
	isCapability,
	type ApprovedCapabilities,
} from "../../model/extensions/capabilities.js";
import {
	PART_ROLES,
	type ExtensionRelease,
} from "../../model/extensions/manifest.js";

/** One version of an extension: its repository's release of a tag. */
export interface LockEntry extends ExtensionRelease {
	readonly sha256: string;
	/**
	 * The capabilities approved for this version, by part role. Absent until
	 * the approval question is answered (`approval.ts`, calls
	 * `recordApproval`).
	 */
	readonly approved?: ApprovedCapabilities;
	/** ISO time of the install. */
	readonly installedAt: string;
}

export type LockCheck =
	| { readonly kind: "new" }
	| { readonly kind: "same"; readonly entry: LockEntry }
	| {
			readonly kind: "moved";
			readonly entry: LockEntry;
			readonly message: string;
	  };

const LOCK = recordForm(1, "extensions");
export class ExtensionLock {
	readonly #file: PinnedFile<LockEntry>;

	/** Read at once: a lock that cannot be is refused before anything is run. */
	constructor(path: string) {
		this.#file = new PinnedFile(path, {
			nameOf: (entry) => entry.repository,
			decode: decodeEntries,
			text: LOCK.text,
			refuse: ({ why, shown, todo, shownTodo }) =>
				new Refusal(
					`${path} cannot be read (${why}): ${todo}; until then DevHub runs and installs no extension, since what was approved is in it`,
					`拡張機能の承認を記録したファイル ${path} を読めません（${shown}）。${shownTodo}それまで、DevHub は拡張機能を動かさず、インストールもしません。`,
				),
		});
		this.#file.entries();
	}

	list(): readonly LockEntry[] {
		return this.#file.entries();
	}

	get(repository: string): LockEntry | undefined {
		return this.#file.get(repository);
	}

	/**
	 * Whether `sha256` is what `repository` at `tag` was locked to. A
	 * different tag of the same repository is a new version, not a move.
	 */
	check(release: ExtensionRelease, sha256: string): LockCheck {
		const { repository } = release;
		const entry = this.get(repository);
		if (entry?.tag !== release.tag) return { kind: "new" };
		if (entry.sha256 === sha256) return { kind: "same", entry };
		return {
			kind: "moved",
			entry,
			message:
				`${repository} ${release.tag} は sha256 ${entry.sha256} でロックされていますが、アセットのハッシュが ${sha256} になっています: ` +
				"タグが移動されました。新しい内容を信頼するなら、" +
				`コマンドライン（:）で「${forgetApprovalTitle(repository)}」を実行してからインストールし直してください`,
		};
	}

	/** A new install: the entry replaces the repository's, its approval cleared. */
	record(entry: Omit<LockEntry, "approved">): LockEntry {
		if (!isSha256Hex(entry.sha256)) {
			throw new Error(`"${entry.sha256}" is not a sha256`);
		}
		const previous = this.get(entry.repository);
		// The same bytes again keep their approval.
		const kept =
			previous?.tag === entry.tag && previous.sha256 === entry.sha256
				? previous
				: undefined;
		const next: LockEntry = {
			...entry,
			...(kept?.approved === undefined ? {} : { approved: kept.approved }),
		};
		this.#file.put(next);
		return next;
	}

	/** The person's answer to the approval question for the locked version. */
	recordApproval(repository: string, approved: ApprovedCapabilities): void {
		const entry = this.get(repository);
		if (entry === undefined) {
			throw new Refusal(
				`${repository} is not installed, so nothing is approved`,
				`${repository} はインストールされていません。`,
			);
		}
		this.#file.put({ ...entry, approved });
	}

	/** `devhub --tell extensions forget`: the lock lets go; false when none. */
	forget(repository: string): boolean {
		return this.#file.forget(repository);
	}
}

function decodeEntries(value: unknown): LockEntry[] {
	const list = LOCK.body(value);
	if (!Array.isArray(list))
		throw new JsonShapeRefused('it has no "extensions" list');
	return list.map((raw: unknown, index) => {
		const entry = raw as
			| (Partial<Omit<LockEntry, "approved">> & { approved?: unknown })
			| null;
		if (
			typeof entry?.repository !== "string" ||
			typeof entry.tag !== "string" ||
			typeof entry.sha256 !== "string" ||
			!isSha256Hex(entry.sha256) ||
			typeof entry.installedAt !== "string"
		) {
			throw new JsonShapeRefused(`extensions[${String(index)}] is malformed`);
		}
		return {
			repository: entry.repository,
			tag: entry.tag,
			sha256: entry.sha256,
			installedAt: entry.installedAt,
			...(entry.approved === undefined
				? {}
				: { approved: decodeApproved(entry.approved, index) }),
		};
	});
}

/**
 * What was approved, of the roles and capabilities there are: one this
 * DevHub does not know lets nothing be done, so it is not kept.
 */
function decodeApproved(value: unknown, index: number): ApprovedCapabilities {
	const at = `extensions[${String(index)}].approved`;
	if (!isRecord(value)) throw new JsonShapeRefused(`${at} is malformed`);
	const written = value as Readonly<Record<string, unknown>>;
	return Object.fromEntries(
		PART_ROLES.flatMap((role) => {
			const names = Object.hasOwn(written, role) ? written[role] : undefined;
			if (names === undefined) return [];
			if (!Array.isArray(names))
				throw new JsonShapeRefused(`${at}.${role} is malformed`);
			return [
				[
					role,
					names.filter(
						(name: unknown) => typeof name === "string" && isCapability(name),
					),
				],
			];
		}),
	);
}

/**
 * `<userData>/extensions/lock.json`: what each install pinned
 * (`docs/editor-extensions.md`, "Packaging, versions, updates").
 *
 * One entry per repository: the tag, the sha256 of the asset, the
 * capabilities the person approved for that version, and when. An asset
 * whose bytes differ for a tag already locked is refused (the tag was
 * moved); `forget` lets the person accept it again
 * (`devhub --tell extensions forget <repo>`, wired by the CLI's row).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface LockEntry {
	readonly repository: string;
	readonly tag: string;
	readonly sha256: string;
	/**
	 * The capabilities approved for this version, by part role. Absent until
	 * the approval question is answered (`approval.ts`, XT3, calls
	 * `recordApproval`).
	 */
	readonly approved?: Readonly<Record<string, readonly string[]>>;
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

const SHA256 = /^[0-9a-f]{64}$/u;

export class ExtensionLock {
	readonly #path: string;
	#entries: LockEntry[];

	constructor(path: string) {
		this.#path = path;
		this.#entries = readEntries(path);
	}

	list(): readonly LockEntry[] {
		return this.#entries;
	}

	get(repository: string): LockEntry | undefined {
		return this.#entries.find((entry) => entry.repository === repository);
	}

	/**
	 * Whether `sha256` is what `repository` at `tag` was locked to. A
	 * different tag of the same repository is a new version, not a move.
	 */
	check(repository: string, tag: string, sha256: string): LockCheck {
		const entry = this.#entries.find(
			(candidate) =>
				candidate.repository === repository && candidate.tag === tag,
		);
		if (entry === undefined) return { kind: "new" };
		if (entry.sha256 === sha256) return { kind: "same", entry };
		return {
			kind: "moved",
			entry,
			message:
				`${repository} ${tag} was locked at sha256 ${entry.sha256} and its asset now hashes to ${sha256}: ` +
				"the tag was moved. If you trust the new bytes, run " +
				`\`devhub --tell extensions forget ${repository}\` and install again`,
		};
	}

	/** A new install: the entry replaces the repository's, its approval cleared. */
	record(entry: Omit<LockEntry, "approved">): LockEntry {
		if (!SHA256.test(entry.sha256)) {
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
		this.#entries = [
			...this.#entries.filter((e) => e.repository !== entry.repository),
			next,
		];
		this.#write();
		return next;
	}

	/** The person's answer to the approval question for the locked version. */
	recordApproval(
		repository: string,
		approved: Readonly<Record<string, readonly string[]>>,
	): void {
		const entry = this.get(repository);
		if (entry === undefined) {
			throw new Error(`${repository} is not installed, so nothing is approved`);
		}
		this.#entries = this.#entries.map((e) =>
			e === entry ? { ...e, approved } : e,
		);
		this.#write();
	}

	/** `devhub --tell extensions forget`: the lock lets go; false when none. */
	forget(repository: string): boolean {
		const before = this.#entries.length;
		this.#entries = this.#entries.filter((e) => e.repository !== repository);
		if (this.#entries.length === before) return false;
		this.#write();
		return true;
	}

	#write(): void {
		mkdirSync(dirname(this.#path), { recursive: true });
		const staged = `${this.#path}.${String(process.pid)}.part`;
		writeFileSync(
			staged,
			`${JSON.stringify({ version: 1, extensions: this.#entries }, null, "\t")}\n`,
		);
		renameSync(staged, this.#path);
	}
}

function readEntries(path: string): LockEntry[] {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	// A lock that cannot be read is never replaced by an empty one: that
	// would forget every pin without the person saying so.
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw new Error(`${path} is not valid JSON: ${(error as Error).message}`);
	}
	const list = (parsed as { extensions?: unknown } | null)?.extensions;
	if (!Array.isArray(list)) throw new Error(`${path} has no "extensions" list`);
	return list.map((raw: unknown, index) => {
		const entry = raw as Partial<LockEntry> | null;
		if (
			typeof entry?.repository !== "string" ||
			typeof entry.tag !== "string" ||
			typeof entry.sha256 !== "string" ||
			!SHA256.test(entry.sha256) ||
			typeof entry.installedAt !== "string"
		) {
			throw new Error(`${path}: extensions[${String(index)}] is malformed`);
		}
		return entry as LockEntry;
	});
}

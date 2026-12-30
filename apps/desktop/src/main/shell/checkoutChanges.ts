/**
 * What is changed in each Workspace's checkout: the one reader of it.
 *
 * The Sidebar's row asks with every round of its watcher (`read`), and an
 * Editor that shows a file's changes follows its Workspace's (`follow`): both
 * are told the same reading, whoever asked for it. There is no watch of the
 * whole tree, for the reason `repositoryStatus.ts` gives. Reads never overlap
 * for one checkout, and what happens during one is one more after it.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { Workspace } from "../../model/workspace.js";
import { failureText } from "../../model/failure.js";
import type { GitReading } from "../../model/gitChanges.js";
import type { GitBaseWire } from "../../ipc/editorGit.js";
import type { Decoding } from "../../model/textEncoding.js";
import { decodeFile } from "../editorHost/textEncoding.js";
import type { Runtime } from "../runtime/runtime.js";
import { type GitCommand, mayBeCut, gitIn, type GitCommandOn } from "./git.js";
import {
	readGitChanges,
	readIndexed,
	type IndexedFile,
} from "./gitReadings.js";

/** A burst of writes (a build, a checkout) is read once it has settled this long. */
export const TOUCHED_DEBOUNCE_MS = 250;
/**
 * A read is followed by a rest of this many times its length: a repository
 * where `git status` takes seconds is not one git is always running in.
 */
const REST = 4;

/** A Git LFS file's blob: where its content is, never the content. */
const LFS_POINTER = "version https://git-lfs.github.com/spec/";

export interface CheckoutChangesDeps {
	readonly gitCommand: GitCommandOn;
	readonly workspaces: () => readonly Workspace[];
	readonly runtimeOf: (workspace: Workspace) => Runtime;
	/** The Workspace on screen: another's Editor is seen by nobody, and is read once it is come to. */
	readonly selected: () => WorkspaceId | undefined;
}

interface Checkout {
	readonly listeners: Set<(reading: GitReading) => void>;
	last?: GitReading;
	/** When the kept reading began: one that began before it does not replace it. */
	readAt: number;
	reading: boolean;
	/** Something happened since the last read began. */
	stale: boolean;
	timer?: ReturnType<typeof setTimeout>;
	/** No read of `touched`'s begins before this. */
	restUntil: number;
	/** The last blob read for each file. */
	readonly blobs: Map<string, Required<IndexedFile>>;
}

export class CheckoutChanges {
	readonly #checkouts = new Map<WorkspaceId, Checkout>();

	constructor(private readonly deps: CheckoutChangesDeps) {}

	#of(id: WorkspaceId): Checkout {
		let checkout = this.#checkouts.get(id);
		if (checkout === undefined) {
			checkout = {
				listeners: new Set(),
				readAt: 0,
				reading: false,
				stale: false,
				restUntil: 0,
				blobs: new Map(),
			};
			this.#checkouts.set(id, checkout);
		}
		return checkout;
	}

	async read(command: GitCommand, workspace: Workspace): Promise<GitReading> {
		const checkout = this.#of(workspace.id);
		const began = Date.now();
		checkout.stale = false;
		let reading: GitReading;
		try {
			const changes = await readGitChanges(gitIn(command, workspace.root));
			reading =
				changes === undefined
					? { kind: "none" }
					: { kind: "changes", ...changes };
		} catch (failure: unknown) {
			reading = { kind: "unread", reason: failureText(failure) };
		}
		checkout.restUntil = Date.now() + REST * (Date.now() - began);
		if (began >= checkout.readAt) {
			checkout.readAt = began;
			checkout.last = reading;
			for (const listener of checkout.listeners) listener(reading);
		}
		return reading;
	}

	/** Heard now and as they change, until the answer is called. */
	follow(id: WorkspaceId, listener: (reading: GitReading) => void): () => void {
		const checkout = this.#of(id);
		checkout.listeners.add(listener);
		if (checkout.last !== undefined) listener(checkout.last);
		this.touched(id);
		return () => {
			checkout.listeners.delete(listener);
			if (checkout.listeners.size > 0) return;
			clearTimeout(checkout.timer);
			delete checkout.timer;
			checkout.blobs.clear();
		};
	}

	/** Read again soon, if anybody shows it. */
	touched(id: WorkspaceId): void {
		const checkout = this.#checkouts.get(id);
		if (checkout === undefined || checkout.listeners.size === 0) return;
		checkout.stale = true;
		this.#soon(id, checkout);
	}

	/** Something happened under some checkout's git directory. */
	touchedAll(): void {
		for (const id of this.#checkouts.keys()) this.touched(id);
	}

	/** The person came to `id`: what was put off while nobody saw it is read. */
	arrived(id: WorkspaceId): void {
		const checkout = this.#checkouts.get(id);
		if (checkout?.stale === true) this.#soon(id, checkout);
	}

	keepOnly(ids: ReadonlySet<WorkspaceId>): void {
		for (const [id, checkout] of this.#checkouts) {
			if (ids.has(id)) continue;
			clearTimeout(checkout.timer);
			this.#checkouts.delete(id);
		}
	}

	#soon(id: WorkspaceId, checkout: Checkout): void {
		if (checkout.reading || this.deps.selected() !== id) return;
		clearTimeout(checkout.timer);
		checkout.timer = setTimeout(
			() => {
				delete checkout.timer;
				void this.#again(id, checkout);
			},
			Math.max(TOUCHED_DEBOUNCE_MS, checkout.restUntil - Date.now()),
		);
	}

	#workspace(id: WorkspaceId): Workspace | undefined {
		return this.deps.workspaces().find((one) => one.id === id);
	}

	async #again(id: WorkspaceId, checkout: Checkout): Promise<void> {
		const workspace = this.#workspace(id);
		// Closed, or its machine does not answer: a round reads it once it does.
		if (
			workspace === undefined ||
			this.deps.runtimeOf(workspace).silence() !== undefined
		)
			return;
		checkout.reading = true;
		try {
			await this.read(
				await this.deps.gitCommand(this.deps.runtimeOf(workspace)),
				workspace,
			);
		} catch (failure: unknown) {
			// No git on the machine.
			checkout.last = { kind: "unread", reason: failureText(failure) };
			for (const listener of checkout.listeners) listener(checkout.last);
		} finally {
			checkout.reading = false;
		}
		if (checkout.stale && checkout.listeners.size > 0) this.#soon(id, checkout);
	}

	/** As the index has it, its bytes read as the Editor reads a file's. */
	async base(
		id: WorkspaceId,
		path: string,
		decoding: Decoding,
	): Promise<GitBaseWire> {
		const workspace = this.#workspace(id);
		if (workspace === undefined)
			return { kind: "none", reason: "ワークスペースは閉じています" };
		const { blobs } = this.#of(id);
		const known = blobs.get(path);
		const read = await readIndexed(
			gitIn(
				await this.deps.gitCommand(this.deps.runtimeOf(workspace)),
				workspace.root,
			),
			path,
			known?.blob,
		);
		if (read === undefined)
			return {
				kind: "none",
				reason: "Git が管理していないか、マージが衝突しているファイルです",
			};
		const bytes = read.bytes ?? known?.bytes ?? new Uint8Array();
		if (mayBeCut(bytes))
			return { kind: "none", reason: "ファイルが大きすぎます" };
		blobs.set(path, { blob: read.blob, bytes });
		const decoded = decodeFile(bytes, decoding);
		if (decoded.kind === "refused")
			return { kind: "none", reason: decoded.reason };
		if (decoded.text.startsWith(LFS_POINTER))
			return { kind: "none", reason: "Git LFS のファイルです" };
		return { kind: "text", text: decoded.text };
	}
}

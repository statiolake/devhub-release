/**
 * Hot exit (`docs/editor.md` "Hot exit", decision 8): each Workspace's
 * modified buffers, kept so they survive a restart of DevHub and a reload of
 * the Editor page (`:restart`). Beside the sessions (`session.ts`): one file
 * per Workspace folder on its machine in `<userData>/editor-hot-exit/`,
 * named by a hash of its `sessionKey` and holding the key, so a file is
 * only ever read back for its own Workspace.
 *
 * The page sends the whole list whenever it changes (an empty one once every
 * buffer is written or its changes dropped); this keeps the newest in
 * memory, which a reloaded page is given, and writes it debounced,
 * atomically (a `.part` renamed over it, mode 0600), and at once on `flush`
 * (quitting). An empty list removes the file. A Workspace closed with its
 * changes discarded drops its file (`drop`).
 *
 * The texts are the person's unsaved work: nothing here logs them, and no
 * error names what a record held.
 */

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { EditorHotExitBufferWire } from "../../ipc/contract.js";

export const HOT_EXIT_DIRECTORY = "editor-hot-exit";
/** How long a Workspace's file waits after its last change. */
export const HOT_EXIT_SAVE_DEBOUNCE_MS = 1_000;

interface Stored {
	readonly version: 1;
	/** The Workspace's `sessionKey`. */
	readonly key: string;
	readonly buffers: readonly EditorHotExitBufferWire[];
}

export class EditorHotExit {
	readonly directory: string;
	private readonly kept = new Map<string, readonly EditorHotExitBufferWire[]>();
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Why files could not be read, said once at startup. */
	readonly refused: string | undefined;

	constructor(
		userData: string,
		private readonly debounceMs = HOT_EXIT_SAVE_DEBOUNCE_MS,
	) {
		this.directory = join(userData, HOT_EXIT_DIRECTORY);
		this.refused = this.load();
	}

	/** The Workspace's kept buffers (none: an empty list). */
	get(key: string): readonly EditorHotExitBufferWire[] {
		return this.kept.get(key) ?? [];
	}

	/** The page's modified buffers now: kept in memory, written debounced. */
	set(key: string, buffers: readonly EditorHotExitBufferWire[]): void {
		if (buffers.length === 0) {
			if (!this.kept.has(key)) return;
			this.kept.delete(key);
		} else {
			this.kept.set(key, buffers);
		}
		const pending = this.timers.get(key);
		if (pending !== undefined) clearTimeout(pending);
		this.timers.set(
			key,
			setTimeout(() => {
				this.timers.delete(key);
				this.write(key);
			}, this.debounceMs),
		);
	}

	/** The Workspace was closed with its changes discarded: nothing of it is kept. */
	drop(key: string): void {
		const pending = this.timers.get(key);
		if (pending !== undefined) clearTimeout(pending);
		this.timers.delete(key);
		this.kept.delete(key);
		this.write(key);
	}

	/** Write what is pending now (quitting). */
	flush(): void {
		for (const [key, timer] of [...this.timers]) {
			clearTimeout(timer);
			this.timers.delete(key);
			this.write(key);
		}
	}

	private fileOf(key: string): string {
		const name = createHash("sha256").update(key, "utf8").digest("hex");
		return join(this.directory, `${name.slice(0, 32)}.json`);
	}

	private write(key: string): void {
		const path = this.fileOf(key);
		const buffers = this.kept.get(key);
		if (buffers === undefined) {
			rmSync(path, { force: true });
			return;
		}
		mkdirSync(this.directory, { recursive: true, mode: 0o700 });
		const stored: Stored = { version: 1, key, buffers };
		const part = `${path}.part`;
		writeFileSync(part, `${JSON.stringify(stored)}\n`, { mode: 0o600 });
		renameSync(part, path);
	}

	/** Every Workspace's file; one that is not sound is moved aside and said. */
	private load(): string | undefined {
		if (!existsSync(this.directory)) return undefined;
		const refused: string[] = [];
		for (const name of readdirSync(this.directory)) {
			if (!name.endsWith(".json")) continue;
			const path = join(this.directory, name);
			try {
				const stored = parseStored(readFileSync(path, "utf8"));
				if (this.fileOf(stored.key) !== path)
					throw new Error("it is not the file of the Workspace it names");
				this.kept.set(stored.key, stored.buffers);
			} catch (error: unknown) {
				const aside = `${path}.unreadable-${String(Date.now())}`;
				renameSync(path, aside);
				refused.push(
					`${path} could not be read (${error instanceof Error ? error.message : String(error)}); it was moved to ${aside}.`,
				);
			}
		}
		return refused.length === 0
			? undefined
			: `The Editor's unsaved buffers: ${refused.join(" ")}`;
	}
}

function parseStored(raw: string): Stored {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error("it is not JSON");
	}
	const v = value as Partial<Stored> | null;
	if (
		typeof v !== "object" ||
		v === null ||
		v.version !== 1 ||
		typeof v.key !== "string" ||
		!Array.isArray(v.buffers)
	)
		throw new Error("it is not version 1 of the Editor's unsaved buffers");
	return { version: 1, key: v.key, buffers: hotExitBuffers(v.buffers) };
}

/**
 * The buffers the page sent (or a file held), checked. A record that is
 * not one is refused as a whole, by its place in the list only: its text
 * is never named.
 */
export function hotExitBuffers(value: unknown): EditorHotExitBufferWire[] {
	if (!Array.isArray(value))
		throw new Error("the Editor's unsaved buffers are not a list");
	return value.map((one: unknown, index) => {
		const r = one as Partial<EditorHotExitBufferWire> | null;
		const cursor = r?.cursor;
		if (
			typeof r !== "object" ||
			r === null ||
			!positive(r.number) ||
			(r.kind !== "file" && r.kind !== "untitled") ||
			(r.kind === "file"
				? typeof r.path !== "string" || !r.path.startsWith("/")
				: r.path !== undefined) ||
			typeof r.text !== "string" ||
			(r.base !== null && typeof r.base !== "string") ||
			typeof r.bom !== "boolean" ||
			typeof cursor !== "object" ||
			cursor === null ||
			!positive(cursor.lineNumber) ||
			!positive(cursor.column)
		)
			throw new Error(
				`the Editor's unsaved buffer ${String(index + 1)} is not one`,
			);
		return {
			number: r.number,
			kind: r.kind,
			...(r.kind === "file" ? { path: r.path } : {}),
			text: r.text,
			base: r.base,
			bom: r.bom,
			cursor: { lineNumber: cursor.lineNumber, column: cursor.column },
		};
	});
}

function positive(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

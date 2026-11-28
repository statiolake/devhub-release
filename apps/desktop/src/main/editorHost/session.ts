/**
 * The Editor's sessions, kept per Workspace (`docs/editor.md`
 * "Persistence"): `<userData>/editor-sessions.json`, one entry per
 * Workspace folder on its machine (as `review.json` keys its comments), each
 * the session as the page serialised it (`editor/session/persist.ts`).
 *
 * The page sends its session whenever it changes; this keeps the newest in
 * memory and writes the file debounced, atomically (a `.part` renamed over
 * it), and at once on `flush` (quitting). What the session holds is the
 * page's to check: `parseSession` keeps what is sound of anything. A file
 * that is not this file is moved aside and said once, never written over.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EditorTreeWire } from "../../ipc/contract.js";

const FILE = "editor-sessions.json";
/** How long the file waits after the last change: the page sends on every cursor move. */
export const SESSION_SAVE_DEBOUNCE_MS = 1_000;

interface Stored {
	readonly version: 1;
	/** By `sessionKey`: the session as `serializeSession` wrote it. */
	readonly sessions: Record<string, string>;
	/** By `sessionKey`: the file tree's place (FT1). */
	trees?: Record<string, EditorTreeWire>;
}

/** Which session a Workspace has: its folder, on its machine. */
export function sessionKey(machine: string, root: string): string {
	return `${machine}\n${root}`;
}

export class EditorSessions {
	readonly path: string;
	private readonly stored: Stored;
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** Why the file could not be read, said once at startup. */
	readonly refused: string | undefined;

	constructor(
		userData: string,
		private readonly debounceMs = SESSION_SAVE_DEBOUNCE_MS,
	) {
		this.path = join(userData, FILE);
		const loaded = load(this.path);
		this.stored = loaded.stored;
		this.refused = loaded.refused;
	}

	get(key: string): string | undefined {
		return this.stored.sessions[key];
	}

	set(key: string, session: string): void {
		if (this.stored.sessions[key] === session) return;
		this.stored.sessions[key] = session;
		this.changed();
	}

	/** The file tree's place for `key`, if it was ever kept. */
	tree(key: string): EditorTreeWire | undefined {
		return this.stored.trees?.[key];
	}

	setTree(key: string, tree: EditorTreeWire): void {
		const was = this.stored.trees?.[key];
		if (was?.open === tree.open && was.width === tree.width) return;
		this.stored.trees = {
			...this.stored.trees,
			[key]: { open: tree.open, width: tree.width },
		};
		this.changed();
	}

	private changed(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.write();
		}, this.debounceMs);
	}

	/** Write what is pending now (quitting). */
	flush(): void {
		if (this.timer === undefined) return;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.write();
	}

	private write(): void {
		const part = `${this.path}.part`;
		writeFileSync(part, `${JSON.stringify(this.stored, null, "\t")}\n`, {
			mode: 0o600,
		});
		renameSync(part, this.path);
	}
}

function load(path: string): { stored: Stored; refused?: string } {
	const empty = (): Stored => ({ version: 1, sessions: {} });
	if (!existsSync(path)) return { stored: empty() };
	try {
		const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
		const sessions = (value as { sessions?: unknown } | null)?.sessions;
		if (
			typeof value !== "object" ||
			value === null ||
			(value as { version?: unknown }).version !== 1 ||
			typeof sessions !== "object" ||
			sessions === null ||
			Object.values(sessions).some((one) => typeof one !== "string")
		)
			throw new Error("it is not version 1 of the Editor's sessions");
		const trees = (value as { trees?: unknown }).trees;
		if (
			trees !== undefined &&
			(typeof trees !== "object" ||
				trees === null ||
				Object.values(trees).some((one) => !isTree(one)))
		)
			throw new Error("it is not version 1 of the Editor's sessions");
		return { stored: value as Stored };
	} catch (error: unknown) {
		const aside = `${path}.unreadable-${String(Date.now())}`;
		renameSync(path, aside);
		return {
			stored: empty(),
			refused: `${path} could not be read (${error instanceof Error ? error.message : String(error)}); it was moved to ${aside} and the Editor starts empty.`,
		};
	}
}

function isTree(value: unknown): value is EditorTreeWire {
	const v = value as Partial<EditorTreeWire> | null;
	return (
		typeof v === "object" &&
		v !== null &&
		typeof v.open === "boolean" &&
		typeof v.width === "number" &&
		Number.isFinite(v.width)
	);
}

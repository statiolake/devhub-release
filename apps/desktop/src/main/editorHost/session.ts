/**
 * The Editor's sessions, kept per Workspace (`docs/editor.md`
 * "Persistence"): `<userData>/editor-sessions.json`, one entry per
 * Workspace folder on its machine (as `review.json` keys its comments), each
 * the session as the page serialised it (`editor/session/persist.ts`).
 *
 * The page sends its session whenever it changes; this keeps the newest in
 * memory, and the file follows it off main's thread
 * (`storage/coalescedFile.ts`): where a cursor stood in the last second is
 * the most a DevHub killed outright forgets. What the session holds is the
 * page's to check: `parseSession` keeps what is sound of anything. A file
 * that is not this file is moved aside and said once, never written over.
 */

import { jsonIn } from "../../model/jsonValue.js";
import type { MachineFolder } from "../../model/machineId.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { join } from "node:path";
import { KeptFile } from "../storage/keptFile.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	recordForm,
	refuseNewer,
} from "../storage/jsonFile.js";
import {
	EDITOR_SESSION_VERSION,
	storedMoved,
} from "../../model/editorSessionFile.js";
import { STATE_FILES } from "../storage/recordFiles.js";

/** How long the file waits after a change: the page sends on every cursor move. */
export const SESSION_SAVE_DEBOUNCE_MS = 1_000;

const SESSIONS = recordForm(1, "sessions");

/**
 * Which session a Workspace has: its folder's, on its machine. The spelling is
 * the files' own (`folderKey` is what DevHub compares places by): the
 * directory of its unsaved text is named by a hash of it (`hotExit.ts`), so
 * another one would lose what is kept there.
 */
export function sessionKey({ machine, root }: MachineFolder): string {
	return `${machine}\n${root}`;
}

export class EditorSessions {
	/** By `sessionKey`: the session as `serializeSession` wrote it. */
	private readonly sessions: KeptFile<Record<string, string>>;

	constructor(userData: string, debounceMs = SESSION_SAVE_DEBOUNCE_MS) {
		this.sessions = new KeptFile<Record<string, string>>(
			join(userData, STATE_FILES.editorSessions),
			{
				empty: {},
				decode: decodeStored,
				text: SESSIONS.text,
				lost: "Editor は空から始めます",
				delayMs: debounceMs,
			},
		);
	}

	/** Why the file could not be read, said once at startup. */
	get refused(): FileSaid | undefined {
		return this.sessions.refused;
	}

	get(key: string): string | undefined {
		return this.sessions.value[key];
	}

	set(key: string, session: string): void {
		const sessions = this.sessions.value;
		if (sessions[key] === session) return;
		sessions[key] = session;
		this.sessions.changed();
	}

	/** The Workspace's folder went from one place to another: its session goes along, unless there is one there. */
	move(from: MachineFolder, to: MachineFolder): void {
		const session = this.get(sessionKey(from));
		const key = sessionKey(to);
		if (session !== undefined && this.get(key) === undefined)
			this.set(key, storedMoved(session, from.root, to.root));
	}

	/** Write what is pending now (quitting). */
	flush(): void {
		this.sessions.flush();
	}
}

/** Only the sessions: a file tree's place an older DevHub kept (`trees`) is the layout tree's now, and is not read. */
function decodeStored(
	value: unknown,
	leaveOut: LeaveOut,
): Record<string, string> {
	const sessions = SESSIONS.body(value) as Record<string, unknown>;
	return Object.fromEntries(
		eachRead(
			Object.entries(sessions),
			leaveOut,
			([key]) =>
				`${key.slice(key.indexOf("\n") + 1)} で Editor に開いていたファイル`,
			([key, one]) => {
				if (typeof one !== "string")
					throw new JsonShapeRefused("the Editor's session is not a text");
				refuseNewer(jsonIn(one), EDITOR_SESSION_VERSION);
				return [key, one];
			},
		),
	);
}

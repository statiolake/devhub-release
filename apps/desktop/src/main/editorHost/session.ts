/**
 * The Editor's sessions (`docs/editor.md` "Buffers, windows, tab pages"), each
 * as its page serialised it. What one holds is the page's to check
 * (`parseSession`).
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
	windowsGivenIds,
} from "../../model/editorSessionFile.js";
import { STATE_FILES } from "../storage/recordFiles.js";

/** The page sends on every move of a cursor. */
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
	/** By `sessionKey`. */
	private readonly sessions: KeptFile<Record<string, string>>;

	constructor(userData: string, debounceMs = SESSION_SAVE_DEBOUNCE_MS) {
		let older = false;
		this.sessions = new KeptFile<Record<string, string>>(
			join(userData, STATE_FILES.editorSessions),
			{
				empty: {},
				decode: (value, leaveOut) =>
					decodeStored(value, leaveOut, () => (older = true)),
				text: SESSIONS.text,
				lost: "Editor は空から始めます",
				delayMs: debounceMs,
			},
		);
		if (older) this.sessions.changedAtOnce();
	}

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

	flush(): void {
		this.sessions.flush();
	}
}

/** Only the sessions: a file tree's place an older DevHub kept (`trees`) is the layout tree's now, and is not read. */
function decodeStored(
	value: unknown,
	leaveOut: LeaveOut,
	given: () => void,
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
				const withIds = windowsGivenIds(one);
				if (withIds !== undefined) given();
				return [key, withIds ?? one];
			},
		),
	);
}

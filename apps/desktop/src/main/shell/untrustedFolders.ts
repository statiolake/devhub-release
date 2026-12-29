/**
 * That an open folder's own settings files are not read, since nobody trusts
 * the folder: a standing note (`noticeBoard.ts`, rule 10) with the way to
 * trust it, and with what else waits for that. A folder that has none, whose
 * language servers and extensions alone wait, gets no note: the Editor says
 * it where they would be, and in answer to a key that asks one. It stands in the folder's Editor (未信頼, in the status bar) and in
 * Settings ▸ Trust; the notice is said only while an Editor of the folder is in
 * view, since it is the Editor that goes without those settings. That is why
 * it is not one of a set said whole (`Notices.standing`): what it says waits
 * for a view, and a folder closed takes it down without its cause ending.
 */

import { ASK_TRUST_LABEL, NOT_NOW_LABEL } from "../../model/noticeWords.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { UntrustedFolder } from "../../model/trust.js";
import { untrustedCondition } from "../../model/settingsProblems.js";
import { trustWords } from "../trust/folderTrust.js";
import type { Notices } from "./notices.js";

export interface UntrustedFoldersPorts {
	readonly notices: Pick<Notices, "report" | "resolve" | "withdraw">;
	/** The place a Workspace is of, the same whenever it is opened; `undefined`: it is closed. */
	readonly placeOf: (workspaceId: WorkspaceId) => string | undefined;
	/** Whether an Editor of the Workspace is on screen. */
	readonly editorInView: (workspaceId: WorkspaceId) => boolean;
	/** The question of trust, put to the person. */
	readonly ask: (workspaceId: WorkspaceId) => Promise<void>;
}

/** What a note about an untrusted folder offers: to leave it so, or the question of trust. */
export const trustActions = (ask: () => Promise<void>) => [
	{ label: NOT_NOW_LABEL, run: () => undefined, leaves: true as const },
	{ label: ASK_TRUST_LABEL, run: ask },
];

/** In words: what it goes without, and why. */
export function untrustedWords(untrusted: UntrustedFolder) {
	const { trust } = untrusted;
	return untrustedCondition(untrusted.folder, untrusted, trustWords(trust));
}

/** What a Workspace goes without, and the key its note is said under. */
interface FolderNote {
	readonly key: string;
	readonly untrusted: UntrustedFolder;
}

export class UntrustedFolders {
	readonly #ports: UntrustedFoldersPorts;
	/** What each Workspace with files not read goes without now, and whether its note is said. */
	readonly #untrusted = new Map<WorkspaceId, FolderNote & { said: boolean }>();

	constructor(ports: UntrustedFoldersPorts) {
		this.#ports = ports;
	}

	/** What a Workspace goes without changed; `undefined`: nothing any more, or it is closed. */
	changed(
		workspaceId: WorkspaceId,
		untrusted: UntrustedFolder | undefined,
	): void {
		const place = this.#ports.placeOf(workspaceId);
		if (!untrusted?.files.length || place === undefined) {
			const before = this.#untrusted.get(workspaceId);
			if (before === undefined) return;
			this.#untrusted.delete(workspaceId);
			// Closed, its folder is as it was: opened again, it is not news.
			if (place === undefined) this.#ports.notices.withdraw(before.key);
			else this.#ports.notices.resolve(before.key);
			return;
		}
		// Said of other files before: what it says now is another note. One
		// more server or extension that waits is the same one, its words now.
		const before = this.#untrusted.get(workspaceId);
		const said =
			before?.said === true &&
			untrustedWords(before.untrusted).technical ===
				untrustedWords(untrusted).technical;
		if (before?.said === true && !said)
			this.#ports.notices.withdraw(before.key);
		const one = { key: `folder-untrusted:${place}`, untrusted, said };
		this.#untrusted.set(workspaceId, one);
		if (said) this.#say(workspaceId, one);
		else this.viewMoved();
	}

	/** Another page may be in view. */
	viewMoved(): void {
		for (const [workspaceId, one] of this.#untrusted) {
			if (one.said || !this.#ports.editorInView(workspaceId)) continue;
			one.said = true;
			this.#say(workspaceId, one);
		}
	}

	#say(workspaceId: WorkspaceId, { key, untrusted }: FolderNote): void {
		const words = untrustedWords(untrusted);
		this.#ports.notices.report({
			key,
			kind: "folder-untrusted",
			level: "info",
			...words,
			once: words.technical,
			actions: trustActions(() => this.#ports.ask(workspaceId)),
		});
	}
}

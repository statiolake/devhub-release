/**
 * That an open folder's own settings files are not read, since nobody trusts
 * the folder. A folder that has none, whose language servers and extensions
 * alone wait, gets no note: the Editor says it where they would be, and in
 * answer to a key that asks one.
 *
 * It is said only while an Editor of the folder is in view, since it is the
 * Editor that goes without those settings. That is why it is not one of a set
 * said whole (`Notices.standing`): what it says waits for a view, and a folder
 * closed takes it down without its cause ending.
 */

import { ASK_TRUST_LABEL, NOT_NOW_LABEL } from "../../model/noticeWords.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { UntrustedFolder } from "../../model/trust.js";
import { untrustedCondition } from "../../model/settingsProblems.js";
import { trustWords } from "../trust/folderTrust.js";
import type { Notices } from "./notices.js";

export interface UntrustedFoldersPorts {
	readonly notices: Pick<Notices, "report" | "resolve" | "withdraw">;
	/** The same whenever it is opened; `undefined`: it is closed. */
	readonly placeOf: (workspaceId: WorkspaceId) => string | undefined;
	readonly editorInView: (workspaceId: WorkspaceId) => boolean;
	readonly ask: (workspaceId: WorkspaceId) => Promise<void>;
}

export const trustActions = (ask: () => Promise<void>) => [
	{ label: NOT_NOW_LABEL, run: () => undefined, leaves: true as const },
	{ label: ASK_TRUST_LABEL, run: ask },
];

export function untrustedWords(untrusted: UntrustedFolder) {
	const { trust } = untrusted;
	return untrustedCondition(untrusted.folder, untrusted, trustWords(trust));
}

interface FolderNote {
	readonly key: string;
	readonly untrusted: UntrustedFolder;
}

export class UntrustedFolders {
	readonly #ports: UntrustedFoldersPorts;
	readonly #untrusted = new Map<WorkspaceId, FolderNote & { said: boolean }>();

	constructor(ports: UntrustedFoldersPorts) {
		this.#ports = ports;
	}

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
		// Of other files, it is another note. One more server or extension that waits
		// is the same one, its words now.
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

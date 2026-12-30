/**
 * The pictures an Agent takes of pages and names no file for
 * (`docs/browser.md`, "Security"): in a folder of the Agent's own under
 * DevHub's, readable by the person alone. Its conversation names them by their
 * path, so they stay as long as the Agent does, over a restart of DevHub too,
 * and go when it closes. What a DevHub that was killed left of an Agent that
 * is gone, the next start removes.
 * One of a page nothing is kept of (`keeps`, `browserContainer.ts`) goes with
 * its container too, if that ends first. No such container outlives a DevHub,
 * so it is among the run's temporary files (`temporaryFolder.ts`).
 */

import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { failureText } from "../../model/failure.js";
import { type AgentId, isId } from "../../model/ids.js";
import { isMissing } from "../../model/isMissing.js";
import { Refusal } from "../../model/refusal.js";
import type { KeptIds } from "../agent/conversation/agentRecords.js";
import { STATE_FOLDERS } from "../storage/recordFiles.js";
import { temporaryPlace } from "../temporaryFolder.js";

export class AgentPictures {
	readonly #folder: string;
	/** Of the pages nothing is kept of. */
	readonly #ofThisRun: string;
	readonly #accounted: () => KeptIds;
	/** Whose folders there are. */
	readonly #held: Set<AgentId>;

	/** `accounted`: the Agents whose pictures are kept (`KeptRecords.agentIds`). */
	constructor(stateFolder: string, accounted: () => KeptIds) {
		this.#folder = join(stateFolder, STATE_FOLDERS.agentPictures);
		this.#ofThisRun = join(
			temporaryPlace(stateFolder),
			STATE_FOLDERS.agentPictures,
		);
		this.#accounted = accounted;
		this.#held = new Set(foldersIn(this.#folder));
		this.prune();
	}

	/**
	 * Keep one, and answer where it is. `containerGone`: aborts as the page's
	 * container ends; undefined: it is one that is kept.
	 */
	write(
		agentId: AgentId,
		name: string,
		bytes: Uint8Array,
		containerGone?: AbortSignal,
	): string {
		if (!this.#accounted().has(agentId))
			throw new Refusal(
				"スクリーンショットは保存していない。撮ったエージェントはもう閉じていて、その画像は残さない。要るなら、開いているエージェントから撮り直す。",
			);
		if (containerGone?.aborted === true)
			throw new Refusal(
				"スクリーンショットは保存していない。撮ったページのコンテナはもう閉じていて、その内容は何も残さない。要るなら、ページを開き直して撮り直す。",
			);
		const path = join(
			containerGone === undefined ? this.#folder : this.#ofThisRun,
			agentId,
			name,
		);
		this.#held.add(agentId);
		writeFileAtomic(path, bytes);
		containerGone?.addEventListener(
			"abort",
			() => remove(path, "a picture of a container that ended"),
			{ once: true },
		);
		return path;
	}

	/** The Agents there are may have changed. */
	prune(): void {
		const accounted = this.#accounted();
		for (const agentId of this.#held) {
			if (accounted.has(agentId)) continue;
			this.#held.delete(agentId);
			for (const folder of [this.#folder, this.#ofThisRun])
				remove(join(folder, agentId), "the pictures of a closed Agent");
		}
	}
}

function remove(path: string, what: string): void {
	try {
		rmSync(path, { recursive: true, force: true });
	} catch (error: unknown) {
		// The next start asks again.
		console.error(
			`[devhub] ${what} could not be removed (${path}): ${failureText(error)}`,
		);
	}
}

function foldersIn(folder: string): readonly AgentId[] {
	try {
		return readdirSync(folder).filter(isId<AgentId>);
	} catch (error: unknown) {
		if (!isMissing(error))
			console.error(
				`[devhub] the Agents' pictures could not be looked through (${folder}): ${failureText(error)}`,
			);
		return [];
	}
}

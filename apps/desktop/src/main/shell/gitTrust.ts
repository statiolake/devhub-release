/**
 * What DevHub's git knows of the person's trust in a folder (`GitTrust`), and
 * the folders whose repository's own programs it did not use: listed in
 * Settings ▸ Trust for as long as that is so, and told as a standing note
 * (`noticeBoard.ts`, rule 10).
 */

import { TRUST_NOT_TOLD } from "../trust/folderTrust.js";
import { trustActions } from "./untrustedFolders.js";
import { failureStack } from "../../model/failure.js";
import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import type { GitFolderWire } from "../../ipc/trust.js";
import { Refusal } from "../../model/refusal.js";
import {
	GIT_WITHOUT_PROGRAMS,
	withoutPrograms,
} from "../../model/settingsProblems.js";
import type { FolderTrust, TrustOf } from "../trust/folderTrust.js";
import { failureReason } from "../failureReason.js";
import type { Runtime } from "../runtime/runtime.js";
import type { GitTrust } from "./git.js";
import type { Notices } from "./notices.js";

/**
 * How long an answer about a folder is kept: which repository it is in is
 * asked of git, several times a minute for each open Workspace. What the
 * person trusts is dropped as they change it (`FolderTrust.onChanged`), so
 * the one thing that can be old is which repository the folder is in.
 */
const KEPT_MS = 5 * 60_000;

/**
 * By the folder's text as git is run in it, not by `folderKey`: a `..` after a
 * symlink is another folder than the text without it, and the answer kept here
 * is whether that folder's programs may run.
 */
const keyOf = (machine: MachineId, folder: string): string =>
	`${machine}\0${folder}`;

/** The one note about the git of `folder` on a machine. */
const noteKey = (machine: MachineId, folder: string): string =>
	`git-untrusted:${machine}:${folder}`;

export class GitTrusts {
	readonly #asked = new Map<
		string,
		{ readonly until: number; readonly trusted: Promise<boolean> }
	>();
	/** The folders whose git ran without its repository's programs, and which. */
	readonly #without = new Map<
		string,
		{
			readonly runtime: Runtime;
			readonly folder: string;
			readonly programs: readonly string[];
		}
	>();
	readonly #listeners = new Listeners<() => void>();

	constructor(
		private readonly ports: {
			readonly trust: Pick<FolderTrust, "trustOf" | "askFolder" | "onChanged">;
			readonly notices: Pick<Notices, "report" | "resolve">;
			readonly now?: () => number;
		},
	) {
		ports.trust.onChanged(() => {
			this.#asked.clear();
			// Each listed is asked about again: one trusted now leaves (`#trusted`).
			for (const { runtime, folder } of this.#without.values())
				void this.#trusted(runtime, folder);
		});
	}

	/** For the git of `runtime`'s machine. */
	on(runtime: Runtime): GitTrust {
		return {
			trusted: (folder) => this.#trusted(runtime, folder),
			held: (folder, names) => {
				this.#held(runtime, folder, names);
			},
		};
	}

	/** The folders whose repository's own programs are not used, for want of trust. */
	list(): readonly GitFolderWire[] {
		return [...this.#without.values()].map(({ runtime, folder, programs }) => ({
			machine: runtime.id,
			folder,
			programs,
		}));
	}

	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	/** Put to the person whether `folder`, one of `list`, is trusted. */
	async ask(machine: MachineId, folder: string): Promise<void> {
		const held = this.#without.get(keyOf(machine, folder));
		// Trusted since it was drawn: there is nothing to ask.
		if (held === undefined) return;
		let asked: TrustOf;
		try {
			asked = await this.ports.trust.trustOf(held.runtime, machine, folder);
		} catch (failure: unknown) {
			throw new Refusal(
				`${folder} を信頼しているかどうかを判断できないため、確認できません: ${failureReason(failure, TRUST_NOT_TOLD)}`,
			);
		}
		await this.ports.trust.askFolder(asked, folder, {
			name: "Git（リポジトリが指定するプログラムを使うため）",
			waits: "git",
		});
	}

	#trusted(runtime: Runtime, folder: string): Promise<boolean> {
		const now = (this.ports.now ?? Date.now)();
		const key = keyOf(runtime.id, folder);
		const kept = this.#asked.get(key);
		if (kept !== undefined && kept.until > now) return kept.trusted;
		const trusted = this.ports.trust.trustOf(runtime, runtime.id, folder).then(
			({ trusted }) => {
				if (trusted) this.#used(runtime.id, folder);
				return trusted;
			},
			(failure: unknown) => {
				// Which repository it is in cannot be told, so nor can that it is
				// trusted: git runs without its programs, and is asked again next time.
				this.#asked.delete(key);
				console.warn(
					`[devhub] git: whether ${folder} on ${runtime.id} is trusted cannot be told, so it is taken as not trusted:`,
					failureStack(failure),
				);
				return false;
			},
		);
		this.#asked.set(key, { until: now + KEPT_MS, trusted });
		return trusted;
	}

	/** The folder is trusted: git uses its repository's programs. */
	#used(machine: MachineId, folder: string): void {
		// Also what a run before this one said of it.
		this.ports.notices.resolve(noteKey(machine, folder));
		if (this.#without.delete(keyOf(machine, folder))) this.#changed();
	}

	#held(runtime: Runtime, folder: string, names: readonly string[]): void {
		const key = keyOf(runtime.id, folder);
		const before = this.#without.get(key)?.programs ?? [];
		// A command says the hooks it would run and another does not: what is
		// said holds them all.
		const programs = [...new Set([...before, ...names])];
		if (programs.length === before.length) return;
		this.#without.set(key, { runtime, folder, programs });
		this.#changed();
		this.ports.notices.report({
			key: noteKey(runtime.id, folder),
			level: "info",
			summary: `${folder} の Git の設定にあるプログラムを使っていません。`,
			detail: `信頼していないフォルダなので、DevHub の Git は、${withoutPrograms(programs)}動きます。${GIT_WITHOUT_PROGRAMS.message}`,
			// Its cause is that the folder is not trusted. Which programs comes to
			// light one git command at a time, in every run anew, and is no news.
			once: folder,
			actions: trustActions(() => this.ask(runtime.id, folder)),
		});
	}

	#changed(): void {
		this.#listeners.tell();
	}
}

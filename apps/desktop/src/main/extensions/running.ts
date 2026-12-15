/**
 * Main's side of running extensions (`docs/editor-extensions.md`,
 * "Activation and processes"): what the broker may run, the approval, and
 * the extension unpacked in a part's place. Main carries none of the
 * parts' messages.
 *
 * - **What may run** (`config`): each configured extension that is
 *   `enabled`, installed at its configured tag and allowed what that
 *   version asks for (`approvedFor`), with what the lock approved, its
 *   `hosts` grants and its settings over the manifest's defaults. One not
 *   installed or not allowed does not run and asks nothing: Settings ▸
 *   Extensions shows it with its Install or Allow (`service.ts`).
 * - **Delivery** (`deliver`): on this Mac a part runs from the unpacked
 *   directory; elsewhere the locked asset is unpacked by digest
 *   (`deliverExtension`).
 */

import { existsSync, readFileSync } from "node:fs";
import type {
	BrokerConfig,
	BrokerExtension,
} from "../../ipc/extensionBroker.js";
import {
	describeProblems,
	manifestRefusal,
	otherApi,
	parseHostGrants,
} from "../../ipc/extensionManifest.js";
import type { Config } from "../../model/config.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { approvedFor } from "./approval.js";
import { taskKeyConflict } from "./checks.js";
import { deliverExtension } from "./deliver.js";
import { readInstalledManifest, versionDirectory } from "./install.js";
import type { ExtensionLock } from "./lock.js";

export interface RunningExtensionsOptions {
	/** `<userData>/extensions`. */
	readonly root: string;
	readonly lock: () => ExtensionLock;
	readonly config: () => Config["extensions"];
	/** This Mac's runtime id: a part there runs from the unpacked directory. */
	readonly localId: string;
	readonly log: (line: string) => void;
	/**
	 * Why an enabled extension installed at its version does not run (its
	 * directory gone, its manifest not this DevHub's), or `undefined` once
	 * it runs or is not configured: a standing notice of the repository.
	 */
	readonly said: (repository: string, why: string | undefined) => void;
	/**
	 * The person's own commands (`userCommands.ts`), one more extension
	 * that runs on this Mac alone; `undefined` with none.
	 */
	readonly user?: () => BrokerExtension | undefined;
}

interface Runnable {
	readonly extension: BrokerExtension;
	readonly tgz: () => Uint8Array;
	readonly sha256: string;
}

export class RunningExtensions {
	readonly #options: RunningExtensionsOptions;
	/** What `said` last said of each repository that does not run. */
	readonly #notRunning = new Map<string, string>();

	constructor(options: RunningExtensionsOptions) {
		this.#options = options;
	}

	#runnable(): Map<string, Runnable> {
		const found = new Map<string, Runnable>();
		const notRunning = new Map<string, string>();
		for (const [repository, configured] of Object.entries(
			this.#options.config(),
		)) {
			if (!configured.enabled) continue;
			const entry = this.#options.lock().get(repository);
			if (entry?.tag !== configured.version) continue;
			const directory = versionDirectory(
				this.#options.root,
				repository,
				entry.tag,
				entry.sha256,
			);
			if (!existsSync(directory)) {
				notRunning.set(
					repository,
					`${repository} ${entry.tag} は実行されません: ${directory} がありません。${entry.tag} をインストールし直してください`,
				);
				continue;
			}
			const read = readInstalledManifest(directory);
			if (!read.ok) {
				const subject = `${repository} ${entry.tag}`;
				notRunning.set(
					repository,
					otherApi(read.problems) === undefined
						? `${subject} は実行されません: ${describeProblems(read.problems)}`
						: manifestRefusal(read.problems, subject),
				);
				continue;
			}
			const approved = approvedFor(entry, read.manifest);
			// Not allowed yet: Settings ▸ Extensions shows it with its Allow.
			if (approved === null) continue;
			const keyConflict = taskKeyConflict(
				{ repository, manifest: read.manifest },
				[...found.values()].map(({ extension }) => extension),
			);
			if (keyConflict !== undefined) {
				notRunning.set(
					repository,
					`${repository} ${entry.tag} は実行されません: ${keyConflict.message}`,
				);
				continue;
			}
			found.set(repository, {
				extension: {
					repository,
					manifest: read.manifest,
					tag: entry.tag,
					approved,
					grants: [...parseHostGrants(configured.hosts).grants],
					directory,
					secrets: configured.secrets,
				},
				tgz: () => new Uint8Array(readFileSync(`${directory}.tgz`)),
				sha256: entry.sha256,
			});
		}
		this.#sayNotRunning(notRunning);
		const user = this.#options.user?.();
		if (user !== undefined)
			found.set(user.repository, {
				extension: user,
				tgz: () => {
					throw new Error("the person's commands run on this Mac only");
				},
				sha256: user.tag,
			});
		return found;
	}

	/** Each change of what does not run, logged and said once. */
	#sayNotRunning(now: ReadonlyMap<string, string>): void {
		for (const [repository, why] of now) {
			if (this.#notRunning.get(repository) === why) continue;
			this.#notRunning.set(repository, why);
			this.#options.log(why);
			this.#options.said(repository, why);
		}
		for (const repository of [...this.#notRunning.keys()]) {
			if (now.has(repository)) continue;
			this.#notRunning.delete(repository);
			this.#options.said(repository, undefined);
		}
	}

	/** What the broker may run now. */
	config(): BrokerConfig {
		return {
			extensions: [...this.#runnable().values()].map(
				(runnable) => runnable.extension,
			),
		};
	}

	/** The extension's directory on `place`, unpacked there if need be. */
	async deliver(repository: string, place: ToolchainRuntime): Promise<string> {
		const runnable = this.#runnable().get(repository);
		if (runnable === undefined) {
			throw new Error(`${repository} is not installed and enabled`);
		}
		if (place.id === this.#options.localId) {
			return runnable.extension.directory;
		}
		const delivered = await deliverExtension(
			place,
			runnable.sha256,
			runnable.tgz(),
		);
		return delivered.directory;
	}
}

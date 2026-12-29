/**
 * Main's side of running extensions (`docs/extensions.md`,
 * "Activation and processes"): what the broker may run, the approval, and
 * the extension unpacked in a part's place. Main carries none of the
 * parts' messages.
 *
 * - **What may run** (`config`): each configured extension that is
 *   `enabled` and stands as `installed` (`installedExtensions`: at its
 *   configured tag, allowed what that version asks for, and holding nothing
 *   another that runs has), with what the lock approved, its
 *   `hosts` grants and its settings over the manifest's defaults. One not
 *   installed or not allowed does not run and asks nothing: Settings ▸
 *   Extensions shows it with its Install or Allow (`service.ts`).
 * - **Delivery** (`deliver`): on this machine a part runs from the unpacked
 *   directory; elsewhere the locked asset is unpacked by digest
 *   (`deliverExtension`).
 */

import type { MachineId } from "../../model/machineId.js";
import { readFileSync } from "node:fs";
import type {
	BrokerConfig,
	BrokerExtension,
} from "../../ipc/extensionBroker.js";
import { parseHostGrants } from "../../model/extensions/capabilities.js";
import type { Config } from "../../model/config.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { deliverExtension } from "./deliver.js";
import { installedExtensions, keptAsset } from "./installed.js";
import type { ExtensionLock } from "./lock.js";

export interface RunningExtensionsOptions {
	/** `<userData>/extensions`. */
	readonly root: string;
	/** Read when asked for: one that cannot be read is said then (`installedExtensions`). */
	readonly lock: () => ExtensionLock;
	readonly config: () => Config["extensions"];
	/** This Mac's runtime id: a part there runs from the unpacked directory. */
	readonly localId: MachineId;
	readonly log: (line: string) => void;
	/**
	 * Why an enabled extension installed at its version does not run (its
	 * directory gone, its manifest not this DevHub's, another holding what
	 * it takes), or `undefined` once
	 * it runs or is not configured: a standing notice of the repository.
	 */
	readonly said: (repository: string, why: string | undefined) => void;
	/**
	 * The person's own commands (`userCommands.ts`), one more extension
	 * that runs on this machine alone; `undefined` with none.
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
		const config = this.#options.config();
		for (const [repository, stands] of installedExtensions(
			this.#options.root,
			this.#options.lock(),
			config,
		)) {
			const configured = config[repository]!;
			if (!configured.enabled) continue;
			if ("problem" in stands) notRunning.set(repository, stands.problem);
			// Not installed or not allowed yet: Settings ▸ Extensions shows it.
			if (stands.state !== "installed") continue;
			const { entry, manifest, approved, directory } = stands;
			found.set(repository, {
				extension: {
					repository,
					manifest,
					tag: entry.tag,
					approved,
					grants: [...parseHostGrants(configured.hosts).grants],
					directory,
					secrets: configured.secrets,
				},
				tgz: () => new Uint8Array(readFileSync(keptAsset(directory))),
				sha256: entry.sha256,
			});
		}
		this.#sayNotRunning(notRunning);
		const user = this.#options.user?.();
		if (user !== undefined)
			found.set(user.repository, {
				extension: user,
				tgz: () => {
					throw new Error("the person's commands run on this machine only");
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

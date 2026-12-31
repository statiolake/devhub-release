/**
 * Main's side of running extensions (`docs/extensions.md`, "Activation and
 * processes"): what the broker may run, and an extension's files in a part's
 * place.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import type { ExtensionServiceOptions } from "./service.js";
import type { MachineId } from "../../model/machineId.js";
import { readFileSync } from "node:fs";
import type {
	BrokerConfig,
	BrokerExtension,
} from "../../ipc/extensionBroker.js";
import { parseHostGrants } from "../../model/extensions/capabilities.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { deliverExtension } from "./deliver.js";
import { installedExtensions, keptAsset } from "./installed.js";

export interface RunningExtensionsOptions
	extends Pick<ExtensionServiceOptions, "root" | "lock" | "config"> {
	readonly localId: MachineId;
	readonly log: (line: string) => void;
	/**
	 * Why an enabled extension installed at its version does not run, or
	 * `undefined` once it runs or is not configured: a standing notice of the
	 * repository.
	 */
	readonly said: (repository: ExtensionKey, why: string | undefined) => void;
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
	readonly #notRunning = new Map<ExtensionKey, string>();

	constructor(options: RunningExtensionsOptions) {
		this.#options = options;
	}

	#runnable(): Map<ExtensionKey, Runnable> {
		const found = new Map<ExtensionKey, Runnable>();
		const notRunning = new Map<ExtensionKey, string>();
		const config = this.#options.config();
		for (const [repository, stands] of installedExtensions(
			this.#options.root,
			this.#options.lock(),
			config,
		)) {
			const configured = config[repository]!;
			if (!configured.enabled) continue;
			if ("problem" in stands) notRunning.set(repository, stands.problem);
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

	#sayNotRunning(now: ReadonlyMap<ExtensionKey, string>): void {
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

	config(): BrokerConfig {
		return {
			extensions: [...this.#runnable().values()].map(
				(runnable) => runnable.extension,
			),
		};
	}

	async deliver(
		repository: ExtensionKey,
		place: ToolchainRuntime,
	): Promise<string> {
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

/**
 * Main's side of running extensions (XT3; `docs/editor-extensions.md`,
 * "Activation and processes"): what the broker may run, the approval, and
 * the extension unpacked in a part's place. Main carries none of the
 * parts' messages.
 *
 * - **What may run** (`config`): each bundled extension, granted every
 *   capability with no question, and each configured one that is `enabled`
 *   and installed at its configured tag, with what the lock approved for
 *   that version (`approvedFor`), its `hosts` grants and its settings over
 *   the manifest's defaults.
 * - **At DevHub's start** (`installConfigured`): each enabled extension not
 *   installed at its tag is installed (XT2's `installExtension`), and the
 *   broker is told again; a failure is said, never skipped in silence.
 * - **Delivery** (`deliver`): on this Mac a part runs from the unpacked
 *   directory; elsewhere the locked asset is unpacked by digest
 *   (`deliverExtension`).
 */

import { existsSync, readFileSync } from "node:fs";
import type {
	BrokerConfig,
	BrokerExtension,
} from "../../ipc/extensionBroker.js";
import type { JsonValue } from "../../ipc/extensionHost.js";
import {
	parseHostGrants,
	type ExtensionManifest,
} from "../../ipc/extensionManifest.js";
import type { Config } from "../../model/config.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import {
	approvedFor,
	type Approved,
	type ExtensionApproval,
} from "./approval.js";
import type { BundledExtension } from "./bundled.js";
import { deliverExtension } from "./deliver.js";
import {
	installExtension,
	readInstalledManifest,
	versionDirectory,
	type RunGh,
} from "./install.js";
import type { ExtensionLock } from "./lock.js";

export interface RunningExtensionsOptions {
	/** `<userData>/extensions`. */
	readonly root: string;
	readonly lock: () => ExtensionLock;
	readonly gh: RunGh;
	readonly config: () => Config["extensions"];
	readonly bundled: () => readonly BundledExtension[];
	readonly approval: ExtensionApproval;
	/** This Mac's runtime id: a part there runs from the unpacked directory. */
	readonly localId: string;
	readonly log: (line: string) => void;
}

interface Runnable {
	readonly extension: BrokerExtension;
	readonly tgz: () => Uint8Array;
	readonly sha256: string;
}

function settingsOf(
	manifest: ExtensionManifest,
	configured: Readonly<Record<string, unknown>>,
): Record<string, JsonValue> {
	const out: Record<string, JsonValue> = {};
	for (const [name, setting] of Object.entries(manifest.settings)) {
		const value = configured[name];
		out[name] = (value === undefined ? setting.default : value) as JsonValue;
	}
	return out;
}

export class RunningExtensions {
	readonly #options: RunningExtensionsOptions;

	constructor(options: RunningExtensionsOptions) {
		this.#options = options;
	}

	#runnable(): Map<string, Runnable> {
		const found = new Map<string, Runnable>();
		for (const bundled of this.#options.bundled()) {
			found.set(bundled.repository, {
				extension: {
					repository: bundled.repository,
					manifest: bundled.manifest,
					tag: bundled.tag,
					bundled: true,
					approved: null,
					grants: [],
					directory: bundled.directory,
					settings: settingsOf(bundled.manifest, {}),
					secrets: {},
				},
				tgz: () => bundled.tgz(),
				sha256: bundled.sha256,
			});
		}
		for (const [repository, configured] of Object.entries(
			this.#options.config(),
		)) {
			if (!configured.enabled || found.has(repository)) continue;
			const entry = this.#options.lock().get(repository);
			if (entry?.tag !== configured.version) continue;
			const directory = versionDirectory(
				this.#options.root,
				repository,
				entry.tag,
				entry.sha256,
			);
			if (!existsSync(directory)) continue;
			const read = readInstalledManifest(directory);
			if (!read.ok) continue;
			found.set(repository, {
				extension: {
					repository,
					manifest: read.manifest,
					tag: entry.tag,
					bundled: false,
					approved: approvedFor(entry, read.manifest),
					grants: [...parseHostGrants(configured.hosts).grants],
					directory,
					settings: settingsOf(read.manifest, configured.settings),
					secrets: configured.secrets,
				},
				tgz: () => new Uint8Array(readFileSync(`${directory}.tgz`)),
				sha256: entry.sha256,
			});
		}
		return found;
	}

	/** What the broker may run now. */
	config(): BrokerConfig {
		return {
			extensions: [...this.#runnable().values()].map(
				(runnable) => runnable.extension,
			),
		};
	}

	/** The person's answer for the installed version, asked if need be. */
	approve(repository: string): Promise<Approved> {
		const runnable = this.#runnable().get(repository);
		if (runnable === undefined) {
			return Promise.reject(
				new Error(`${repository} is not installed and enabled`),
			);
		}
		const { extension } = runnable;
		return this.#options.approval.approve(
			repository,
			extension.tag,
			extension.manifest,
		);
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

	/**
	 * Each enabled extension not installed at its configured tag, installed;
	 * resolves with whether any was, so the broker is told again.
	 */
	async installConfigured(): Promise<boolean> {
		let any = false;
		const runnable = this.#runnable();
		for (const [repository, configured] of Object.entries(
			this.#options.config(),
		)) {
			if (!configured.enabled || runnable.has(repository)) continue;
			try {
				await installExtension(
					{
						root: this.#options.root,
						lock: this.#options.lock(),
						gh: this.#options.gh,
						others: () =>
							[...this.#runnable().values()].map(({ extension }) => ({
								repository: extension.repository,
								manifest: extension.manifest,
								bundled: extension.bundled,
							})),
					},
					repository,
					configured.version,
				);
				any = true;
			} catch (failure: unknown) {
				this.#options.log(
					`${repository} ${configured.version} could not be installed at start: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
			}
		}
		return any;
	}
}

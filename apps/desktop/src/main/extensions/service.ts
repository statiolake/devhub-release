/**
 * What main knows about the extensions, for the settings window: each
 * configured one (installed or not, its settings checked against its
 * manifest, a newer release), the bundled ones, and installing a tag.
 */

import { existsSync } from "node:fs";
import type { Config } from "../../model/config.js";
import { describeProblems } from "../../ipc/extensionManifest.js";
import type { ExtensionStatusWire } from "../../ipc/extensions.js";
import type { BundledExtension } from "./bundled.js";
import { checkExtensionConfig, type LinkCandidate } from "./checks.js";
import {
	installExtension,
	readInstalledManifest,
	versionDirectory,
	type RunGh,
} from "./install.js";
import type { ExtensionLock } from "./lock.js";
import { UpdateChecker } from "./updates.js";

export interface ExtensionServiceOptions {
	/** `<userData>/extensions`. */
	readonly root: string;
	/** Lazy: a lock that cannot be read is said when asked for, not at startup. */
	readonly lock: () => ExtensionLock;
	readonly gh: RunGh;
	readonly config: () => Config["extensions"];
	readonly bundled: () => readonly BundledExtension[];
}

export class ExtensionService {
	readonly #options: ExtensionServiceOptions;
	readonly #updates: UpdateChecker;

	constructor(options: ExtensionServiceOptions) {
		this.#options = options;
		this.#updates = new UpdateChecker(options.gh);
	}

	/** Every other enabled extension, bundled ones included. */
	#others(): readonly LinkCandidate[] {
		const found: LinkCandidate[] = this.#options.bundled().map((entry) => ({
			repository: entry.repository,
			manifest: entry.manifest,
			bundled: true,
		}));
		for (const [repository, configured] of Object.entries(
			this.#options.config(),
		)) {
			if (!configured.enabled) continue;
			const entry = this.#options.lock().get(repository);
			if (entry?.tag !== configured.version) continue;
			const manifest = readInstalledManifest(
				versionDirectory(
					this.#options.root,
					repository,
					entry.tag,
					entry.sha256,
				),
			);
			if (manifest.ok) {
				found.push({ repository, manifest: manifest.manifest, bundled: false });
			}
		}
		return found;
	}

	/** `devhub --tell extensions forget`: the lock lets go of `repository`. */
	forget(repository: string): boolean {
		return this.#options.lock().forget(repository);
	}

	async status(refresh: boolean): Promise<readonly ExtensionStatusWire[]> {
		const rows: ExtensionStatusWire[] = this.#options
			.bundled()
			.map((entry) => ({
				repository: entry.repository,
				state: "bundled",
				title: entry.manifest.title,
				version: entry.tag,
				enabled: true,
				problems: [],
			}));
		const configured = Object.entries(this.#options.config());
		rows.push(
			...(await Promise.all(
				configured.map(([repository, config]) =>
					this.#row(repository, config, refresh),
				),
			)),
		);
		return rows;
	}

	async #row(
		repository: string,
		config: Config["extensions"][string],
		refresh: boolean,
	): Promise<ExtensionStatusWire> {
		const update = await this.#updates.check(
			repository,
			config.version,
			refresh,
		);
		const base = {
			repository,
			version: config.version,
			enabled: config.enabled,
			...(update.kind === "available" ? { available: update.tag } : {}),
			...(update.kind === "unknown" ? { updateError: update.reason } : {}),
		};
		const locked = this.#options.lock().get(repository);
		if (locked?.tag !== config.version) {
			return { ...base, state: "not-installed", problems: [] };
		}
		const directory = versionDirectory(
			this.#options.root,
			repository,
			locked.tag,
			locked.sha256,
		);
		if (!existsSync(directory)) {
			return {
				...base,
				state: "damaged",
				problems: [`${directory} is gone: install ${config.version} again`],
			};
		}
		const manifest = readInstalledManifest(directory);
		if (!manifest.ok) {
			return {
				...base,
				state: "damaged",
				problems: [describeProblems(manifest.problems)],
			};
		}
		const checked = manifest.manifest;
		return {
			...base,
			state: "installed",
			title: checked.title,
			problems: checkExtensionConfig(checked, config).map(
				(problem) => `${problem.path}: ${problem.message}`,
			),
		};
	}

	async install(
		repository: string,
		tag: string,
	): Promise<readonly ExtensionStatusWire[]> {
		await installExtension(
			{
				root: this.#options.root,
				lock: this.#options.lock(),
				gh: this.#options.gh,
				others: () => this.#others(),
			},
			repository,
			tag,
		);
		return this.status(false);
	}
}

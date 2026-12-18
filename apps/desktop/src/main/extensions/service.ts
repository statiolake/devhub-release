/**
 * What main knows about the extensions, for Settings ▸ Extensions: each
 * configured one (installed or not, allowed or not, its settings checked
 * against its manifest, what its parts are doing, a newer release), and the
 * window's presses: Install (a tag fetched, verified, locked, unpacked),
 * Allow (what that tag asks for, written to the lock) and Retry. Nothing
 * here runs but on a press: DevHub's start installs and asks nothing.
 */

import { existsSync } from "node:fs";
import type { Config } from "../../model/config.js";
import {
	EXTENSION_API_VERSION,
	manifestRefusal,
	otherApi,
} from "../../ipc/extensionManifest.js";
import type { ExtensionInfoWire } from "../../ipc/extensionBroker.js";
import {
	extensionMismatch,
	extensionNotRunning,
	type ExtensionInstalledWire,
	type ExtensionRuntimeWire,
	type ExtensionStatusWire,
	type UpdateAsk,
} from "../../ipc/extensions.js";
import { approvedFor, asked, asks } from "./approval.js";
import { checkExtensionConfig, type LinkCandidate } from "./checks.js";
import {
	InstallRefused,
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
	/** The broker's view of an extension's parts; `undefined` when it has none (no UI host yet). */
	readonly info?: (
		repository: string,
	) => Promise<ExtensionInfoWire | undefined>;
	/** Start a part that failed past the restart rule afresh. */
	readonly retry?: (repository: string) => Promise<void>;
	/** The lock changed (an install, an Allow): the broker and the shell hear it. */
	readonly changed?: () => void;
}

/** What is on this Mac for one configured extension: no network asked. */
type Local = Omit<ExtensionStatusWire, "available" | "updateError" | "runtime">;

export class ExtensionService {
	readonly #options: ExtensionServiceOptions;
	readonly #updates: UpdateChecker;

	constructor(options: ExtensionServiceOptions) {
		this.#options = options;
		this.#updates = new UpdateChecker(options.gh);
	}

	/** Every other enabled extension. */
	#others(): readonly LinkCandidate[] {
		const found: LinkCandidate[] = [];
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
				found.push({ repository, manifest: manifest.manifest });
			}
		}
		return found;
	}

	/** `devhub --tell extensions forget`: the lock lets go of `repository`. */
	forget(repository: string): boolean {
		return this.#options.lock().forget(repository);
	}

	/**
	 * A configured extension's state on this Mac, or `undefined` when the
	 * settings do not name it: what `show_page` of one that does not run says.
	 */
	local(repository: string): Local | undefined {
		const config = this.#options.config()[repository];
		return config === undefined ? undefined : this.#local(repository, config);
	}

	/**
	 * How many enabled extensions wait on a press (Install or Allow): the
	 * one quiet hint on the way to the settings window. A lock that cannot
	 * be read is the window's to say, not this count's.
	 */
	awaiting(): number {
		try {
			return this.mismatched().length;
		} catch {
			return 0;
		}
	}

	/**
	 * Each configured, enabled extension that does not run, with why
	 * (`extensionNotRunning`), in the settings' order: what the command line
	 * names in its place. Throws when the lock cannot be read.
	 */
	notRunning(): readonly {
		readonly repository: string;
		readonly why: string;
	}[] {
		return Object.entries(this.#options.config()).flatMap(
			([repository, config]) => {
				const why = extensionNotRunning(this.#local(repository, config));
				return why === undefined ? [] : [{ repository, why }];
			},
		);
	}

	/**
	 * The declared, enabled extensions whose installed state does not match
	 * the settings (`extensionMismatch`), in the settings' order: what
	 * DevHub's start opens Settings ▸ Extensions for. Throws when the lock
	 * cannot be read.
	 */
	mismatched(): readonly string[] {
		return Object.entries(this.#options.config()).flatMap(
			([repository, config]) =>
				extensionMismatch(this.#local(repository, config)) === undefined
					? []
					: [repository],
		);
	}

	/**
	 * Every configured extension, then each installed one the settings do
	 * not name (`not-in-settings`, at its locked tag).
	 */
	async status(updates: UpdateAsk): Promise<readonly ExtensionStatusWire[]> {
		const config = this.#options.config();
		const configured = await Promise.all(
			Object.entries(config).map(([repository, one]) =>
				this.#row(repository, one, updates),
			),
		);
		const unnamed = this.#options
			.lock()
			.list()
			.filter((entry) => config[entry.repository] === undefined)
			.map(
				(entry): ExtensionStatusWire => ({
					repository: entry.repository,
					state: "not-in-settings",
					version: entry.tag,
					enabled: false,
					problems: [],
				}),
			);
		return [...configured, ...unnamed];
	}

	#local(repository: string, config: Config["extensions"][string]): Local {
		const base = {
			repository,
			version: config.version,
			enabled: config.enabled,
		};
		const locked = this.#options.lock().get(repository);
		if (locked?.tag !== config.version) {
			return {
				...base,
				state: "not-installed",
				...(locked === undefined ? {} : { installedTag: locked.tag }),
				problems: [],
			};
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
				problems: [
					`${directory} がありません: ${config.version} をインストールし直してください`,
				],
			};
		}
		const manifest = readInstalledManifest(directory);
		if (!manifest.ok) {
			return {
				...base,
				// Installing the same version again would not mend another API.
				state: apiState(otherApi(manifest.problems)?.api),
				problems: [
					manifestRefusal(manifest.problems, `${repository} ${config.version}`),
				],
			};
		}
		const checked = manifest.manifest;
		return {
			...base,
			state:
				approvedFor(locked, checked) === null ? "not-allowed" : "installed",
			title: checked.title,
			asks: asks(checked),
			activation: checked.activation,
			problems: checkExtensionConfig(checked, config).map(
				(problem) => `${problem.path}: ${problem.message}`,
			),
		};
	}

	async #row(
		repository: string,
		config: Config["extensions"][string],
		updates: UpdateAsk,
	): Promise<ExtensionStatusWire> {
		const update = await this.#updates.check(
			repository,
			config.version,
			updates,
		);
		const local = this.#local(repository, config);
		const runtime =
			local.state === "installed" && config.enabled
				? await this.#runtime(repository)
				: undefined;
		return {
			...local,
			...(update?.kind === "available" ? { available: update.tag } : {}),
			...(update?.kind === "unknown" ? { updateError: update.reason } : {}),
			...(runtime === undefined ? {} : { runtime }),
		};
	}

	/** The broker's instances, read as one state; no UI host yet is none. */
	async #runtime(
		repository: string,
	): Promise<ExtensionRuntimeWire | undefined> {
		let info: ExtensionInfoWire | undefined;
		try {
			info = await this.#options.info?.(repository);
		} catch {
			return undefined;
		}
		if (info === undefined) return undefined;
		const instances = info.parts.flatMap((part) => part.instances);
		const failed = instances.find(
			(instance) => instance.state === "down" || instance.state === "crashed",
		);
		if (failed !== undefined) {
			return {
				state: "failed",
				...(failed.message === undefined ? {} : { message: failed.message }),
			};
		}
		return instances.some(
			(instance) =>
				instance.state === "running" || instance.state === "starting",
		)
			? { state: "running" }
			: { state: "idle" };
	}

	/**
	 * Install: `tag` fetched, verified against its release's attestation,
	 * locked and unpacked. It does not run until allowed: the answer is what
	 * it asks for, for the window's Allow.
	 */
	async install(
		repository: string,
		tag: string,
	): Promise<ExtensionInstalledWire> {
		const installed = await installExtension(
			{
				root: this.#options.root,
				lock: this.#options.lock(),
				gh: this.#options.gh,
				others: () => this.#others(),
			},
			repository,
			tag,
		);
		// A reinstall of an allowed version runs again at once.
		this.#options.changed?.();
		return {
			repository,
			tag,
			title: installed.manifest.title,
			asks: asks(installed.manifest),
		};
	}

	/** Allow: the installed `tag` is approved what it asks for, in the lock. */
	async allow(
		repository: string,
		tag: string,
	): Promise<readonly ExtensionStatusWire[]> {
		const lock = this.#options.lock();
		const locked = lock.get(repository);
		if (locked?.tag !== tag) {
			throw new Error(
				`${repository} ${tag} is not installed${locked === undefined ? "" : ` (${locked.tag} is)`}: install it first`,
			);
		}
		const manifest = readInstalledManifest(
			versionDirectory(this.#options.root, repository, tag, locked.sha256),
		);
		if (!manifest.ok) {
			throw new InstallRefused(
				manifestRefusal(manifest.problems, `${repository} ${tag}`),
				"invalid",
			);
		}
		lock.recordApproval(repository, asked(manifest.manifest));
		this.#options.changed?.();
		return this.status("daily");
	}

	/** Retry: a part down past the restart rule is started afresh. */
	async retry(repository: string): Promise<readonly ExtensionStatusWire[]> {
		await this.#options.retry?.(repository);
		return this.status("daily");
	}
}

/**
 * DevHub's start, as lazy.nvim's: Settings ▸ Extensions is opened when a
 * declared, enabled extension does not match what is installed
 * (`mismatched`), and its rows say why. Nothing is installed or allowed
 * here: the window's Install / update all is the person's press. A lock
 * that cannot be read opens it too, where it is said; one installed and
 * not in the settings does not. Asked at every start, so a window closed
 * with mismatches left opens again at the next.
 */
export function checkExtensionsAtStart(
	service: Pick<ExtensionService, "mismatched">,
	open: () => void,
	log: (line: string) => void,
): void {
	let mismatched: readonly string[];
	try {
		mismatched = service.mismatched();
	} catch (failure: unknown) {
		log(
			`the extensions' lock cannot be read, so Settings ▸ Extensions is opened to say it: ${failure instanceof Error ? failure.message : String(failure)}`,
		);
		open();
		return;
	}
	if (mismatched.length === 0) return;
	log(
		`not as the settings declare: ${mismatched.join(", ")}; Settings ▸ Extensions is opened`,
	);
	open();
}

/**
 * A version whose manifest does not read: written for an older extension
 * API, for a newer one, or broken.
 */
function apiState(
	api: number | undefined,
): "older-api" | "newer-api" | "damaged" {
	if (api === undefined) return "damaged";
	return api < EXTENSION_API_VERSION ? "older-api" : "newer-api";
}

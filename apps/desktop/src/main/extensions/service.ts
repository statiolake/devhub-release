/**
 * What Settings ▸ Extensions shows of each extension, and its Install, Allow
 * and Retry (`docs/extensions.md`, "Packaging, versions, updates").
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import type { InstallEnvironment } from "./install.js";
import type {
	ExtensionRuntime,
	ExtensionStatus,
} from "../../model/extensions/status.js";
import type { Config } from "../../model/config.js";
import type {
	ExtensionInstalledWire,
	UpdateAsk,
} from "../../ipc/extensions.js";
import {
	extensionMismatch,
	extensionNotRunning,
} from "../../model/extensionStanding.js";
import { failureText } from "../../model/failure.js";
import type { ManifestProblem } from "../../model/extensions/shape.js";
import { asks, titleAsked } from "./approval.js";
import { capabilitiesAsked } from "../../model/extensions/capabilities.js";
import { checkExtensionConfig } from "./checks.js";
import { InstallRefused, installExtension } from "./install.js";
import {
	installedExtensions,
	readVersion,
	type Installed,
} from "./installed.js";
import type { ExtensionLock } from "./lock.js";
import { UpdateChecker } from "./updates.js";
import { Refusal } from "../../model/refusal.js";
import type { NotRunningExtension } from "../../model/commandLineEntries.js";
import type { EnabledExtensions } from "../shell/enabledExtensions.js";
import type { ExtensionRelease } from "../../model/extensions/manifest.js";

export interface ExtensionServiceOptions
	extends Pick<InstallEnvironment, "root" | "gh"> {
	/** Lazy: a lock that cannot be read is said when asked for, not at startup. */
	readonly lock: () => ExtensionLock;
	readonly config: () => Config["extensions"];
	readonly info?: EnabledExtensions["info"];
	readonly retry?: EnabledExtensions["retry"];
	/** The lock changed (an install, an Allow). */
	readonly changed?: () => void;
}

type Local = Omit<ExtensionStatus, "available" | "updateError" | "runtime">;

export class ExtensionService {
	readonly #options: ExtensionServiceOptions;
	readonly #updates: UpdateChecker;

	constructor(options: ExtensionServiceOptions) {
		this.#options = options;
		this.#updates = new UpdateChecker(options.gh);
	}

	#installed(): ReadonlyMap<ExtensionKey, Installed> {
		return installedExtensions(
			this.#options.root,
			this.#options.lock(),
			this.#options.config(),
		);
	}

	#rows(): readonly Local[] {
		const config = this.#options.config();
		return [...this.#installed()].map(([repository, stands]) =>
			local(repository, config[repository]!, stands),
		);
	}

	forget(repository: ExtensionKey): boolean {
		return this.#options.lock().forget(repository);
	}

	local(repository: ExtensionKey): Local | undefined {
		return this.#rows().find((row) => row.repository === repository);
	}

	/** A lock that cannot be read is the window's to say, not this count's. */
	awaiting(): number {
		try {
			return this.mismatched().length;
		} catch {
			return 0;
		}
	}

	/** In the settings' order. Throws when the lock cannot be read. */
	notRunning(): readonly NotRunningExtension[] {
		return this.#rows().flatMap((row) => {
			const why = extensionNotRunning(row);
			return why === undefined
				? []
				: [{ repository: row.repository, reason: why }];
		});
	}

	/**
	 * What DevHub's start opens Settings ▸ Extensions for, in the settings'
	 * order. Throws when the lock cannot be read.
	 */
	mismatched(): readonly string[] {
		return this.#rows().flatMap((row) =>
			extensionMismatch(row) === undefined ? [] : [row.repository],
		);
	}

	/**
	 * Every configured extension, then each installed one the settings do
	 * not name (`not-in-settings`, at its locked tag).
	 */
	async status(updates: UpdateAsk): Promise<readonly ExtensionStatus[]> {
		const config = this.#options.config();
		const configured = await Promise.all(
			this.#rows().map((row) => this.#row(row, updates)),
		);
		const unnamed = this.#options
			.lock()
			.list()
			.filter((entry) => config[entry.repository] === undefined)
			.map(
				(entry): ExtensionStatus => ({
					repository: entry.repository,
					state: "not-in-settings",
					version: entry.tag,
					enabled: false,
					problems: [],
				}),
			);
		return [...configured, ...unnamed];
	}

	async #row(local: Local, updates: UpdateAsk): Promise<ExtensionStatus> {
		const { repository, version, state, enabled } = local;
		const update = await this.#updates.check(repository, version, updates);
		const runtime =
			state === "installed" && enabled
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
		repository: ExtensionKey,
	): Promise<ExtensionRuntime | undefined> {
		const info = await this.#options.info?.(repository);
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

	async install(
		release: ExtensionRelease,
	): Promise<Pick<ExtensionInstalledWire, "title" | "asks">> {
		const config = this.#options.config();
		const installed = await installExtension(
			{
				root: this.#options.root,
				lock: this.#options.lock(),
				gh: this.#options.gh,
				others: () =>
					[...this.#installed().values()].flatMap((stands) =>
						"manifest" in stands && config[stands.entry.repository]?.enabled
							? [stands]
							: [],
					),
			},
			release,
		);
		// A reinstall of an allowed version runs again at once.
		this.#options.changed?.();
		return {
			title: titleAsked(installed.manifest),
			asks: asks(installed.manifest),
		};
	}

	async allow(release: ExtensionRelease): Promise<void> {
		const { repository, tag } = release;
		const lock = this.#options.lock();
		const locked = lock.get(repository);
		if (locked?.tag !== tag) {
			throw new Refusal(
				`${repository} ${tag} is not installed${locked === undefined ? "" : ` (${locked.tag} is)`}: install it first`,
				`${repository} ${tag} はインストールされていません。先にインストールしてください。`,
			);
		}
		const read = readVersion(this.#options.root, locked);
		if (read.kind === "refused")
			throw new InstallRefused(read.refusal.problem, "invalid");
		lock.recordApproval(repository, capabilitiesAsked(read.value.manifest));
		this.#options.changed?.();
	}

	async retry(repository: ExtensionKey): Promise<void> {
		await this.#options.retry?.(repository);
	}
}

/** A lock that cannot be read opens the window too, which says it. */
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
			`the extensions' lock cannot be read, so Settings ▸ Extensions is opened to say it: ${failureText(failure)}`,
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

const said = ({ path, message }: ManifestProblem): string =>
	`${path}: ${message}`;

function local(
	repository: ExtensionKey,
	config: Config["extensions"][string],
	stands: Installed,
): Local {
	const { version, enabled } = config;
	const base = { repository, version, enabled, state: stands.state };
	if (stands.state === "not-installed")
		return {
			...base,
			...(stands.installedTag === undefined
				? {}
				: { installedTag: stands.installedTag }),
			problems: [],
		};
	const why = "problem" in stands ? [stands.problem] : [];
	if (!("manifest" in stands)) return { ...base, problems: why };
	const { manifest } = stands;
	return {
		...base,
		title: titleAsked(manifest),
		asks: asks(manifest),
		activation: manifest.activation,
		problems: [...why, ...checkExtensionConfig(manifest, config).map(said)],
		remarks: stands.unread.map(said),
	};
}

/**
 * What main knows about the extensions, for Settings ▸ Extensions: each
 * configured one (installed or not, allowed or not, its settings checked
 * against its manifest, what its parts are doing, a newer release), and the
 * window's presses: Install (a tag fetched, verified, locked, unpacked),
 * Allow (what that tag asks for, written to the lock) and Retry. Nothing
 * here runs but on a press: DevHub's start installs and asks nothing.
 */

import type {
	ExtensionAsk,
	ExtensionRuntime,
	ExtensionStatus,
} from "../../model/extensions/status.js";
import type { Config } from "../../model/config.js";
import type { ExtensionInfoWire } from "../../ipc/extensionBroker.js";
import type { UpdateAsk } from "../../ipc/extensions.js";
import {
	extensionMismatch,
	extensionNotRunning,
} from "../../model/extensionStanding.js";
import { failureText } from "../../model/failure.js";
import type { ManifestProblem } from "../../model/extensions/shape.js";
import { asked, asks } from "./approval.js";
import { checkExtensionConfig } from "./checks.js";
import { InstallRefused, installExtension, type RunGh } from "./install.js";
import {
	installedExtensions,
	readVersion,
	type Installed,
} from "./installed.js";
import type { ExtensionLock } from "./lock.js";
import { UpdateChecker } from "./updates.js";
import { Refusal } from "../../model/refusal.js";
import type { NotRunningExtension } from "../../model/commandLineEntries.js";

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
type Local = Omit<ExtensionStatus, "available" | "updateError" | "runtime">;

export class ExtensionService {
	readonly #options: ExtensionServiceOptions;
	readonly #updates: UpdateChecker;

	constructor(options: ExtensionServiceOptions) {
		this.#options = options;
		this.#updates = new UpdateChecker(options.gh);
	}

	/** How each configured extension stands on this Mac, now. */
	#installed(): ReadonlyMap<string, Installed> {
		return installedExtensions(
			this.#options.root,
			this.#options.lock(),
			this.#options.config(),
		);
	}

	/** Each configured extension as its row says it, in the settings' order. */
	#rows(): readonly Local[] {
		const config = this.#options.config();
		return [...this.#installed()].map(([repository, stands]) =>
			local(repository, config[repository]!, stands),
		);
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
		return this.#rows().find((row) => row.repository === repository);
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
	notRunning(): readonly NotRunningExtension[] {
		return this.#rows().flatMap((row) => {
			const why = extensionNotRunning(row);
			return why === undefined
				? []
				: [{ repository: row.repository, reason: why }];
		});
	}

	/**
	 * The declared, enabled extensions whose installed state does not match
	 * the settings (`extensionMismatch`), in the settings' order: what
	 * DevHub's start opens Settings ▸ Extensions for. Throws when the lock
	 * cannot be read.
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
	async #runtime(repository: string): Promise<ExtensionRuntime | undefined> {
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
	 * locked and unpacked. It does not run until allowed: the answer is its
	 * title and what it asks for, for the window's Allow.
	 */
	async install(
		repository: string,
		tag: string,
	): Promise<{
		readonly title: string;
		readonly asks: readonly ExtensionAsk[];
	}> {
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
			repository,
			tag,
		);
		// A reinstall of an allowed version runs again at once.
		this.#options.changed?.();
		return {
			title: installed.manifest.title,
			asks: asks(installed.manifest),
		};
	}

	/** Allow: the installed `tag` is approved what it asks for, in the lock. */
	async allow(repository: string, tag: string): Promise<void> {
		const lock = this.#options.lock();
		const locked = lock.get(repository);
		if (locked?.tag !== tag) {
			throw new Refusal(
				`${repository} ${tag} is not installed${locked === undefined ? "" : ` (${locked.tag} is)`}: install it first`,
				`${repository} ${tag} はインストールされていません。先にインストールしてください。`,
			);
		}
		const read = readVersion(this.#options.root, locked);
		if ("problem" in read) throw new InstallRefused(read.problem, "invalid");
		lock.recordApproval(repository, asked(read.manifest));
		this.#options.changed?.();
	}

	/** Retry: a part down past the restart rule is started afresh. */
	async retry(repository: string): Promise<void> {
		await this.#options.retry?.(repository);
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

/** `stands` as the row of `repository` says it. */
function local(
	repository: string,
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
		title: manifest.title,
		asks: asks(manifest),
		activation: manifest.activation,
		problems: [...why, ...checkExtensionConfig(manifest, config).map(said)],
		remarks: stands.unread.map(said),
	};
}

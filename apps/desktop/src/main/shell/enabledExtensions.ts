/**
 * The extensions as the shell has them: which are enabled and which of those
 * have a page, read when they change and never at a publish (it reads the lock
 * and the manifests); how many wait on Install or Allow; and what is said of
 * one that does not run, with the way to Settings ▸ Extensions.
 *
 * What may run is `main/extensions/running.ts`'s, what the settings window
 * knows and presses `main/extensions/service.ts`'s, both made with this, which
 * they tell (`installed`); their hosts are `main/extensionHosts/`'s. A change of any
 * of it is one call, `changed`.
 */

import type { ExtensionTaskEntries } from "../../model/taskCommands.js";
import type { ExtensionStatus } from "../../model/extensions/status.js";
import { failureText } from "../../model/failure.js";
import {
	USER_COMMANDS_FILE,
	USER_COMMANDS_REPOSITORY,
} from "../../model/keybindings.js";
import { settingsPath } from "../../model/menuPath.js";
import type { SettingDeclaration } from "../../model/settingLayers.js";
import type {
	BrokerExtension,
	EditorCommandWire,
	ExtensionInfoWire,
} from "../../ipc/extensionBroker.js";
import {
	extensionCommandWire,
	type FileTreeCommandsWire,
} from "../../ipc/extensionCommands.js";
import { extensionSettingDeclarations } from "../../model/extensions/extensionSettings.js";
import { EXTENSION_CALLS, type UpdateAsk } from "../../ipc/extensions.js";
import {
	extensionNeeds,
	extensionNotRunning,
} from "../../model/extensionStanding.js";
import type { RunningExtensions } from "../extensions/running.js";
import type { ExtensionService } from "../extensions/service.js";
import type { DeclaredRules } from "../extensionHosts/workspaceSettings.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import { changed } from "../pageStates.js";
import { refreshMenu } from "./menu.js";
import { openSettingsWindow } from "./settingsWindow.js";
import type { Notices } from "./notices.js";
import type { NotRunningExtension } from "../../model/commandLineEntries.js";

/** The notice of a `show_page` whose extension is not installed or allowed. */
const extensionSettingsSource = (repository: string): string =>
	`extension-install:${repository}`;

/** What installs the extensions, and what runs them (`installedExtensions.ts`). */
export interface InstalledExtensions {
	readonly service: ExtensionService;
	readonly running: RunningExtensions;
}

export interface EnabledExtensionsPorts {
	readonly notices: Notices;
	/** The Editor pages' extension hosts, once the runtimes run. */
	readonly hosts: () => ExtensionHosts;
	/** The Workspaces' settings are read again under what the extensions declare. */
	readonly rulesChanged: () => Promise<void>;
	/** The Editor pages are told the settings' layers. */
	readonly publishEditorSettings: () => void;
	/**
	 * What the window shows of them follows: the chords that name one, their
	 * pages' tabs, the task entries the action areas offer.
	 */
	readonly follow: () => void;
	/** Made for these, which hear what changes of them. */
	readonly installed: (heard: EnabledExtensions) => InstalledExtensions;
}

const OPEN_EXTENSIONS_LABEL = "拡張機能を開く";

/** An extension's page, as whatever offers it names it. */
export interface ExtensionPageNamed {
	readonly repository: string;
	readonly title: string;
}

/** The enabled extensions, and the telling of what does not run. */
export class EnabledExtensions {
	readonly #ports: EnabledExtensionsPorts;
	/** What installs them, as Settings ▸ Extensions and `devhub --tell extensions` see and press it. */
	readonly service: ExtensionService;
	/** What runs them, for the hosts and the command line. */
	readonly running: RunningExtensions;
	#enabled: readonly BrokerExtension[] = [];
	#pages: readonly ExtensionPageNamed[] = [];
	#awaiting = 0;

	constructor(ports: EnabledExtensionsPorts) {
		this.#ports = ports;
		const { service, running } = ports.installed(this);
		this.service = service;
		this.running = running;
	}

	/** Every enabled extension, in the configuration's order. */
	get enabled(): readonly BrokerExtension[] {
		return this.#enabled;
	}

	/** The page of each that has one. */
	get pages(): readonly ExtensionPageNamed[] {
		return this.#pages;
	}

	/** How many configured ones wait on Install or Allow. */
	get awaiting(): number {
		return this.#awaiting;
	}

	/**
	 * The extensions changed (settings, an install, an Allow): the broker
	 * hears it, and what the window shows of them follows.
	 */
	changed(): void {
		this.#ports.hosts().reconfigure();
		this.#ports
			.rulesChanged()
			.catch(
				this.#ports.notices.sayFailure(
					"拡張機能の変更後にワークスペース設定を読み直す処理",
				),
			);
		this.#read();
		this.#awaiting = this.service.awaiting();
		refreshMenu();
		// An extension that runs now: its "not installed" notice goes.
		for (const extension of this.#pages)
			this.#ports.notices.resolve(
				extensionSettingsSource(extension.repository),
			);
		this.#ports.follow();
		changed(EXTENSION_CALLS.onExtensions);
	}

	#read(): void {
		try {
			const { extensions } = this.running.config();
			this.#pages = extensions.flatMap(({ repository, manifest: { page } }) =>
				page === undefined ? [] : [{ repository, title: page.title }],
			);
			this.#enabled = extensions;
			// Their settings are declarations the pages read.
			this.#ports.publishEditorSettings();
		} catch (failure: unknown) {
			this.#enabled = [];
			this.#ports.publishEditorSettings();
			// A lock that cannot be read: no page, and why is said (the
			// broker says the same of every extension).
			this.#pages = [];
			console.warn(
				`[extensions] no page can be shown: ${failureText(failure)}`,
			);
		}
	}

	/** Each configured or installed, as `devhub --tell extensions` lists them. */
	status(updates: UpdateAsk): Promise<readonly ExtensionStatus[]> {
		return this.service.status(updates);
	}

	/** The lock lets go of `repository`, and whatever ran it is told: whether it held it. */
	forget(repository: string): boolean {
		const forgotten = this.service.forget(repository);
		if (forgotten) this.changed();
		return forgotten;
	}

	/** The extensions' settings now, as declarations (each enabled extension's manifest). */
	settingDeclarations(): SettingDeclaration[] {
		return extensionSettingDeclarations(
			this.#enabled.map((extension) => extension.manifest),
		);
	}

	/** The entries each enabled extension that has some declares, in the configuration's order. */
	#entries<E>(
		of: (
			command: NonNullable<BrokerExtension["manifest"]["command"]>,
		) => readonly E[] | undefined,
	): readonly {
		readonly repository: string;
		readonly entries: readonly E[];
	}[] {
		return this.#enabled.flatMap(({ manifest, repository }) => {
			const entries = (manifest.command && of(manifest.command)) ?? [];
			return entries.length === 0 ? [] : [{ repository, entries }];
		});
	}

	/** The enabled extensions' file tree entries, in the configuration's order. */
	fileTreeCommands(): readonly FileTreeCommandsWire[] {
		return this.#entries((command) => command.fileTree);
	}

	/** The enabled extensions' task entries, in the configuration's order. */
	taskCommands(): readonly ExtensionTaskEntries[] {
		return this.#entries((command) => command.task);
	}

	/** An extension's parts as the broker has them (Settings ▸ Extensions). */
	info(repository: string): Promise<ExtensionInfoWire | undefined> {
		return this.#ports.hosts().info(repository);
	}

	/** Settings ▸ Extensions' Retry. */
	async retry(repository: string): Promise<void> {
		await this.#ports.hosts().retry(repository);
	}

	/** Why an installed extension does not run, as a standing notice (`RunningExtensionsOptions.said`). */
	sayNotRunning(repository: string, why: string | undefined): void {
		const key = `extension-not-running:${repository}`;
		// The person's own file, which is no extension to them: mended in the
		// file `why` names, and in no page of the settings.
		const own = repository === USER_COMMANDS_REPOSITORY;
		this.#ports.notices.stands(key, why, {
			summary: own
				? `自分のコマンド（${USER_COMMANDS_FILE}）を実行できません。`
				: `拡張機能 ${repository} を実行できません。`,
			// The reason, with its way on: no other place need be looked at.
			...(why === undefined ? {} : { detail: why }),
			actions: own
				? []
				: [
						{
							label: OPEN_EXTENSIONS_LABEL,
							run: () => {
								openSettingsWindow("Extensions");
							},
						},
					],
		});
	}

	/**
	 * The configured, enabled extensions that do not run and why: the
	 * command line names each (`commandLineEntries`), never leaves it out.
	 * A lock that cannot be read is said by the running extensions and the
	 * settings window, so here there is none to name.
	 */
	notRunning(): readonly NotRunningExtension[] {
		try {
			return this.service.notRunning();
		} catch {
			return [];
		}
	}

	/**
	 * `show_page` of an extension the settings name that does not run
	 * because it is not installed, not allowed or damaged: said as that,
	 * with a button to Settings ▸ Extensions, where its Install or Allow is.
	 * `false` when it is not such an extension.
	 */
	pointToSettings(repository: string): boolean {
		if (this.#pages.some((one) => one.repository === repository)) return false;
		let local: ReturnType<ExtensionService["local"]>;
		try {
			local = this.service.local(repository);
		} catch {
			// A lock that cannot be read: the window says it.
			local = undefined;
		}
		const why = local === undefined ? undefined : extensionNotRunning(local);
		if (why === undefined) return false;
		const source = extensionSettingsSource(repository);
		// Pressed again: said again, not swallowed as the same condition.
		this.#ports.notices.resolve(source);
		this.#ports.notices.report({
			key: source,
			// The way on is there where a press there mends it; else `why` says it.
			summary:
				local === undefined || extensionNeeds(local.state) === undefined
					? `${why}。`
					: `${why}。${settingsPath("Extensions")} でインストールして許可すると使えます。`,
			actions: [
				{
					label: OPEN_EXTENSIONS_LABEL,
					run: () => {
						this.#ports.notices.resolve(source);
						openSettingsWindow("Extensions");
					},
				},
			],
		});
		return true;
	}

	/** The Editor's ex command of each that has one. */
	editorCommands(): readonly EditorCommandWire[] {
		return this.#enabled.flatMap((extension) => {
			const wire = extensionCommandWire(extension);
			return wire?.ex === undefined
				? []
				: [{ repository: wire.repository, name: wire.name, ex: wire.ex }];
		});
	}

	/**
	 * What the extensions declare of the settings tree; a lock that cannot be
	 * read throws, and who reads the tree keeps what it last read.
	 */
	treeRules(): DeclaredRules {
		return {
			declared: extensionSettingDeclarations(
				this.running.config().extensions.map((extension) => extension.manifest),
			),
		};
	}
}

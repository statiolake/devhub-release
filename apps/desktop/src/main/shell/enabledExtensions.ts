/**
 * The extensions as the shell has them: read when they change and never at a
 * publish (it reads the lock and the manifests).
 *
 * What may run is `main/extensions/running.ts`'s, what the settings window
 * knows and presses `main/extensions/service.ts`'s, both made with this, which
 * they tell (`installed`); their hosts are `main/extensionHosts/`'s. A change
 * of any of it is one call, `changed`.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import type { ExtensionEntries } from "../../model/extensions/manifest.js";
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
import type {
	NotRunningExtension,
	ExtensionPageNamed,
} from "../../model/commandLineEntries.js";

const extensionSettingsSource = (repository: ExtensionKey): string =>
	`extension-install:${repository}`;

export interface InstalledExtensions {
	readonly service: ExtensionService;
	readonly running: RunningExtensions;
}

export interface EnabledExtensionsPorts {
	readonly notices: Notices;
	readonly hosts: () => ExtensionHosts;
	readonly rulesChanged: () => Promise<void>;
	readonly publishEditorSettings: () => void;
	/**
	 * What the window shows of them follows: the chords that name one, their
	 * pages' tabs, the task entries the action areas offer.
	 */
	readonly follow: () => void;
	readonly installed: (heard: EnabledExtensions) => InstalledExtensions;
}

const OPEN_EXTENSIONS_LABEL = "拡張機能を開く";

export class EnabledExtensions {
	readonly #ports: EnabledExtensionsPorts;
	readonly service: ExtensionService;
	readonly running: RunningExtensions;
	#enabled: readonly BrokerExtension[] = [];
	#awaiting = 0;

	constructor(ports: EnabledExtensionsPorts) {
		this.#ports = ports;
		const { service, running } = ports.installed(this);
		this.service = service;
		this.running = running;
	}

	/** In the configuration's order. */
	get enabled(): readonly BrokerExtension[] {
		return this.#enabled;
	}

	get pages(): readonly ExtensionPageNamed[] {
		return this.#enabled.flatMap(({ repository, manifest: { page } }) =>
			page === undefined ? [] : [{ repository, title: page.title }],
		);
	}

	get awaiting(): number {
		return this.#awaiting;
	}

	/** The extensions changed (settings, an install, an Allow). */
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
		for (const extension of this.pages)
			this.#ports.notices.resolve(
				extensionSettingsSource(extension.repository),
			);
		this.#ports.follow();
		changed(EXTENSION_CALLS.onExtensions);
	}

	#read(): void {
		try {
			this.#enabled = this.running.config().extensions;
			this.#ports.publishEditorSettings();
		} catch (failure: unknown) {
			this.#enabled = [];
			this.#ports.publishEditorSettings();
			// The broker says the same of every extension.
			console.warn(
				`[extensions] no page can be shown: ${failureText(failure)}`,
			);
		}
	}

	status(updates: UpdateAsk): Promise<readonly ExtensionStatus[]> {
		return this.service.status(updates);
	}

	forget(repository: ExtensionKey): boolean {
		const forgotten = this.service.forget(repository);
		if (forgotten) this.changed();
		return forgotten;
	}

	settingDeclarations(): SettingDeclaration[] {
		return extensionSettingDeclarations(
			this.#enabled.map((extension) => extension.manifest),
		);
	}

	#entries<E>(
		of: (
			command: NonNullable<BrokerExtension["manifest"]["command"]>,
		) => readonly E[] | undefined,
	): readonly ExtensionEntries<E>[] {
		return this.#enabled.flatMap(({ manifest, repository }) => {
			const entries = (manifest.command && of(manifest.command)) ?? [];
			return entries.length === 0 ? [] : [{ repository, entries }];
		});
	}

	fileTreeCommands(): readonly FileTreeCommandsWire[] {
		return this.#entries((command) => command.fileTree);
	}

	taskCommands(): readonly ExtensionTaskEntries[] {
		return this.#entries((command) => command.task);
	}

	info(repository: ExtensionKey): Promise<ExtensionInfoWire | undefined> {
		return this.#ports.hosts().info(repository);
	}

	async retry(repository: ExtensionKey): Promise<void> {
		await this.#ports.hosts().retry(repository);
	}

	sayNotRunning(repository: ExtensionKey, why: string | undefined): void {
		const key = `extension-not-running:${repository}`;
		// The person's own file, which is no extension to them: mended in the file
		// `why` names.
		const own = repository === USER_COMMANDS_REPOSITORY;
		this.#ports.notices.stands(key, why, {
			kind: "extension-not-running",
			summary: own
				? `自分のコマンド（${USER_COMMANDS_FILE}）を実行できません。`
				: `拡張機能 ${repository} を実行できません。`,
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
	 * `ExtensionService.notRunning`. A lock that cannot be read is said by the
	 * running extensions and the settings window, so here there is none to name.
	 */
	notRunning(): readonly NotRunningExtension[] {
		try {
			return this.service.notRunning();
		} catch {
			return [];
		}
	}

	/**
	 * `show_page` of an extension the settings name that is not installed, not
	 * allowed or damaged: said as that. `false` when it is not such an extension.
	 */
	pointToSettings(repository: ExtensionKey): boolean {
		if (this.pages.some((one) => one.repository === repository)) return false;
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
			kind: "extension-install",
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

	editorCommands(): readonly EditorCommandWire[] {
		return this.#enabled.flatMap((extension) => {
			const wire = extensionCommandWire(extension);
			return wire?.ex === undefined
				? []
				: [{ repository: wire.repository, name: wire.name, ex: wire.ex }];
		});
	}

	/**
	 * Throws when the lock cannot be read
	 * (`WorkspaceSettingsPorts.extensionRules`).
	 */
	treeRules(): DeclaredRules {
		return {
			declared: extensionSettingDeclarations(
				this.running.config().extensions.map((extension) => extension.manifest),
			),
		};
	}
}

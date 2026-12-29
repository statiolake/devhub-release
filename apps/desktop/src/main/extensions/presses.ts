/**
 * What the person pressed in Settings ▸ Extensions (`ExtensionPress`), run
 * here from its first step to its last: installed, allowed, and the version
 * written to `settings.toml` where it is a newer one. The window asks for one
 * thing and draws how far it is (`ExtensionPressedWire`); it may be closed
 * meanwhile. One at a time, in the order they were pressed: each changes the
 * lock, and what may be installed depends on what the ones before left.
 *
 * Nothing is allowed that was not pressed: a tag only installed waits, with
 * what it asks for, for a press of its own.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import type { ExtensionStatus } from "../../model/extensions/status.js";
import {
	isUnderWay,
	type ExtensionPress,
	type ExtensionPressedWire,
	type ExtensionsWire,
	type PressOf,
	type ExtensionStep,
} from "../../ipc/extensions.js";
import { extensionNeeds } from "../../model/extensionStanding.js";
import { failureStack, reasonOf } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import type { RunningSettings } from "../shell/runningSettings.js";
import type { ExtensionService } from "./service.js";
import { oneAtATime } from "../../model/inTurn.js";

export interface ExtensionPressesPorts {
	readonly service: Pick<
		ExtensionService,
		"status" | "local" | "install" | "allow" | "retry"
	>;
	readonly settings: Pick<
		RunningSettings,
		"config" | "change" | "checkWritable"
	>;
	/** What `read` answers changed. */
	readonly changed: () => void;
}

export class ExtensionPresses {
	readonly #ports: ExtensionPressesPorts;
	/** What was pressed on each, until it is done or put away. */
	readonly #pressed = new Map<string, ExtensionPressedWire>();
	readonly #inTurn = oneAtATime();
	/** GitHub is being asked for what a day has made old. */
	#looking = false;

	constructor(ports: ExtensionPressesPorts) {
		this.#ports = ports;
	}

	/**
	 * Each extension as it is on this Mac, which waits for nobody, and what
	 * was pressed. A newer release that GitHub was not asked for today is asked
	 * for, and told when it answers.
	 */
	async read(): Promise<ExtensionsWire> {
		const rows = await this.#ports.service.status("known");
		this.#lookDaily(rows);
		return { rows, pressed: Object.fromEntries(this.#pressed) };
	}

	/** Ask GitHub for newer releases now: the window was opened, or asks again. */
	async look(): Promise<void> {
		this.#looking = true;
		try {
			await this.#ports.service.status("now");
		} finally {
			this.#looking = false;
			this.#ports.changed();
		}
	}

	#lookDaily(rows: readonly ExtensionStatus[]): void {
		if (this.#looking) return;
		this.#looking = true;
		const newer = (of: readonly ExtensionStatus[]) =>
			JSON.stringify(
				of.map((row) => [row.repository, row.available, row.updateError]),
			);
		void this.#ports.service
			.status("daily")
			.then(
				(now) => newer(now) !== newer(rows),
				// Said by the reading that follows, which fails as this did.
				() => false,
			)
			.then((differs) => {
				this.#looking = false;
				if (differs) this.#ports.changed();
			});
	}

	/** Run each press, after those under way; refused whole where one of them is already. */
	press(presses: readonly PressOf[]): void {
		for (const { repository } of presses)
			if (this.#underWay(repository))
				throw new Refusal(
					`${repository} is being worked on: press again once it is done`,
					`${repository} の前の操作がまだ終わっていません。終わってからもう一度押してください。`,
				);
		for (const { repository, press } of presses) {
			this.#stands(repository, { press, stands: "waiting" });
			void this.#inTurn(() => this.#run(repository, press));
		}
	}

	/** 「今はしない」: a tag installed and not allowed stays as it is. */
	putAway(repository: string): void {
		if (this.#underWay(repository)) return;
		this.#stands(repository, undefined);
	}

	#underWay(repository: string): boolean {
		return isUnderWay(this.#pressed.get(repository));
	}

	#stands(repository: string, how: ExtensionPressedWire | undefined): void {
		if (how === undefined) this.#pressed.delete(repository);
		else this.#pressed.set(repository, how);
		this.#ports.changed();
	}

	async #run(repository: string, press: ExtensionPress): Promise<void> {
		const working = (step: ExtensionStep) => {
			this.#stands(repository, { press, stands: "working", step });
		};
		const { service } = this.#ports;
		try {
			switch (press.kind) {
				case "restart":
					working("restart");
					await service.retry(repository);
					break;
				case "install": {
					this.#checkNamed(repository, press);
					working("install");
					const { title, asks } = await service.install({
						repository,
						tag: press.tag,
					});
					this.#stands(repository, { press, stands: "asks", title, asks });
					return;
				}
				case "allow":
					this.#checkNamed(repository, press);
					working("allow");
					await this.#allow(repository, press);
					break;
				case "match": {
					this.#checkNamed(repository, press);
					const row = service.local(repository);
					if (row !== undefined && extensionNeeds(row.state) === "install") {
						working("install");
						await service.install({ repository, tag: press.tag });
					}
					working("allow");
					await service.allow({ repository, tag: press.tag });
					// Said until the last of those pressed with it is through.
					this.#stands(repository, { press, stands: "done" });
					this.#endTogether();
					return;
				}
			}
			this.#stands(repository, undefined);
		} catch (error) {
			if (!(error instanceof Refusal))
				console.error(
					`[devhub] ${press.kind} of the extension ${repository} failed:`,
					failureStack(error),
				);
			this.#stands(repository, {
				press,
				stands: "failed",
				reason: reasonOf(error).shown,
			});
			this.#endTogether();
		}
	}

	/** Once none of 「すべてインストール／更新」 is left to do, what is done says nothing more. */
	#endTogether(): void {
		const together = [...this.#pressed].filter(
			([, { press }]) => press.kind === "match",
		);
		if (together.some(([repository]) => this.#underWay(repository))) return;
		for (const [repository, { stands }] of together)
			if (stands === "done") this.#stands(repository, undefined);
	}

	/**
	 * The press is of what the settings name now. One of a newer version writes
	 * it there once it is allowed, so the file must take it: before anything of
	 * the version in use is replaced.
	 */
	#checkNamed(
		repository: string,
		press: Exclude<ExtensionPress, { kind: "restart" }>,
	): void {
		const { config } = this.#ports.settings;
		const named = config.extensions[repository]?.version;
		if (named === press.tag) return;
		if (named !== undefined && press.kind !== "match" && press.newer === true) {
			this.#ports.settings.checkWritable();
			return;
		}
		throw new Refusal(
			`${SETTINGS_FILE_NAME} names ${named ?? "no version"} of ${repository} now, not ${press.tag}: nothing was changed`,
			`${SETTINGS_FILE_NAME} の指定が変わったため、${press.tag} には何もしていません。今の指定を確かめて、もう一度押してください。`,
		);
	}

	/** Allow it, and have the settings name it. */
	async #allow(
		repository: string,
		{ tag }: Extract<ExtensionPress, { kind: "allow" }>,
	): Promise<void> {
		await this.#ports.service.allow({ repository, tag });
		if (this.#ports.settings.config.extensions[repository]?.version === tag)
			return;
		try {
			await this.#ports.settings.change((config) => {
				const extension = config.extensions[repository];
				return extension === undefined
					? config
					: {
							...config,
							extensions: {
								...config.extensions,
								[repository]: { ...extension, version: tag },
							},
						};
			});
		} catch (error) {
			const why = reasonOf(error);
			throw new Refusal(
				`${repository} ${tag} is installed and allowed, but ${SETTINGS_FILE_NAME} does not name it, so it does not run: ${why.message}`,
				`${tag} はインストールして許可しましたが、${SETTINGS_FILE_NAME} の version を書き換えられなかったため、まだ実行されません。${why.shown}`,
				{ cause: error },
			);
		}
	}
}

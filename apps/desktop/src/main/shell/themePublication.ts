/**
 * Telling the programs in DevHub's terminals which colour theme it wears.
 *
 * The value is `model/publishedTheme.ts`'s; this is its delivery, and the one
 * place that holds the value being delivered:
 *
 * - **the environment**: `environmentFor(machine)` is what every DevHub tmux
 *   server is started with and states with `set-environment -g`
 *   (`TmuxTerminalRuntime.publishSettings`), so a new PTY — a
 *   Workspace's terminal pane, an Agent's —
 *   starts with `DEVHUB_THEME` and the rest;
 * - **the file**: `theme.json` at `themeFilePath`, written whole and renamed
 *   into place, so a watcher never reads half of one;
 * - **the sinks**: whatever else is told — the live tmux servers and the
 *   Editor pages — registered by the controller once it has them.
 *
 * A change is delivered a moment after it happens (`debounceMs`), so moving
 * through the theme picker's preview is one write per pause rather than one
 * per row, and deliveries never overlap: one that arrives while another is
 * going out goes out after it, with the newest value.
 *
 * Nothing here chooses a colorscheme for anyone. See
 * `docs/window-and-pages.md`, "Terminal programs".
 */

import type { MachineId } from "../../model/machineId.js";
import {
	themeEnvironment,
	themeFileText,
	type PublishedTheme,
} from "../../model/publishedTheme.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { InvariantViolation } from "../../model/invariant.js";
import { isThisMachine } from "../../model/machineId.js";
import { inTurn, turnsOver, type Turns } from "../../model/inTurn.js";

export type ThemeSink = (theme: PublishedTheme) => Promise<void>;

export interface ThemePublicationOptions {
	/** `theme.json`, on this Mac. */
	readonly file: string;
	readonly debounceMs?: number;
	/** Write `text` to `path` so that no reader sees a partial file. */
	readonly writeFile?: (path: string, text: string) => Promise<void> | void;
	/** The same, synchronously: the first value, written before any pane. */
	readonly writeFileSync?: (path: string, text: string) => void;
	/** A delivery that failed, for the log. Delivery goes on regardless. */
	readonly onFailure?: (what: string, error: unknown) => void;
}

/** Other programs read it: not the person's alone, as DevHub's own files are. */
function writeTheme(path: string, text: string): void {
	writeFileAtomic(path, text, 0o644);
}

export class ThemePublication {
	readonly #options: ThemePublicationOptions;
	readonly #sinks: { readonly name: string; readonly sink: ThemeSink }[] = [];
	#current: PublishedTheme | undefined;
	#currentText: string | undefined;
	#writtenText: string | undefined;
	#timer: ReturnType<typeof setTimeout> | undefined;
	readonly #deliveries: Turns<this> = new Map();

	constructor(options: ThemePublicationOptions) {
		this.#options = options;
	}

	get file(): string {
		return this.#options.file;
	}

	/** The value being published now, once there is one. */
	current(): PublishedTheme | undefined {
		return this.#current;
	}

	/**
	 * What a new pane on `machine` is given. The file's path only on this
	 * Mac, where the file is.
	 */
	environmentFor(machine: MachineId): Readonly<Record<string, string>> {
		const theme = this.#current;
		if (!theme) return {};
		return themeEnvironment(
			theme,
			isThisMachine(machine) ? this.#options.file : undefined,
		);
	}

	/** Something else to tell, after the file, on every change. */
	addSink(name: string, sink: ThemeSink): void {
		this.#sinks.push({ name, sink });
	}

	/**
	 * Publish this value. The environment answers with it at once; the file
	 * and the sinks are told shortly, and only when it differs from what they
	 * were told last. Answers whether it differed.
	 */
	publish(theme: PublishedTheme): boolean {
		const text = themeFileText(theme);
		if (text === this.#currentText) return false;
		this.#current = theme;
		this.#currentText = text;
		if (this.#writtenText === undefined) {
			// The first value is on disk before this returns, so the file is
			// there by the time the first shell starts and reads
			// `$DEVHUB_THEME_FILE` — a program colouring its first frame from it
			// must never find it missing.
			try {
				(this.#options.writeFileSync ?? writeTheme)(this.#options.file, text);
				this.#writtenText = text;
			} catch (error) {
				this.#options.onFailure?.(this.#options.file, error);
			}
		}
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			void this.#deliver();
		}, this.#options.debounceMs ?? 120);
		return true;
	}

	/** Deliver what is pending now, and wait for every delivery to end. */
	async flush(): Promise<void> {
		if (this.#timer !== undefined) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
			void this.#deliver();
		}
		await turnsOver(this.#deliveries, this);
	}

	/** Stop: nothing pending is delivered. */
	dispose(): void {
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	#deliver(): Promise<void> {
		return inTurn(this.#deliveries, this, () => this.#deliverNow());
	}

	async #deliverNow(): Promise<void> {
		const theme = this.#current;
		const text = this.#currentText;
		if (!theme || text === undefined) return;
		if (text !== this.#writtenText) {
			try {
				await (this.#options.writeFile ?? writeTheme)(this.#options.file, text);
				this.#writtenText = text;
			} catch (error) {
				this.#options.onFailure?.(this.#options.file, error);
			}
		}
		await Promise.all(
			this.#sinks.map(async ({ name, sink }) => {
				try {
					await sink(theme);
				} catch (error) {
					this.#options.onFailure?.(name, error);
				}
			}),
		);
	}
}

let installed: ThemePublication | undefined;

/** Made once, in `bootstrapShell`, before any terminal exists. */
export function installThemePublication(publication: ThemePublication): void {
	if (installed) {
		throw new InvariantViolation("the theme publication is already installed");
	}
	installed = publication;
}

/** Whether there is one: tests build runtimes and controllers without one. */
export function themePublicationIfInstalled(): ThemePublication | undefined {
	return installed;
}

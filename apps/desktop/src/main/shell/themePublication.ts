/**
 * Telling the programs in DevHub's terminals which colour theme it wears
 * (`docs/window-and-pages.md`, "Terminal programs"): the delivery of
 * `model/publishedTheme.ts`'s value, by the environment of a new PTY, the file,
 * and the sinks (the live tmux servers, the Editor pages).
 *
 * A change is delivered a moment after it happens (`debounceMs`), so moving
 * through the theme picker's preview is one write per pause. Deliveries never
 * overlap: one that arrives while another is going out goes out after it, with
 * the newest value.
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
	readonly file: string;
	readonly debounceMs?: number;
	/** So that no reader sees a partial file. */
	readonly writeFile?: (path: string, text: string) => Promise<void> | void;
	readonly writeFileSync?: (path: string, text: string) => void;
	/** For the log. Delivery goes on regardless. */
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

	current(): PublishedTheme | undefined {
		return this.#current;
	}

	/** The file's path only on this Mac, where the file is. */
	environmentFor(machine: MachineId): Readonly<Record<string, string>> {
		const theme = this.#current;
		if (!theme) return {};
		return themeEnvironment(
			theme,
			isThisMachine(machine) ? this.#options.file : undefined,
		);
	}

	addSink(name: string, sink: ThemeSink): void {
		this.#sinks.push({ name, sink });
	}

	/**
	 * The environment answers with it at once; the file and the sinks are told
	 * shortly. Answers whether it differed from what they were told last.
	 */
	publish(theme: PublishedTheme): boolean {
		const text = themeFileText(theme);
		if (text === this.#currentText) return false;
		this.#current = theme;
		this.#currentText = text;
		if (this.#writtenText === undefined) {
			// On disk before this returns, so that a program colouring its first frame
			// from it never finds it missing.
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

	async flush(): Promise<void> {
		if (this.#timer !== undefined) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
			void this.#deliver();
		}
		await turnsOver(this.#deliveries, this);
	}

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

export function installThemePublication(publication: ThemePublication): void {
	if (installed) {
		throw new InvariantViolation("the theme publication is already installed");
	}
	installed = publication;
}

/** Tests build runtimes and controllers without one. */
export function themePublicationIfInstalled(): ThemePublication | undefined {
	return installed;
}

/**
 * The colour theme DevHub wears (`docs/themes.md`), and what is painted from
 * it: the shell's palette (`palette`), and the theme's own colours for its
 * terminals (`wornTheme`).
 */

import type { ShellPalette } from "../../model/palette.js";
import {
	type ThemeKind,
	type AvailableTheme,
	DEFAULT_DARK_THEME,
	DEFAULT_LIGHT_THEME,
	shellPaletteOfTheme,
	ThemeCatalog,
	themeKindOf,
	type CatalogTheme,
	type Theme,
	type ThemeSelection,
} from "../../model/themes/theme.js";
import { InvariantViolation } from "../../model/invariant.js";
import { Refusal } from "../../model/refusal.js";
import { DEFAULT_THEMES } from "../../model/themes/selection.js";

interface Worn {
	readonly theme: CatalogTheme;
	readonly palette: ShellPalette;
}

function worn(theme: CatalogTheme): Worn {
	return {
		theme,
		palette: shellPaletteOfTheme(theme),
	};
}

/**
 * Over what the settings name, until they are next applied: the theme looked at
 * while the Theme: Preview… picker moves (`preview`), or the one it chose
 * (`session`).
 */
export type TemporaryThemeKind = "preview" | "session";

interface Temporary {
	readonly worn: Worn;
	readonly kind: TemporaryThemeKind;
}

export class ShellTheme {
	private catalog!: ThemeCatalog;
	private dark!: Worn;
	private light!: Worn;
	private temporary: Temporary | undefined;
	private changed: (() => void) | undefined;
	private announced: string;
	/** Not yet said, and every one said (each once). */
	private readonly pending: string[] = [];
	private readonly said = new Set<string>();

	constructor(
		private readonly prefersDark: () => boolean,
		selection: ThemeSelection = DEFAULT_THEMES,
		custom: readonly Theme[] = [],
	) {
		this.take(selection, custom);
		this.announced = this.key();
	}

	private take(selection: ThemeSelection, custom: readonly Theme[]): void {
		this.catalog = new ThemeCatalog(custom);
		this.dark = this.read(selection.dark, DEFAULT_DARK_THEME, "dark");
		this.light = this.read(selection.light, DEFAULT_LIGHT_THEME, "light");
	}

	configure(selection: ThemeSelection, custom: readonly Theme[]): void {
		this.take(selection, custom);
		this.temporary = undefined;
		this.announce();
	}

	/**
	 * `undefined`: go back to what the settings name. A name no theme has throws,
	 * and what is worn stays.
	 */
	wearTemporarily(name: string | undefined, kind: TemporaryThemeKind): void {
		if (name === undefined) {
			this.temporary = undefined;
		} else {
			const theme = this.catalog.find(name);
			if (!theme)
				throw new Refusal(
					`No colour theme is called '${name}'.`,
					`「${name}」というカラーテーマはありません。`,
				);
			this.temporary = { worn: worn(theme), kind };
		}
		this.announce();
	}

	available(): readonly AvailableTheme[] {
		return this.catalog.list().map((theme) => ({
			name: theme.name,
			kind: themeKindOf(theme),
			origin: theme.origin,
		}));
	}

	configuredName(): string {
		return this.configured().theme.name;
	}

	temporaryTheme():
		| { readonly name: string; readonly kind: TemporaryThemeKind }
		| undefined {
		const temporary = this.temporary;
		return (
			temporary && { name: temporary.worn.theme.name, kind: temporary.kind }
		);
	}

	wornName(): string {
		return this.current().theme.name;
	}

	wornTheme(): CatalogTheme {
		return this.current().theme;
	}

	appearanceChanged(): void {
		this.announce();
	}

	palette(): ShellPalette {
		return this.current().palette;
	}

	onDidChange(listener: () => void): void {
		if (this.changed) {
			throw new InvariantViolation("the shell theme already has a listener");
		}
		this.changed = listener;
	}

	takeProblems(): readonly string[] {
		return this.pending.splice(0);
	}

	private configured(): Worn {
		return this.prefersDark() ? this.dark : this.light;
	}

	private current(): Worn {
		if (this.temporary) return this.temporary.worn;
		return this.configured();
	}

	private read(name: string, fallback: string, half: ThemeKind): Worn {
		const named = this.catalog.find(name);
		if (named) return worn(named);
		this.problem(
			`No colour theme is called '${name}' (the ${half} half of appearance.theme); DevHub wears '${fallback}' instead.`,
		);
		const instead = this.catalog.find(fallback);
		if (!instead) {
			throw new InvariantViolation(`the built-in theme ${fallback} is missing`);
		}
		return worn(instead);
	}

	private problem(detail: string): void {
		if (this.said.has(detail)) return;
		this.said.add(detail);
		this.pending.push(detail);
	}

	private key(): string {
		return JSON.stringify([this.current().theme, this.palette()]);
	}

	private announce(): void {
		const next = this.key();
		if (next === this.announced) return;
		this.announced = next;
		this.changed?.();
	}
}

let current: ShellTheme | undefined;

export function installShellTheme(theme: ShellTheme): void {
	if (current) {
		throw new InvariantViolation("the shell theme is already installed");
	}
	current = theme;
}

export function shellTheme(): ShellTheme {
	if (!current) {
		throw new InvariantViolation("the shell theme is not installed");
	}
	return current;
}

/** Tests build a window without a theme. */
export function shellThemeIfInstalled(): ShellTheme | undefined {
	return current;
}

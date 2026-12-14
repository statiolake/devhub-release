/**
 * The shell's palette: the colour theme DevHub wears, expressed as tokens.
 *
 * DevHub's chrome is in the same theme as its terminals and its Editor:
 * the one `[appearance] theme` selects. Main derives the four material
 * and ink anchors and the accent from that theme's sixteen colours
 * (`model/themes/theme.ts#shellPaletteOfTheme`) — never by reading CSS out of
 * a view.
 *
 * Only ten colours cross the wire (the anchors and the four severities). Everything else DevHub draws is derived
 * from them in `tokens.css`, and they are mapped to it here, in one place, so that main (which writes the palette into the
 * page's HTML before the first paint) and the page (which updates it when the
 * theme changes) can never disagree about what a palette means.
 */

/** Which half of every `light-dark()` token in `tokens.css` applies. */
export type ShellPaletteBase = "light" | "dark";

export interface ShellPalette {
	readonly base: ShellPaletteBase;
	/** The Workbench's editor background: the ground content is drawn on. */
	readonly surface: string;
	/** The Workbench's side bar: DevHub's Sidebar and titlebar band. */
	readonly chrome: string;
	/** The Workbench's title bar: the window ground behind everything. */
	readonly canvas: string;
	/** The Workbench's foreground: every ink and hairline is derived from it. */
	readonly ink: string;
	/**
	 * The theme's link colour, opaque over the surface: focus rings, the
	 * selected mark, links, and the fill of a primary button.
	 */
	readonly accent: string;
	/** What is drawn on the accent: the button's ink, or the surface. */
	readonly accentInk: string;
	/**
	 * The four severities (`docs/design-language.md`, "Severity"): the
	 * theme's red, yellow, blue and its comment colour, each read at 5:1 on
	 * the surface (4.5:1 on its own wash). The Editor's diagnostics, a notice, a failed tool and a
	 * destructive button are drawn in these, so one error is one red.
	 */
	readonly error: string;
	readonly warning: string;
	readonly info: string;
	readonly hint: string;
}

/**
 * A colour DevHub is willing to put into a stylesheet.
 *
 * The values originate in a theme extension, which is not DevHub's code, and
 * they are written into CSS text before the first paint. Anything that is not
 * plainly a colour is refused rather than escaped: there is no legitimate theme
 * colour this rejects, and no string this accepts can end a declaration.
 */
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s/]+\))$/;

export function isPaletteColor(value: string): boolean {
	return COLOR.test(value);
}

/**
 * The custom properties one palette sets, as CSS declarations.
 *
 * Eleven, and no more: the anchors and the four severities. `tokens.css` already derives every hairline, wash and
 * secondary ink from `--primary`, `--raised`/`--sunken` from `--surface`, and
 * `--focus-ring` and every accent tint from `--accent`, because those
 * relationships are the same on any material — so a theme only has to say
 * where the anchors are and the derivation is untouched. That is also what
 * keeps Increase Contrast working: it adjusts the strengths, in the one place
 * they are written, and a palette never overrides it.
 *
 * `color-scheme` is the most load-bearing: it decides which half of every
 * remaining `light-dark()` token applies — the status colours, the shadows,
 * the ink strengths — so a theme that only flips light to dark is already
 * right after this line alone.
 */
export function paletteVariables(
	palette: ShellPalette,
): ReadonlyArray<readonly [string, string]> {
	return [
		["color-scheme", palette.base],
		["--canvas", palette.canvas],
		["--chrome", palette.chrome],
		["--surface", palette.surface],
		["--primary", palette.ink],
		["--accent", palette.accent],
		["--accent-ink", palette.accentInk],
		["--severity-error", palette.error],
		["--severity-warning", palette.warning],
		["--severity-info", palette.info],
		["--severity-hint", palette.hint],
	];
}

/**
 * The palette as a stylesheet, for a page that has not run any script yet.
 *
 * Main puts this in the page's `<head>` as it serves it, which is what makes
 * the window come up in the theme it quit in instead of flashing a default and
 * correcting itself once the first snapshot arrives.
 */
export function paletteStyleSheet(palette: ShellPalette): string {
	const declarations = paletteVariables(palette)
		.map(([name, value]) => `${name}: ${value};`)
		.join("\n  ");
	return `:root {\n  ${declarations}\n}`;
}

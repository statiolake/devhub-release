/**
 * DevHub's own pages have a scheme of their own, answered out of one directory
 * and nowhere else, so a page of DevHub's is never a `file:` page that could
 * reach the rest of the disk.
 *
 * The host is an origin, not a directory (`model/origins.ts`): all are served
 * from the same one.
 */

import { contentTypeOf } from "../contentTypes.js";
import { PAGE_SCHEME } from "../../model/origins.js";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { electron } from "../electron.js";
import {
	NO_MATERIAL,
	paletteStyleSheet,
	type ShellPalette,
	rootRule,
} from "../../model/palette.js";
import { chromeVariables } from "../../model/windowLayout.js";
import { servedPath } from "../servedPath.js";

export { SHELL_ORIGIN } from "../../model/origins.js";

export function registerShellPageProtocol(
	root: string,
	palette: () => ShellPalette | undefined,
): void {
	electron.protocol.handle(PAGE_SCHEME, async (request) => {
		const url = new URL(request.url);
		const path = servedPath(root, url.pathname);
		if (path === undefined) {
			// Something asked for a file outside the page's own directory: not a mistake
			// to route around.
			throw new Error(
				`${PAGE_SCHEME}: refused ${request.url} — outside the App Shell page directory`,
			);
		}

		const contentType = contentTypeOf(path);
		if (!contentType) {
			throw new Error(`${PAGE_SCHEME}: no content type for ${request.url}`);
		}

		const bytes = await readFile(path);
		const body =
			extname(path).toLowerCase() === ".html"
				? served(bytes.toString("utf8"), palette())
				: bytes;

		return new Response(body, {
			headers: { "content-type": contentType },
		});
	});
}

/**
 * The page with the window's chrome geometry in it (`chromeVariables`), and the
 * palette when there is one, so that the window never shows a colour it is
 * about to change. Without a palette the page keeps the tokens' own light and
 * dark defaults.
 *
 * `data-window-material`: the Sidebar and the title bar are transparent for the
 * window's NSVisualEffectView, whose material follows the *system* appearance.
 * A themed shell must not, so it has no material, and `tokens.css` and
 * `shell.css` paint the same chrome from `--chrome`.
 */
export function served(
	html: string,
	palette: ShellPalette | undefined,
): string {
	const root = "<html ";
	const head = "</head>";
	if (!html.includes(root) || !html.includes(head)) {
		// The page is built from one `index.html`. Without a root element or a head
		// the geometry goes nowhere, and all that shows is a window with no title bar
		// and the wrong colour.
		throw new Error(
			`${PAGE_SCHEME}: the App Shell page has no <html> or </head> to write into`,
		);
	}

	const chrome = `  <style id="devhub-chrome">\n${chromeStyleSheet()}\n  </style>\n`;
	if (!palette) return html.replace(head, `${chrome}  ${head}`);
	const [attribute, value] = NO_MATERIAL;
	return html
		.replace(root, `${root}${attribute}="${value}" `)
		.replace(
			head,
			`${chrome}  <style id="devhub-palette">\n${paletteStyleSheet(palette)}\n  </style>\n  ${head}`,
		);
}

export function chromeStyleSheet(): string {
	return rootRule(chromeVariables());
}

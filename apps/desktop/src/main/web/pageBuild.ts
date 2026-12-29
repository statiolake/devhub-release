/**
 * Which build of the phone's page is which (`docs/web-ui.md`, "When DevHub
 * is another build"): the digest of the page as it was built. It names each
 * of its files by their content (Vite's `[name]-[hash].js`), so any change of
 * what the page is made of is another build, and nothing else is: not the
 * palette it is served wearing, nor DevHub started again.
 *
 * The page is served saying which it is, and says it with all it asks
 * (`PAGE_BUILD`, `ipc/webWire.ts`).
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PAGE_BUILD } from "../../ipc/webWire.js";
import { InvariantViolation } from "../../model/invariant.js";

/** The phone's page, as the build names it. */
export const WEB_PAGE = "web.html";

/** The phone's page as it was built. */
export function builtPage(shellRoot: string): Promise<string> {
	return readFile(join(shellRoot, WEB_PAGE), "utf8");
}

/** The build the page `html` is of. */
export function buildOf(html: string): string {
	return createHash("sha256").update(html).digest("base64url").slice(0, 22);
}

/** The page `html`, saying which build it is of. */
export function sayingItsBuild(html: string): string {
	const end = "</head>";
	if (!html.includes(end))
		throw new InvariantViolation("the phone's page has no head to write into");
	return html.replace(
		end,
		`  <meta name="${PAGE_BUILD}" content="${buildOf(html)}" />\n  ${end}`,
	);
}

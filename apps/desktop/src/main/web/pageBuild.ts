/**
 * Which build of the phone's page is which (`docs/web-ui.md`, "When DevHub is
 * another build"): told of the page as built, so the palette it is served
 * wearing changes nothing.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PAGE_BUILD } from "../../ipc/webWire.js";
import { InvariantViolation } from "../../model/invariant.js";

export const WEB_PAGE = "web.html";

export function builtPage(shellRoot: string): Promise<string> {
	return readFile(join(shellRoot, WEB_PAGE), "utf8");
}

export function buildOf(html: string): string {
	return createHash("sha256").update(html).digest("base64url").slice(0, 22);
}

export function sayingItsBuild(html: string): string {
	const end = "</head>";
	if (!html.includes(end))
		throw new InvariantViolation("the phone's page has no head to write into");
	return html.replace(
		end,
		`  <meta name="${PAGE_BUILD}" content="${buildOf(html)}" />\n  ${end}`,
	);
}

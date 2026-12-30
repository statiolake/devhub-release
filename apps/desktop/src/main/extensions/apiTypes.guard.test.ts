/**
 * The figures the extension API's types tell an author are DevHub's own:
 * a `.d.ts` cannot read a constant, so each is held here to the one DevHub
 * goes by, and a figure told of no constant fails.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEACTIVATE_MS } from "../../ipc/extensionBroker.js";
import { limitLength } from "../../model/amounts.js";
import { MIN_MASKED } from "../../model/redactions.js";
import { IDENTIFY_SOURCE } from "../browser/elementIdentity.js";
import { MAX_FILE_BYTES } from "../editorHost/files.js";
import { BADGE_CHARS } from "../../model/pageBadge.js";
import { MAX_LINK_LENGTH } from "../../model/devhubLink.js";

const TYPES = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../../../../packages/extension-api/devhub.d.ts",
);

const ELEMENT_TEXT = /text\.slice\(0, (\d+)\)/u.exec(IDENTIFY_SOURCE)?.[1];

describe("the figures in the extension API's comments", () => {
	it("are the ones DevHub goes by", () => {
		const said = readFileSync(TYPES, "utf8").replace(/\s+\*?\s*/gu, " ");
		const figures = [
			...said.matchAll(
				/\S+ \S+ \d+ (?:characters|bytes|[KMG]i?B|m?s|seconds?|min(?:utes?)?|hours?|days?)\b/gu,
			),
		].map(([figure]) => figure);
		expect(figures).toEqual([
			`is killed ${limitLength(DEACTIVATE_MS, "en")}`,
			`refused under ${String(MIN_MASKED)} characters`,
			`longer than ${String(MAX_LINK_LENGTH)} characters`,
			`at most ${String(ELEMENT_TEXT)} characters`,
			`there, over ${String(MAX_FILE_BYTES / 1024 / 1024)} MiB`,
			`cut to ${String(BADGE_CHARS)} characters`,
		]);
	});
});

/**
 * No Agent reads what the person has not sent (`docs/drafts.md`): nothing that
 * answers `devhub --tell` can get at the keeper of it (`drafts.ts`), nor at the
 * calls a page reads it by (`ipc/drafts.ts`).
 *
 * Followed over every import, a type's too: what an answer is made of is given
 * to it as an object, and the type of one that has the keeper names it.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	relativeImports,
	sourceFiles,
} from "../../model/sourceImports.testKit.js";
import { isTestSupport } from "../../model/testSupport.testKit.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const files = new Set(sourceFiles().filter((path) => !isTestSupport(path)));
const imports = (path: string): readonly string[] =>
	relativeImports(path).flatMap((each) => {
		const named = each.replace(/\.[jt]sx?$/u, "");
		return [`${named}.ts`, `${named}.tsx`].filter((one) => files.has(one));
	});

/** Everything `entries` name, by any import, and so on. */
function reached(entries: readonly string[]): ReadonlySet<string> {
	const all = new Set(entries);
	// A set gives what is added while it is walked too.
	for (const path of all) for (const each of imports(path)) all.add(each);
	return all;
}

const KEEPER = "main/drafts/drafts.ts";
const PAGES_CALLS = "ipc/drafts.ts";
const holders = (among: Iterable<string>): string[] =>
	[...among].filter(
		(path) => path !== KEEPER && imports(path).includes(KEEPER),
	);
const tell = [...files].filter((path) =>
	/^main\/(?:cli|shell)\/tell\//u.test(path),
);

describe("devhub --tell and what the person has not sent", () => {
	it("is looked for where it is", () => {
		expect(tell).toContain("main/cli/tell/service.ts");
		expect(tell).toContain("main/shell/tell/tellPorts.ts");
		expect(holders(files)).toContain("main/shell/conversationIpc.ts");
		expect(reached(["main/shell/conversationAnswers.ts"])).toContain(KEEPER);
	});

	it("reaches the keeper only through the group's store, which can end a draft and read none", () => {
		const all = reached(tell);
		expect(all).not.toContain(PAGES_CALLS);
		expect(holders(all)).toEqual(["main/group/groupStore.ts"]);
		const store = readFileSync(join(SRC, "main/group/groupStore.ts"), "utf8");
		expect(store.match(/\bDrafts\b(?=[,>])[^>]*/gu)).toEqual(['Drafts, "set"']);
	});

	it("knows no file of theirs: only the keeper names them", () => {
		const naming = [...files].filter((path) =>
			/["'/]unsent(?:\.json|-pictures)["'`]/u.test(
				readFileSync(join(SRC, path), "utf8"),
			),
		);
		expect(naming).toEqual([KEEPER]);
	});
});

/*
 * One page, one entry, one preload, one bridge.
 *
 * A main window is one document (`index.html`, `preload/shell.ts`); Settings,
 * the Task Manager and the Token Manager are windows of their own, each its
 * own page. The preload *is* the enforcement: a member a page does not own
 * is not refused at runtime, it is absent, which TypeScript can say and a
 * running page cannot work around. That only holds while the correspondence
 * holds — so this asserts the lists that have to agree, and the containment
 * rule that makes a bridge a page's own.
 *
 * The failure it exists to catch is quiet in both directions. A page added to
 * `vite.config.ts` and forgotten in `build-preloads.mjs` loads with no
 * `window.devhub` at all; a bridge imported from a second page's module graph
 * is a page spelling members main never meant it to have.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
	readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

/** Every DevHub page, by the name its preload and bridge share. */
const PAGES = [
	"shell",
	"settings",
	"taskManager",
	"tokenManager",
	"pageOverlay",
] as const;

/** Which HTML entry each page is served from, where it is not its own name. */
const ENTRY: Partial<Record<(typeof PAGES)[number], string>> = {
	shell: "index",
	taskManager: "task-manager",
	tokenManager: "token-manager",
	pageOverlay: "page-overlay",
};

const entryOf = (page: string) => ENTRY[page as (typeof PAGES)[number]] ?? page;

/** Each page's entry module, under `src/`. */
const ENTRIES = {
	shell: "shell/main.tsx",
	settings: "settings/main.tsx",
	taskManager: "taskManager/main.tsx",
	tokenManager: "tokenManager/main.tsx",
	pageOverlay: "pageOverlay/main.tsx",
} as const;

/** Where each page names its own bridge, under `src/`. */
const BRIDGES = {
	shell: "shell/window/bridge.ts",
	settings: "settings/client.ts",
	taskManager: "taskManager/client.ts",
	tokenManager: "tokenManager/client.ts",
	pageOverlay: "pageOverlay/client.ts",
} as const;

describe("the pages, and what each of them may say", () => {
	it("has one preload bundle per page", () => {
		const script = read("../../scripts/build-preloads.mjs");
		const listed = /const PAGES = \[([^\]]*)\]/.exec(script)?.[1] ?? "";
		const pages = [...listed.matchAll(/"([^"]+)"/g)].map(([, name]) => name);
		expect(pages.sort()).toEqual([...PAGES].sort());
	});

	it("has one HTML entry per page, and no page without one", () => {
		const config = read("../../vite.config.ts");
		for (const page of PAGES) {
			expect(config).toContain(`${entryOf(page)}.html`);
			expect(read(`../../${entryOf(page)}.html`)).toContain(
				`src="/src/${ENTRIES[page]}"`,
			);
		}
	});

	/**
	 * One document per window: the entries the window's parts were each
	 * loaded from once are gone, and nothing builds them.
	 */
	it("has no entry for a part of the window", () => {
		const config = read("../../vite.config.ts");
		for (const part of [
			"sidebar",
			"agents",
			"pane",
			"toasts",
			"tooltip",
			"side",
			"picker",
			"editor",
		]) {
			expect(config, part).not.toContain(`${part}.html`);
			expect(
				existsSync(
					fileURLToPath(new URL(`../../${part}.html`, import.meta.url)),
				),
				part,
			).toBe(false);
		}
	});

	it("builds a bridge in each preload and exposes it", () => {
		for (const page of PAGES) {
			const preload = read(`./${page}.ts`);
			expect(preload).toContain("contextBridge.exposeInMainWorld");
		}
	});

	/**
	 * A member main answers for the window's document only must be spelled
	 * in its preload and in no other, or the absence is a comment rather than
	 * a fact.
	 *
	 * `cancelPickerLookup` is the case that made this worth asserting. Main
	 * keeps one repository lookup per window and cancels "the one that is
	 * running", so another window's page able to call it could stop a lookup
	 * it never started — a bug with no error in it, because cancelling is a
	 * thing that succeeds quietly.
	 */
	it("spells the picker's cancel in the window's preload and nowhere else", () => {
		const pickerOnly = "cancelPickerLookup";
		expect(read("../ipc/contract.ts")).toContain(pickerOnly);
		for (const page of PAGES) {
			const spelled = read(`./${page}.ts`).includes(pickerOnly);
			expect(
				spelled,
				spelled
					? `the ${page} page can cancel a lookup it never started`
					: "the window's preload does not expose cancelPickerLookup",
			).toBe(page === "shell");
		}
		// `bridge.ts` is shared by every preload, so a member that reached it
		// would reach every page — the same failure by a different route.
		expect(read("./bridge.ts")).not.toContain(pickerOnly);
	});

	/**
	 * The other direction of the same rule: a member the window's bridge
	 * declares must be in its preload, or the document spells a name its
	 * `window.devhub` does not have.
	 *
	 * `openLink` is the case worth pinning. A Sidebar row's tooltip is where
	 * its repository, Issue and pull request are followed — the marks on the
	 * row have no hover — so a document that could spell the call but whose
	 * preload never exposed it would have links that silently do nothing.
	 */
	it("exposes a link to the browser on the window's bridge, which the tooltip draws", () => {
		const contract = read("../ipc/contract.ts");
		const shellBridge = /export interface ShellBridge[\s\S]*?\n}/.exec(
			contract,
		)?.[0];
		expect(shellBridge).toBeDefined();
		expect(read("../shell/tooltip/TooltipApp.tsx")).toContain(
			"shellBridge()\n      .openLink(",
		);
		expect(read("./shell.ts")).toMatch(/^\topenLink,$/mu);
	});

	/**
	 * A conversation is attached by the document that draws it. Main sends
	 * every event of every attached conversation to its attacher, so another
	 * window's page that could attach would be a second reader of every word,
	 * and one that could `send` would be a second place a person's words come
	 * from.
	 */
	it("gives the conversations to the window's document and to no other page", () => {
		const member = "conversationApi";
		for (const page of PAGES) {
			const spelled = read(`./${page}.ts`).includes(member);
			expect(
				spelled,
				spelled
					? `the ${page} page can reach the GUI Agents' conversations`
					: "the window's preload does not expose the conversations",
			).toBe(page === "shell");
		}
		expect(read("./bridge.ts")).not.toContain(member);
	});

	/** No page closes a terminal: that is main's (`Cmd+Q X`, the CLI, exit). */
	it("gives no page a way to close a terminal pane", () => {
		for (const page of PAGES) {
			expect(read(`./${page}.ts`), page).not.toContain("closePaneTerminal");
		}
		expect(read("./bridge.ts")).not.toContain("closePaneTerminal");
	});

	it("reaches each page's bridge from that page's entry and from no other", () => {
		const graphs = new Map<string, ReadonlySet<string>>();
		for (const [page, entry] of Object.entries(ENTRIES)) {
			graphs.set(page, reachableFrom(entry));
		}
		for (const [owner, bridge] of Object.entries(BRIDGES)) {
			for (const [page, graph] of graphs) {
				const reaches = graph.has(bridge);
				expect(
					reaches,
					reaches
						? `the ${page} page reaches the ${owner} page's bridge`
						: `the ${owner} page's entry does not reach its own bridge`,
				).toBe(page === owner);
			}
		}
	});
});

/**
 * Every module under `src/` an entry reaches, following relative imports.
 *
 * Only relative imports, because those are the ones that make a page's graph:
 * a bare specifier is a package. `ipc/` and `model/` are the contract and the
 * model every page shares by design, so they are not followed; nor is
 * `main/`, which a page's code never runs.
 */
function reachableFrom(entry: string): ReadonlySet<string> {
	const exists = (relative: string) =>
		existsSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)));
	const shared = ["ipc/", "model/", "main/"];

	const seen = new Set<string>();
	const queue = [entry];
	while (queue.length > 0) {
		const current = queue.pop();
		if (current === undefined || seen.has(current)) continue;
		seen.add(current);
		const source = read(`../${current}`);
		const here = current.includes("/") ? current.replace(/\/[^/]+$/, "") : "";
		for (const [, specifier] of source.matchAll(
			/(?:from|import)\s*\(?\s*"([^"]+)"/g,
		)) {
			if (!specifier.startsWith(".")) continue;
			const segments = [...(here === "" ? [] : here.split("/"))];
			for (const part of specifier.split("/")) {
				if (part === ".") continue;
				if (part === "..") segments.pop();
				else segments.push(part);
			}
			const target = segments.join("/").replace(/\.js$/, "");
			if (target.startsWith("..")) continue;
			if (shared.some((prefix) => target.startsWith(prefix))) continue;
			for (const extension of ["", ".ts", ".tsx"]) {
				const candidate = `${target}${extension}`;
				if (/\.tsx?$/.test(candidate) && exists(candidate))
					queue.push(candidate);
			}
		}
	}
	return seen;
}

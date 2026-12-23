/*
 * One page, one entry, one preload, one bridge.
 *
 * A main window is one document (`index.html`, `preload/shell.ts`); Settings,
 * the Task Manager and the Token Manager are windows of their own, each its
 * own page. The preload *is* the enforcement: a member a page does not own
 * is not refused at runtime, it is absent, which TypeScript can say and a
 * running page cannot work around. That only holds while the correspondence
 * holds — so this asserts the lists that have to agree, what each page's
 * preload gives it (the preload run, and its bridge read: `exposed.testKit.ts`),
 * and the containment rule that makes a bridge a page's own.
 *
 * The failure it exists to catch is quiet in both directions. A page added to
 * `vite.config.ts` and forgotten in `build-preloads.mjs` loads with no
 * `window.devhub` at all; a bridge imported from a second page's module graph
 * is a page spelling members main never meant it to have.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exposed, fakeElectron, names, partOf } from "./exposed.testKit.js";

vi.mock("electron", () => fakeElectron());

afterEach(() => {
	exposed.clear();
	vi.resetModules();
});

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
	shell: "shell/start.ts",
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

/** What every page has: a way to say it failed, and the theme. */
const EVERY_PAGE = ["onTheme", "raiseFailure"];

/** What the page of a window has besides: whether the window is the key one. */
const EVERY_WINDOW = ["onTheme", "onWindowKey", "raiseFailure"];

/**
 * What the pages beside the window's document have, whole, by the global
 * each is given. A name added to one of their preloads is added here, or it
 * was not meant for that page.
 */
const SLICES = {
	settings: {
		devhub: [...EVERY_WINDOW, "runCommandLine", "writeClipboard"],
		devhubSettings: [
			"acceptPending",
			"change",
			"close",
			"copyDiagnostics",
			"extensions.look",
			"extensions.onExtensions",
			"extensions.press",
			"extensions.putAway",
			"onShowSection",
			"onSnapshot",
			"openLogFolder",
			"recheck",
			"recordKeys",
			"reload",
			"secrets.dismiss",
			"secrets.onSecrets",
			"secrets.openMakeAt",
			"secrets.readAgain",
			"secrets.readApiKeyAgain",
			"secrets.register",
			"secrets.remove",
			"secrets.save",
			"socketApply",
			"socketPreflight",
			"stays",
			"themes",
			"trust.askGitFolder",
			"trust.browse",
			"trust.machines",
			"trust.onGitFolders",
			"trust.onGrants",
			"trust.onUntrusted",
			"trust.revoke",
			"trust.trustParent",
			"trust.trustWaiting",
			"voice.cancelDownload",
			"voice.deleteModel",
			"voice.disable",
			"voice.enable",
			"voice.onSetup",
			"voice.retry",
			"web.onStatus",
			"web.showCode",
			"web.signOutAll",
		],
	},
	taskManager: {
		devhub: [...EVERY_WINDOW, "writeClipboard"],
		devhubTaskManager: [
			"close",
			"copy",
			"kill",
			"reveal",
			"snapshot",
			"stopAgent",
		],
	},
	tokenManager: {
		devhub: [...EVERY_WINDOW, "writeClipboard"],
		devhubTokenManager: ["close", "copyTokens", "tokens"],
	},
	pageOverlay: {
		devhub: EVERY_PAGE,
		devhubPageOverlay: ["act", "onOverlay"],
	},
} as const satisfies Record<
	Exclude<(typeof PAGES)[number], "shell">,
	Record<string, readonly string[]>
>;

/** Each page's preload, by a path the related tests are found by. */
const PRELOADS = {
	shell: () => import("./shell.js"),
	settings: () => import("./settings.js"),
	taskManager: () => import("./taskManager.js"),
	tokenManager: () => import("./tokenManager.js"),
	pageOverlay: () => import("./pageOverlay.js"),
} as const satisfies Record<(typeof PAGES)[number], () => Promise<unknown>>;

/** What a page's preload gives it: the names of each global. */
async function given(
	page: (typeof PAGES)[number],
): Promise<Record<string, readonly string[]>> {
	exposed.clear();
	await PRELOADS[page]();
	return Object.fromEntries(
		[...exposed].map(([key, api]) => [key, names(api)]),
	);
}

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

	for (const page of Object.keys(SLICES) as (keyof typeof SLICES)[])
		it(`gives the ${page} page its own calls and no other`, async () => {
			expect(await given(page)).toEqual(SLICES[page]);
		});

	/**
	 * A member main answers for the window's document only is in its preload
	 * and in no other page's, which the slices above say; these are the ones
	 * that made it worth asserting.
	 *
	 * - `cancelPickerLookup`: main keeps one repository lookup per window and
	 *   cancels "the one that is running", so another page able to call it
	 *   could stop a lookup it never started, a bug with no error in it.
	 * - `openLink`: a Sidebar row's tooltip is where its repository, Issue and
	 *   pull request are followed, so a document whose preload never exposed
	 *   it would have links that silently do nothing.
	 * - `conversation`: main sends every event of every attached conversation
	 *   to its attacher, so another page that could attach would be a second
	 *   reader of every word, and one that could `send` a second place a
	 *   person's words come from.
	 */
	it("gives the window's document what is the window's", async () => {
		const { devhub, ...others } = await given("shell");
		expect(others).toEqual({});
		expect(devhub).toEqual(
			expect.arrayContaining([
				...EVERY_PAGE,
				"cancelPickerLookup",
				"openLink",
				"conversation.attach",
				"conversation.send",
			]),
		);
	});

	/**
	 * No page closes a terminal: that is main's (`Cmd+Q X`, the CLI, exit).
	 * The document's Editor and page hosts are read too, each a bridge of
	 * its own.
	 */
	it("gives no page a way to close a terminal pane", async () => {
		const { devhub } = await given("shell");
		const window_ = exposed.get("devhub");
		for (const spelled of [
			devhub,
			names(partOf(window_, "editor")),
			names(partOf(window_, "pageHost")),
		]) {
			expect(spelled?.length).toBeGreaterThan(5);
			expect(spelled).not.toContain("closePaneTerminal");
		}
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

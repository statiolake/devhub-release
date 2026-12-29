/** A link opened in DevHub's browser, and one that leaves DevHub: what is asked of the person, and what is handed to the system. */

import { nextMoment } from "../../model/waiting.testKit.js";
import {
	aWorkspaceId,
	anAgentId,
	aBrowserTabId,
} from "../../model/ids.testKit.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import {
	FULL_SESSION,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { EventEmitter } from "node:events";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { BrowserPromptWire } from "../../ipc/pageHost.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { opensInTheBrowser } from "./addresses.js";
import { BrowserHost } from "./browserHost.js";
import { hostFor } from "./browserHost.testKit.js";
import type { PagesLaid } from "./pagesLaid.js";

/** What was handed to the system (`shell.openExternal`), in order. */
const handedOut = vi.hoisted((): string[] => []);
vi.mock("../electron.js", () => ({
	electron: {
		shell: {
			openExternal: (url: string) => {
				handedOut.push(url);
				return Promise.resolve();
			},
		},
	},
}));

describe("a link clicked in DevHub", () => {
	it("is a web page for the browser, any other scheme the system's", () => {
		expect(opensInTheBrowser("https://github.com/a/b/issues/1")).toBe(true);
		expect(opensInTheBrowser("http://localhost:3000/")).toBe(true);
		expect(opensInTheBrowser("mailto:someone@example.com")).toBe(false);
		expect(opensInTheBrowser("github.com/a/b")).toBe(false);
	});

	it("opens on the full session, whatever container is in front, or brings forward the tab showing it", async () => {
		const open = vi.fn(async () => undefined);
		const host = hostFor(makeTempDir("devhub-link-"));
		vi.spyOn(host, "browser").mockReturnValue({
			openOrActivate: open,
		} as never);
		vi.spyOn(host, "publish").mockImplementation(() => undefined);
		await host.openLink(aWorkspaceId("w1"), "https://example.com/");
		expect(open).toHaveBeenCalledWith(
			"https://example.com/",
			FULL_SESSION,
			undefined,
		);
	});

	it("is refused by the browser when it is not a web page", async () => {
		const host = hostFor(makeTempDir("devhub-link-"));
		await expect(
			host.openLink(aWorkspaceId("w1"), "mailto:x@example.com"),
		).rejects.toThrow(/not a web page/u);
	});
});

describe("a site's permission", () => {
	const asking = (kept = false) => {
		const host = hostFor(makeTempDir("devhub-permission-"));
		vi.spyOn(host, "publish").mockImplementation(() => undefined);
		vi.spyOn(
			host as unknown as { tabOf(contents: unknown): unknown },
			"tabOf",
		).mockReturnValue({
			browser: { workspaceId: "w1" },
			tab: {
				container: kept ? FULL_SESSION : { kind: "secret", number: 1 },
			},
		});
		const contents = Object.assign(new EventEmitter(), { id: 7, session: {} });
		return {
			contents,
			prompts: () => host.questions.prompts(aWorkspaceId("w1")),
			answer: (word: string) => {
				const [first] = host.questions.prompts(aWorkspaceId("w1"));
				host.questions.answer(aWorkspaceId("w1"), first!.id, { word });
			},
			host,
			ask: (permission: string, file?: string) =>
				host.questions.askPermission(
					contents as unknown as Electron.WebContents,
					[permission],
					"https://a.example.com",
					file,
				).allowed,
			said: (permission: string) =>
				host.questions.heldPermission(
					contents as unknown as Electron.WebContents,
					permission,
					"https://a.example.com",
				),
		};
	};

	it("is one question while it stands, however often the page asks, and one answer until the page is left", async () => {
		const { ask, said, answer, contents, prompts } = asking();
		const all = [ask("geolocation"), ask("geolocation"), ask("camera")];
		expect(prompts()).toHaveLength(2);
		answer("deny");
		expect(await Promise.all(all.slice(0, 2))).toEqual([false, false]);
		answer("once");
		expect(await all[2]).toBe(true);
		expect([said("geolocation"), said("camera"), said("midi")]).toEqual([
			false,
			true,
			undefined,
		]);
		contents.emit("did-navigate");
		expect([said("geolocation"), said("camera")]).toEqual([
			undefined,
			undefined,
		]);
	});

	it("is kept for the site both ways, listed, and taken back", async () => {
		const { ask, answer, host, prompts, said } = asking(true);
		const changed = vi.fn();
		host.sitePermissions.onPermissionsChanged(changed);
		const camera = ask("camera");
		expect(prompts()[0]?.rows.map((one) => one.label)).toEqual([
			"今回だけ許可",
			"このサイトではいつも拒否",
			"このサイトをいつも許可",
			"拒否",
		]);
		answer("never");
		expect(await camera).toBe(false);
		const midi = ask("midi");
		answer("site");
		expect(await midi).toBe(true);
		const site = "https://a.example.com";
		expect(host.sitePermissions.permissions()).toEqual([
			{ site, permission: "camera", allowed: false },
			{ site, permission: "midi", allowed: true },
		]);
		// The site's, not the page's: taking it back is asking again.
		expect(said("camera")).toBeUndefined();
		host.sitePermissions.forgetPermission(site, "camera");
		expect(host.sitePermissions.permissions()).toHaveLength(1);
		expect(changed).toHaveBeenCalledTimes(3);
	});

	it("goes when the last pane that draws it closes, to be asked again when the page asks again", async () => {
		const { ask, host, prompts } = asking();
		const asked = ask("geolocation");
		host.paneClosed(aWorkspaceId("w1"));
		expect(prompts()).toEqual([]);
		await expect(asked).rejects.toThrow("取り下げられた");
		void ask("geolocation");
		expect(prompts()).toHaveLength(1);
	});

	it("asks for each file of its own, and goes with its page", async () => {
		const { ask, contents, prompts } = asking();
		const files = [ask("download", "a.txt"), ask("download", "b.txt")];
		expect(prompts()).toHaveLength(2);
		contents.emit("destroyed");
		expect(prompts()).toEqual([]);
		for (const one of files) await expect(one).rejects.toThrow();
	});
});

describe("a page's dialog, its last pane closed", () => {
	const dialogOf = (agentId?: AgentId) => {
		const host = hostFor(makeTempDir("devhub-dialog-"));
		vi.spyOn(host, "publish").mockImplementation(() => undefined);
		const answered = vi.fn();
		host.questions.askDialog(
			aWorkspaceId("w1"),
			{ id: 3 } as never,
			{
				id: 1,
				type: "confirm",
				site: "https://a.example.com",
				message: "?",
				...(agentId === undefined ? {} : { agentId }),
			} as never,
			answered,
		);
		host.paneClosed(aWorkspaceId("w1"));
		return { host, answered };
	};

	it("is answered with its no, since the page waits on it", async () => {
		const { host, answered } = dialogOf();
		expect(host.questions.prompts(aWorkspaceId("w1"))).toEqual([]);
		await vi.waitFor(() =>
			expect(answered).toHaveBeenCalledWith(false, undefined),
		);
	});

	it("stands where an Agent may answer it", () => {
		expect(
			dialogOf(anAgentId("a1")).host.questions.prompts(aWorkspaceId("w1")),
		).toHaveLength(1);
	});
});

describe("a URL handed outside DevHub", () => {
	/** What a Workspace's pane has to ask, in order. */
	const promptsOf = (host: BrowserHost, id: WorkspaceId) =>
		host.questions.prompts(id);

	it("asks the person for another app's scheme, and refuses a local file, a document made of text and DevHub's own", async () => {
		const host = hostFor(makeTempDir("devhub-outside-"));
		vi.spyOn(host, "publish").mockImplementation(() => undefined);
		// A browser with no tab: the question is asked in a blank one it opens.
		const opened: string[] = [];
		let front: { id: number } | undefined;
		(host as unknown as { browsers: Map<string, unknown> }).browsers.set("w1", {
			activeTab: () => front,
			openTab: async (url: string) => {
				opened.push(url);
				front = { id: 1 };
				return front;
			},
		});
		await host.questions.askExternal(
			aWorkspaceId("w1"),
			"zoommtg://zoom.us/join?confno=1",
		);
		expect(opened).toEqual(["about:blank"]);
		expect(
			promptsOf(host, aWorkspaceId("w1")).map((one) => one.subject),
		).toEqual([{ kind: "external", url: "zoommtg://zoom.us/join?confno=1" }]);
		for (const url of [
			"file:///etc/passwd",
			"data:text/html,<p>x</p>",
			"javascript:alert(1)",
			"devhub-app://shell/index.html",
		])
			await expect(
				host.questions.askExternal(aWorkspaceId("w1"), url),
				url,
			).rejects.toThrow();
		expect(promptsOf(host, aWorkspaceId("w1"))).toHaveLength(1);
		expect(handedOut).toEqual([]);
	});

	const urlsOf = (prompts: readonly BrowserPromptWire[]) =>
		prompts.map(({ subject }) =>
			subject.kind === "external" ? subject.url : undefined,
		);

	describe("the question and the act are one path", () => {
		const ZOOM = "zoommtg://zoom.us/join?confno=1";
		type Inside = {
			browsers: Map<string, unknown>;
			laid: PagesLaid;
			showFront(workspaceId: WorkspaceId, focus: boolean): void;
		};
		const asking = () => {
			handedOut.length = 0;
			const host = hostFor(makeTempDir("devhub-outside-"));
			const inside = host as unknown as Inside;
			vi.spyOn(host, "publish").mockImplementation(() => undefined);
			const shown: string[] = [];
			vi.spyOn(inside, "showFront").mockImplementation((id) => {
				shown.push(id);
			});
			const opened: string[] = [];
			for (const id of ["w1", "w2"]) {
				let front: { id: number } | undefined;
				inside.browsers.set(id, {
					activeTab: () => front,
					openTab: async (url: string) => {
						opened.push(`${id} ${url}`);
						front = { id: 1 };
						return front;
					},
				});
			}
			const waiting = (id: WorkspaceId) => promptsOf(host, id);
			const answer = async (id: WorkspaceId, allow: boolean) => {
				await host.act(id, {
					kind: "answer-prompt",
					id: waiting(id)[0]!.id,
					word: allow ? "open" : "deny",
				});
				// The asker hears its answer once this turn is over.
				await nextMoment();
			};
			return { host, inside, shown, opened, waiting, answer };
		};

		it("opens nothing before a yes, exactly once on it, and nothing on a cancel", async () => {
			const { host, waiting, answer } = asking();
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM);
			expect(handedOut).toEqual([]);
			await answer(aWorkspaceId("w1"), true);
			expect(handedOut).toEqual([ZOOM]);
			expect(waiting(aWorkspaceId("w1"))).toEqual([]);
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM);
			await answer(aWorkspaceId("w1"), false);
			expect(handedOut).toEqual([ZOOM]);
			expect(waiting(aWorkspaceId("w1"))).toEqual([]);
		});

		it("is one question however it is asked again before the answer: twice at once with no tab yet, by the page too, from another Workspace", async () => {
			const { host, shown, opened, waiting, answer } = asking();
			await Promise.all([
				host.questions.askExternal(aWorkspaceId("w1"), ZOOM),
				host.questions.askExternal(aWorkspaceId("w1"), ZOOM, "page"),
			]);
			await host.questions.askExternal(aWorkspaceId("w2"), ZOOM);
			expect(opened).toEqual(["w1 about:blank"]);
			expect(waiting(aWorkspaceId("w1"))).toHaveLength(1);
			expect(waiting(aWorkspaceId("w2"))).toEqual([]);
			// Asked again from the other Workspace: shown where it waits.
			expect(shown.at(-1)).toBe("w1");
			await answer(aWorkspaceId("w1"), true);
			expect(handedOut).toEqual([ZOOM]);
			expect(waiting(aWorkspaceId("w1"))).toEqual([]);
		});

		it("does not ask when a page asks by itself about what the person answered, until the person acts; their own click in DevHub is asked", async () => {
			const { host, waiting, answer } = asking();
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM, "page");
			await answer(aWorkspaceId("w1"), true);
			// The launcher page tries again by itself: it is open already.
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM, "page");
			await host.questions.askExternal(aWorkspaceId("w2"), ZOOM, "page");
			expect(waiting(aWorkspaceId("w1"))).toEqual([]);
			expect(waiting(aWorkspaceId("w2"))).toEqual([]);
			expect(handedOut).toEqual([ZOOM]);
			// The person presses in the page: the link they follow is asked.
			host.questions.personActed();
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM, "page");
			expect(waiting(aWorkspaceId("w1"))).toHaveLength(1);
			await answer(aWorkspaceId("w1"), false);
			// Declined, and the page tries again by itself: not asked either.
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM, "page");
			expect(waiting(aWorkspaceId("w1"))).toEqual([]);
			// The same link clicked in DevHub is the person's: asked, never
			// opened without the yes.
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM);
			expect(waiting(aWorkspaceId("w1"))).toHaveLength(1);
			expect(handedOut).toEqual([ZOOM]);
		});

		it("is one question per tab's page, however many links it tries by itself, and never takes the keys", async () => {
			const { host, inside, shown, waiting, answer } = asking();
			const focused: boolean[] = [];
			vi.spyOn(inside, "showFront").mockImplementation((id, focus) => {
				shown.push(id);
				focused.push(focus);
			});
			// A Slack tab opened again at start: a new deep link each try.
			await host.questions.askExternal(
				aWorkspaceId("w1"),
				"slack://open?t=1",
				"page",
				aBrowserTabId(7),
			);
			await host.questions.askExternal(
				aWorkspaceId("w1"),
				"slack://open?t=2",
				"page",
				aBrowserTabId(7),
			);
			await host.questions.askExternal(
				aWorkspaceId("w1"),
				"slack://open?t=3",
				"page",
				aBrowserTabId(7),
			);
			expect(urlsOf(waiting(aWorkspaceId("w1")))).toEqual(["slack://open?t=1"]);
			expect(focused).toEqual([false]);
			// Another tab's page is a question of its own.
			await host.questions.askExternal(
				aWorkspaceId("w1"),
				"slack://other",
				"page",
				aBrowserTabId(8),
			);
			expect(waiting(aWorkspaceId("w1"))).toHaveLength(2);
			await answer(aWorkspaceId("w1"), false);
			// Declined, and the page tries another link by itself: not asked.
			await host.questions.askExternal(
				aWorkspaceId("w1"),
				"slack://open?t=4",
				"page",
				aBrowserTabId(7),
			);
			expect(urlsOf(waiting(aWorkspaceId("w1")))).toEqual(["slack://other"]);
			expect(handedOut).toEqual([]);
			// The person acts in a page: the tab's next link is asked.
			host.questions.personActed();
			await host.questions.askExternal(
				aWorkspaceId("w1"),
				"slack://open?t=5",
				"page",
				aBrowserTabId(7),
			);
			expect(waiting(aWorkspaceId("w1"))).toHaveLength(2);
			expect(handedOut).toEqual([]);
		});

		it("is answered by its own Workspace's pane only, with a word it has", async () => {
			const { host, waiting } = asking();
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM);
			const { id } = waiting(aWorkspaceId("w1"))[0]!;
			await host.act(aWorkspaceId("w2"), {
				kind: "answer-prompt",
				id,
				word: "open",
			});
			await host.act(aWorkspaceId("w1"), {
				kind: "answer-prompt",
				id,
				word: "yes",
			});
			expect(waiting(aWorkspaceId("w1"))).toHaveLength(1);
			expect(handedOut).toEqual([]);
		});

		it("goes with its Workspace, answered by nobody: the link can be asked about again", async () => {
			const { host, inside, waiting } = asking();
			await host.questions.askExternal(aWorkspaceId("w1"), ZOOM);
			const browser = inside.browsers.get("w1") as { dispose(): void };
			browser.dispose = () => undefined;
			vi.spyOn(inside.laid, "relay").mockImplementation(() => undefined);
			host.forget(aWorkspaceId("w1"));
			await nextMoment();
			expect(waiting(aWorkspaceId("w1"))).toEqual([]);
			expect(handedOut).toEqual([]);
			await host.questions.askExternal(aWorkspaceId("w2"), ZOOM);
			expect(waiting(aWorkspaceId("w2"))).toHaveLength(1);
		});

		it("is never asked when the question cannot be shown, and can be asked again", async () => {
			const { host, inside, waiting } = asking();
			inside.browsers.set("w1", {
				activeTab: () => undefined,
				openTab: async () => {
					throw new Error("no tab");
				},
			});
			await expect(
				host.questions.askExternal(aWorkspaceId("w1"), ZOOM),
			).rejects.toThrow("no tab");
			await host.questions.askExternal(aWorkspaceId("w2"), ZOOM);
			expect(waiting(aWorkspaceId("w2"))).toHaveLength(1);
			expect(handedOut).toEqual([]);
		});
	});

	describe("システムブラウザで開く on a tab", () => {
		const localFiles = (folder: string): BrowserContainer => ({
			kind: "local",
			number: 1,
			folder,
		});
		const host = () => hostFor(makeTempDir("devhub-system-"));
		const toSystemBrowser = (
			on: BrowserHost,
			url: string,
			container: BrowserContainer = FULL_SESSION,
		) =>
			(
				on as unknown as {
					toSystemBrowser: (
						url: string,
						container: BrowserContainer,
					) => Promise<void>;
				}
			).toSystemBrowser(url, container);

		it("hands over a web page, and a local folder's HTML file inside it as its real file", async () => {
			handedOut.length = 0;
			const root = realpathSync(makeTempDir("devhub-site-"));
			mkdirSync(join(root, "pages"));
			writeFileSync(join(root, "pages", "a.html"), "<p>a</p>");
			symlinkSync(join(root, "pages"), join(root, "inner"));
			const on = host();
			const site = localFiles(root);
			await toSystemBrowser(on, "https://example.com/");
			await toSystemBrowser(
				on,
				pathToFileURL(join(root, "inner", "a.html")).href,
				site,
			);
			expect(handedOut).toEqual([
				"https://example.com/",
				pathToFileURL(join(root, "pages", "a.html")).href,
			]);
		});

		it("refuses a local file outside the folder, one not HTML, one in no local profile, and what is never handed out", async () => {
			handedOut.length = 0;
			const base = realpathSync(makeTempDir("devhub-site-"));
			const root = join(base, "site");
			mkdirSync(root);
			writeFileSync(join(root, "run.command"), "#!/bin/sh");
			writeFileSync(join(root, "a.html"), "<p>a</p>");
			writeFileSync(join(base, "out.html"), "<p>out</p>");
			symlinkSync(join(base, "out.html"), join(root, "link.html"));
			const on = host();
			const site = localFiles(root);
			for (const [url, container] of [
				[pathToFileURL(join(root, "link.html")).href, site],
				[pathToFileURL(join(base, "out.html")).href, site],
				[pathToFileURL(join(root, "run.command")).href, site],
				[pathToFileURL(join(root, "a.html")).href, FULL_SESSION],
				["data:text/html,<p>x</p>", FULL_SESSION],
				["about:srcdoc", FULL_SESSION],
				["", FULL_SESSION],
				["devhub-app://shell/index.html", FULL_SESSION],
				["zoommtg://zoom.us/join", FULL_SESSION],
			] as const)
				await expect(
					toSystemBrowser(on, url, container),
					url,
				).rejects.toThrow();
			expect(handedOut).toEqual([]);
		});
	});
});

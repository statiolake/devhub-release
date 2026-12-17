/**
 * The person's comments on a page (`comments.ts`, `browserComments.ts`):
 * the message they are sent as, what is kept and how much, and an element
 * the page no longer has being detached — never dropped.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/testTemp.js";

vi.mock("../electron.js", () => ({ electron: {} }));

import { BrowserComments, type CommentsPorts } from "./browserComments.js";
import { CommentPins } from "./commentPins.js";
import {
	addRefusal,
	commentsMessage,
	keptComments,
	MAX_COMMENTS,
	onPage,
	readComments,
	type BrowserComment,
} from "./comments.js";
import type { Located } from "./elementIdentity.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

const comment = (
	id: string,
	more: Partial<BrowserComment> = {},
): BrowserComment => ({
	id,
	url: "https://app.example.test/settings#top",
	title: "Settings",
	selector: `[data-testid="${id}"]`,
	xpath: `/html/body/button[${id.length}]`,
	tag: "button",
	text: "Save",
	box: { x: 10.4, y: 20.6, width: 120, height: 40 },
	comment: "",
	at: 1,
	...more,
});

describe("the message the comments go as", () => {
	it("lists each comment with what finds its element again, and which picture is it", () => {
		const text = commentsMessage(
			[
				comment("a", {
					comment: "このボタンの余白を詰めて",
					screenshot: "/x/a.jpg",
				}),
				comment("b", { comment: "line one\nline two" }),
				comment("c", { screenshot: "/x/c.jpg", text: "" }),
			],
			new Set(["b"]),
		);
		expect(text).toBe(
			[
				"The person commented on 3 elements in DevHub's browser:",
				"",
				"1. このボタンの余白を詰めて",
				"   - Page: https://app.example.test/settings#top (Settings)",
				'   - Element: <button> "Save"',
				'   - CSS selector: `[data-testid="a"]`',
				"   - XPath: `/html/body/button[1]`",
				"   - Box: x 10, y 21, 120×40 (CSS px in the viewport, when picked)",
				"   - Picture: 1 of the attached",
				"",
				"2. ",
				"   > line one",
				"   > line two",
				"   - Page: https://app.example.test/settings#top (Settings)",
				'   - Element: <button> "Save"',
				'   - CSS selector: `[data-testid="b"]`',
				"   - XPath: `/html/body/button[1]`",
				"   - Box: x 10, y 21, 120×40 (CSS px in the viewport, when picked)",
				"   - Not found on the page any more (it changed since the pick): the selector and XPath are as they were",
				"",
				"3. (no comment: this element as context)",
				"   - Page: https://app.example.test/settings#top (Settings)",
				"   - Element: <button>",
				'   - CSS selector: `[data-testid="c"]`',
				"   - XPath: `/html/body/button[1]`",
				"   - Box: x 10, y 21, 120×40 (CSS px in the viewport, when picked)",
				"   - Picture: 2 of the attached",
			].join("\n"),
		);
		expect(commentsMessage([comment("a")])).toMatch(
			/^The person commented on an element/u,
		);
	});
});

describe("what is kept", () => {
	it("keeps the full session's, at most MAX_COMMENTS a Workspace, and reads back only comments", () => {
		const many = Array.from({ length: MAX_COMMENTS + 5 }, (_, n) =>
			comment(`c${String(n)}`),
		);
		const kept = keptComments(
			new Map([
				["w1", [comment("s", { secret: true }), ...many]],
				["w2", [comment("s2", { secret: true })]],
			]),
		);
		expect(Object.keys(kept)).toEqual(["w1"]);
		expect(kept["w1"]).toHaveLength(MAX_COMMENTS);
		expect(kept["w1"]!.some((one) => one.secret === true)).toBe(false);
		const read = readComments(
			JSON.parse(
				JSON.stringify({
					...kept,
					w3: [{ id: "broken" }, comment("ok")],
					w4: "nonsense",
				}),
			),
		);
		expect(read["w1"]).toHaveLength(MAX_COMMENTS);
		expect(read["w3"]!.map((one) => one.id)).toEqual(["ok"]);
		expect(read["w4"]).toBeUndefined();
		expect(readComments(null)).toEqual({});
		expect(addRefusal(MAX_COMMENTS - 1)).toBeUndefined();
		expect(addRefusal(MAX_COMMENTS)).toMatch(/send them or remove some/u);
	});

	it("a comment is on the same page whatever its fragment or trailing slash", () => {
		expect(onPage(comment("a"), "https://app.example.test/settings/")).toBe(
			true,
		);
		expect(onPage(comment("a"), "https://app.example.test/other")).toBe(false);
		expect(onPage(comment("a"), "about:blank")).toBe(false);
	});
});

/** A tab and its browser as the comments see them: where each element is, as `found` says. */
function fakeBrowser(url: string, found: () => Located[]) {
	const drawn: unknown[] = [];
	const tab = {
		container: 0,
		zoom: 1,
		contents: {
			isDestroyed: () => false,
			getURL: () => url,
			getTitle: () => "Settings",
			isLoading: () => false,
		},
		mux: {
			devhub: async (method: string) => {
				if (method === "Page.getFrameTree")
					return { frameTree: { frame: { id: "F" } } };
				if (method === "Page.createIsolatedWorld")
					return { executionContextId: 7 };
				if (method === "Runtime.callFunctionOn")
					return { result: { value: found() } };
				return {};
			},
			listen: () => () => undefined,
		},
	};
	// The real pins, over this tab on screen: what they say is what is drawn.
	const pins = new CommentPins((said) => drawn.push(said));
	pins.place(tab as never, true);
	const browser = {
		pageShown: () => tab,
		activeTab: () => tab,
		handedOut: () => true,
		pins,
	} as unknown as WorkspaceBrowserImpl;
	return { browser, drawn };
}

function host(
	browser: WorkspaceBrowserImpl,
	kept: Record<string, BrowserComment[]>,
	options: { readonly target?: boolean } = {},
) {
	const folder = join(makeTempDir("devhub-comments-"), "pictures");
	const delivered: {
		agentId: string;
		text: string;
		pictures: readonly string[];
		done: (ok: boolean) => void;
	}[] = [];
	const saved: Record<string, BrowserComment[]>[] = [];
	const ports: CommentsPorts = {
		folder,
		browser: () => browser,
		existing: () => browser,
		publish: () => undefined,
		showChrome: () => undefined,
		target: () =>
			options.target === false
				? undefined
				: { agentId: "a1", name: "claude 1" },
		deliver: (agentId, text, pictures, done) =>
			delivered.push({ agentId, text, pictures, done }),
		save: (all) => saved.push(keptComments(all)),
	};
	const comments = new BrowserComments(ports, kept);
	return { comments, delivered, saved, folder };
}

describe("the comments of a Workspace", () => {
	it("draws the list as it is: a deleted comment's outline goes at once, the last one's too (#200)", async () => {
		const { browser, drawn } = fakeBrowser(
			"https://app.example.test/settings",
			() => [
				{ x: 5, y: 6, width: 10, height: 10 },
				{ x: 1, y: 2, width: 3, height: 4 },
			],
		);
		const { comments } = host(browser, { w1: [comment("a"), comment("b")] });
		await comments.locate("w1", browser);
		expect(drawn.at(-1)).toEqual([
			{ n: 1, rect: { x: 5, y: 6, width: 10, height: 10 } },
			{ n: 2, rect: { x: 1, y: 2, width: 3, height: 4 } },
		]);
		comments.remove("w1", "a");
		// Numbered as the list now is, with no measurement in between.
		expect(drawn.at(-1)).toEqual([
			{ n: 1, rect: { x: 1, y: 2, width: 3, height: 4 } },
		]);
		comments.remove("w1", "b");
		expect(drawn.at(-1)).toEqual([]);
	});

	it("an element the page no longer has is detached: listed, sent, said — never dropped", async () => {
		let found: Located[] = [{ x: 5, y: 6, width: 10, height: 10 }, null];
		const { browser, drawn } = fakeBrowser(
			"https://app.example.test/settings",
			() => found,
		);
		const { comments, delivered } = host(browser, {
			w1: [
				comment("a"),
				comment("b"),
				comment("c", { url: "https://app.example.test/other" }),
			],
		});
		await comments.locate("w1", browser);
		expect(comments.wire("w1")!.items.map((one) => one.where)).toEqual([
			"here",
			"detached",
			"elsewhere",
		]);
		expect(drawn.at(-1)).toEqual([
			{ n: 1, rect: { x: 5, y: 6, width: 10, height: 10 } },
		]);
		// Found again (the page came back): attached again.
		found = [
			{ x: 5, y: 6, width: 10, height: 10 },
			{ x: 1, y: 1, width: 1, height: 1 },
		];
		await comments.locate("w1", browser);
		expect(comments.wire("w1")!.items[1]!.where).toBe("here");
		found = [null, null];
		await comments.locate("w1", browser);
		comments.send("w1", []);
		expect(delivered).toHaveLength(1);
		expect(
			delivered[0]!.text.match(/Not found on the page any more/gu),
		).toHaveLength(2);
		expect(delivered[0]!.text).toContain("1. (no comment");
		comments.dispose();
	});

	it("sends every comment as one message with its pictures, empties the list, and puts them back if the delivery fails", () => {
		const { browser } = fakeBrowser(
			"https://app.example.test/settings",
			() => [],
		);
		const pictures = makeTempDir("devhub-comments-pictures-");
		mkdirSync(pictures, { recursive: true });
		const picture = join(pictures, "a.jpg");
		writeFileSync(picture, Buffer.from([0xff, 0xd8, 0xff, 0x00]));
		const { comments, delivered, saved } = host(browser, {
			w1: [comment("a", { screenshot: picture }), comment("b")],
		});
		const to = comments.send("w1", [
			{ id: "a", text: "このボタンの余白を詰めて" },
		]);
		expect(to).toBe("claude 1");
		expect(delivered[0]!.agentId).toBe("a1");
		expect(delivered[0]!.pictures).toEqual([picture]);
		expect(delivered[0]!.text).toContain("1. このボタンの余白を詰めて");
		expect(comments.list("w1")).toEqual([]);
		expect(saved.at(-1)).toEqual({});
		expect(comments.wire("w1")!.note).toEqual({
			tone: "done",
			text: "2 comments sent to claude 1: it reads them at its next prompt.",
		});
		delivered[0]!.done(false);
		expect(comments.list("w1").map((one) => one.id)).toEqual(["a", "b"]);
		expect(comments.list("w1")[0]!.comment).toBe("このボタンの余白を詰めて");
		expect(comments.wire("w1")!.note?.tone).toBe("error");
		expect(existsSync(picture)).toBe(true);
		comments.dispose();
	});

	it("refuses to send with nothing to send or no Agent, and removing a comment takes its picture", () => {
		const { browser } = fakeBrowser(
			"https://app.example.test/settings",
			() => [],
		);
		const pictures = makeTempDir("devhub-comments-pictures-");
		const picture = join(pictures, "a.jpg");
		writeFileSync(picture, "x");
		const none = host(browser, {}, {});
		expect(() => none.comments.send("w1", [])).toThrow(/no comments/u);
		const nobody = host(
			browser,
			{ w1: [comment("a", { screenshot: picture })] },
			{ target: false },
		);
		expect(() => nobody.comments.send("w1", [])).toThrow(/no Agent/u);
		expect(nobody.comments.wire("w1")!.to).toBeUndefined();
		nobody.comments.remove("w1", "a");
		expect(existsSync(picture)).toBe(false);
		expect(nobody.comments.wire("w1")).toBeUndefined();
		none.comments.dispose();
		nobody.comments.dispose();
	});

	it("a closed Workspace's comments go, and the rest stay", () => {
		const { browser } = fakeBrowser(
			"https://app.example.test/settings",
			() => [],
		);
		const { comments, saved } = host(browser, {
			w1: [comment("a")],
			w2: [comment("b")],
		});
		comments.forget("w1");
		expect(comments.list("w1")).toEqual([]);
		expect(Object.keys(saved.at(-1)!)).toEqual(["w2"]);
		comments.dispose();
	});
});

/** A tab the picker runs on: its debugger's events are `emit`'s, its commands are kept. */
function pickableBrowser(
	options: {
		readonly container?: number;
		/** Chromium's answer to turning its picker on, held until this settles. */
		readonly armed?: Promise<void>;
		/** The tab's first page still loading: not handed to Agents yet. */
		readonly loadingFirst?: boolean;
	} = {},
) {
	let listener:
		| ((method: string, params: Record<string, unknown>) => void)
		| undefined;
	const sent: string[] = [];
	const tab = {
		container: options.container ?? 0,
		zoom: 1,
		contents: {
			isDestroyed: () => false,
			getURL: () => "https://app.example.test/settings",
			getTitle: () => "Settings",
			isLoading: () => false,
		},
		mux: {
			devhub: async (method: string, params?: Record<string, unknown>) => {
				sent.push(
					method === "Overlay.setInspectMode"
						? `${method}:${String(params?.["mode"])}`
						: method,
				);
				if (
					method === "Overlay.setInspectMode" &&
					params?.["mode"] === "searchForNode"
				)
					await options.armed;
				if (method === "Page.getFrameTree")
					return { frameTree: { frame: { id: "F" } } };
				if (method === "Page.createIsolatedWorld")
					return { executionContextId: 7 };
				if (method === "DOM.resolveNode")
					return params?.["backendNodeId"] === 404
						? { object: {} }
						: { object: { objectId: "o1" } };
				if (method === "Runtime.callFunctionOn")
					return {
						result: {
							value: {
								selector: '[data-testid="save"]',
								xpath: "/html/body/button",
								tag: "button",
								text: "Save",
								box: { x: 100, y: 120, width: 140, height: 40 },
								scroll: { x: 0, y: 0 },
							},
						},
					};
				return {};
			},
			listen: (fn: typeof listener) => {
				listener = fn;
				return () => {
					listener = undefined;
				};
			},
		},
	};
	const browser = {
		pageShown: () => tab,
		activeTab: () => tab,
		handedOut: () => options.loadingFirst !== true,
		pins: new CommentPins(),
	} as unknown as WorkspaceBrowserImpl;
	const emit = (method: string, params: Record<string, unknown> = {}) =>
		listener?.(method, params);
	const listening = () => listener !== undefined;
	return { browser, emit, sent, listening };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("picking an element for the drawer", () => {
	it("says it is picking only once Chromium's picker is on: a press before then is the page's", async () => {
		let armed = () => undefined as void;
		const { browser, sent } = pickableBrowser({
			armed: new Promise<void>((resolve) => {
				armed = resolve;
			}),
		});
		const { comments } = host(browser, {});
		const started = comments.startPicking("w1");
		await settle();
		// Asked, not yet on: whatever publishes now (the page's title, its
		// load) must not show the drawer picking, or the person presses a
		// page that still hears the press.
		expect(sent).toContain("Overlay.setInspectMode:searchForNode");
		expect(comments.wire("w1")?.picking ?? false).toBe(false);
		armed();
		await started;
		expect(comments.wire("w1")?.picking).toBe(true);
		expect(comments.isPicking("w1")).toBe(true);
		comments.dispose();
	});

	it("stopped before Chromium's picker came on: never said, and off", async () => {
		let armed = () => undefined as void;
		const { browser, sent } = pickableBrowser({
			armed: new Promise<void>((resolve) => {
				armed = resolve;
			}),
		});
		const { comments } = host(browser, {});
		const started = comments.startPicking("w1");
		await settle();
		comments.stopPicking("w1");
		armed();
		await started;
		expect(comments.wire("w1")).toBeUndefined();
		expect(comments.isPicking("w1")).toBe(false);
		expect(sent.at(-1)).toBe("Overlay.disable");
		comments.dispose();
	});
});

describe("picking an element for an extension (browser.pickElement)", () => {
	it("answers the first element clicked, ends picking, and adds nothing to the drawer", async () => {
		const { browser, emit, sent, listening } = pickableBrowser();
		const { comments, saved, folder } = host(browser, {});
		const picked = comments.pickFor("w1", "Review Relay");
		await settle();
		expect(comments.isPicking("w1")).toBe(true);
		expect(comments.wire("w1")).toMatchObject({
			picking: true,
			for: "Review Relay",
			items: [],
		});
		emit("Overlay.inspectNodeRequested", { backendNodeId: 12 });
		await expect(picked).resolves.toEqual({
			url: "https://app.example.test/settings",
			title: "Settings",
			selector: '[data-testid="save"]',
			xpath: "/html/body/button",
			tag: "button",
			text: "Save",
			box: { x: 100, y: 120, width: 140, height: 40 },
		});
		expect(comments.isPicking("w1")).toBe(false);
		expect(listening()).toBe(false);
		expect(sent).toContain("Overlay.disable");
		expect(sent).not.toContain("Page.captureScreenshot");
		expect(comments.list("w1")).toEqual([]);
		expect(saved).toEqual([]);
		expect(existsSync(folder)).toBe(false);
		expect(comments.wire("w1")).toBeUndefined();
		comments.dispose();
	});

	it("answers nothing when picking ends without a pick: Esc, Chromium's cancel, or the drawer's own picking", async () => {
		const { browser, emit } = pickableBrowser();
		const { comments } = host(browser, {});
		const escaped = comments.pickFor("w1", "Review Relay");
		await settle();
		comments.escape("w1");
		await expect(escaped).resolves.toBeUndefined();
		const cancelled = comments.pickFor("w1", "Review Relay");
		await settle();
		emit("Overlay.inspectModeCanceled");
		await expect(cancelled).resolves.toBeUndefined();
		const replaced = comments.pickFor("w1", "Review Relay");
		await settle();
		await comments.startPicking("w1");
		await expect(replaced).resolves.toBeUndefined();
		expect(comments.wire("w1")?.for).toBeUndefined();
		expect(comments.isPicking("w1")).toBe(true);
		comments.dispose();
	});

	it("refuses with the reason in a secret container's tab and where the element cannot be named", async () => {
		const secret = pickableBrowser({ container: 2 });
		const one = host(secret.browser, {});
		await expect(one.comments.pickFor("w1", "Review Relay")).rejects.toThrow(
			/シークレットコンテナ 2 にあるため、Review Relay には何も渡しません/u,
		);
		expect(one.comments.isPicking("w1")).toBe(false);
		const { browser, emit } = pickableBrowser();
		const two = host(browser, {});
		const picked = two.comments.pickFor("w1", "Review Relay");
		await settle();
		emit("Overlay.inspectNodeRequested", { backendNodeId: 404 });
		await expect(picked).rejects.toThrow(
			/Could not name that element: the element could not be reached/u,
		);
		expect(two.comments.isPicking("w1")).toBe(false);
		one.comments.dispose();
		two.comments.dispose();
	});

	it("refuses a tab whose first page is still loading: no debugger may touch it yet (#330)", async () => {
		const { browser, sent } = pickableBrowser({ loadingFirst: true });
		const { comments } = host(browser, {});
		await expect(comments.pickFor("w1", "Review Relay")).rejects.toThrow(
			/前面のページはまだ読み込み中です/u,
		);
		await expect(comments.startPicking("w1")).rejects.toThrow(
			/前面のページはまだ読み込み中です/u,
		);
		expect(comments.isPicking("w1")).toBe(false);
		expect(sent).toEqual([]);
		comments.dispose();
	});

	it("is not limited by the drawer's full list, which is the drawer's", async () => {
		const { browser, emit } = pickableBrowser();
		const full = Object.fromEntries([
			[
				"w1",
				Array.from({ length: MAX_COMMENTS }, (_, index) =>
					comment(`c${String(index)}`),
				),
			],
		]);
		const { comments } = host(browser, full);
		await expect(comments.startPicking("w1")).rejects.toThrow(
			/already holds 30 comments/u,
		);
		const picked = comments.pickFor("w1", "Review Relay");
		await settle();
		emit("Overlay.inspectNodeRequested", { backendNodeId: 12 });
		await expect(picked).resolves.toMatchObject({ tag: "button" });
		expect(comments.list("w1")).toHaveLength(MAX_COMMENTS);
		comments.dispose();
	});
});

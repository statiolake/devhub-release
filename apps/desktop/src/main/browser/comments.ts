/**
 * The person's comments on elements of a page in DevHub's browser, waiting
 * to be sent to an Agent (`docs/browser.md`, "Comments on a page"): what one
 * is, how many a Workspace keeps, how they are read back from
 * `browser.json`, and the one message they are sent as. Pure; the host
 * (`browserComments.ts`) does the rest.
 */

import { samePageKey } from "./tabReuse.js";

/** One comment, on one element, of one page. */
export interface BrowserComment {
	/** DevHub's id for it, stable while it waits. */
	readonly id: string;
	/** The page it was picked on, as the tab showed it. */
	readonly url: string;
	readonly title: string;
	/** `ElementIdentity`'s, at the pick. */
	readonly selector: string;
	readonly xpath: string;
	readonly tag: string;
	readonly text: string;
	readonly box: {
		readonly x: number;
		readonly y: number;
		readonly width: number;
		readonly height: number;
	};
	/** What the person wrote about it: "" until they do. */
	readonly comment: string;
	/** The element as it looked when picked: a PNG of DevHub's, absent when none could be taken. */
	readonly screenshot?: string;
	/** Picked in a secret container's tab: never written to disk, as nothing of one is. */
	readonly secret?: boolean;
	readonly at: number;
}

/**
 * An element the person picked for an extension (`browser.pickElement`,
 * `docs/editor-extensions.md`): what finds it again, as a comment of the
 * drawer has it, and nothing more — no picture, no place on disk. The
 * extension keeps it and says what it likes about it.
 */
export interface PickedElement {
	readonly url: string;
	readonly title: string;
	readonly selector: string;
	readonly xpath: string;
	readonly tag: string;
	readonly text: string;
	readonly box: BrowserComment["box"];
}

/** How many comments one Workspace holds at once: more is refused, said. */
export const MAX_COMMENTS = 30;
/** How long one comment's words may be. */
export const MAX_COMMENT_LENGTH = 4_000;

/** Why a comment could not be added. */
export function addRefusal(held: number): string | undefined {
	return held >= MAX_COMMENTS
		? `This workspace already holds ${String(MAX_COMMENTS)} comments: send them or remove some first.`
		: undefined;
}

/** The person's words, as kept: at most `MAX_COMMENT_LENGTH`. */
export function commentWords(text: string): string {
	return text.slice(0, MAX_COMMENT_LENGTH);
}

/** Whether a comment is on the page a tab shows now (the same page: `samePageKey`). */
export function onPage(comment: BrowserComment, url: string): boolean {
	const key = samePageKey(url);
	return key !== undefined && samePageKey(comment.url) === key;
}

/**
 * What of each Workspace's comments is written to `browser.json`: those of
 * the full session only, at most `MAX_COMMENTS` each. Empty Workspaces are
 * left out.
 */
export function keptComments(
	all: ReadonlyMap<string, readonly BrowserComment[]>,
): Record<string, BrowserComment[]> {
	const kept: Record<string, BrowserComment[]> = {};
	for (const [workspaceId, comments] of all) {
		const full = comments
			.filter((one) => one.secret !== true)
			.slice(0, MAX_COMMENTS);
		if (full.length > 0) kept[workspaceId] = full;
	}
	return kept;
}

/** Comments read back from `browser.json`: what is not one is dropped. */
export function readComments(value: unknown): Record<string, BrowserComment[]> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return {};
	const read: Record<string, BrowserComment[]> = {};
	for (const [workspaceId, list] of Object.entries(value)) {
		if (!Array.isArray(list)) continue;
		const comments = list
			.map(readComment)
			.filter((one): one is BrowserComment => one !== undefined)
			.slice(0, MAX_COMMENTS);
		if (comments.length > 0) read[workspaceId] = comments;
	}
	return read;
}

function readComment(value: unknown): BrowserComment | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const one = value as Record<string, unknown>;
	const strings = [
		"id",
		"url",
		"title",
		"selector",
		"xpath",
		"tag",
		"text",
		"comment",
	] as const;
	for (const key of strings) if (typeof one[key] !== "string") return undefined;
	const box = one["box"] as Record<string, unknown> | undefined;
	if (
		typeof box !== "object" ||
		box === null ||
		!["x", "y", "width", "height"].every((key) => typeof box[key] === "number")
	)
		return undefined;
	if (typeof one["at"] !== "number") return undefined;
	return {
		id: one["id"] as string,
		url: one["url"] as string,
		title: one["title"] as string,
		selector: one["selector"] as string,
		xpath: one["xpath"] as string,
		tag: one["tag"] as string,
		text: one["text"] as string,
		box: {
			x: box["x"] as number,
			y: box["y"] as number,
			width: box["width"] as number,
			height: box["height"] as number,
		},
		comment: commentWords(one["comment"] as string),
		...(typeof one["screenshot"] === "string"
			? { screenshot: one["screenshot"] }
			: {}),
		at: one["at"] as number,
	};
}

/**
 * The one message the comments go to the Agent as: each comment, in the
 * list's order, with what finds its element again — the page, the CSS
 * selector, the XPath, its text and box — and which attached picture is
 * it. `detached` names the comments whose element the page no longer has.
 */
export function commentsMessage(
	comments: readonly BrowserComment[],
	detached: ReadonlySet<string> = new Set(),
): string {
	let picture = 0;
	const items = comments.map((one, index) => {
		const words = one.comment.trim();
		const lines = [
			`${String(index + 1)}. ${words === "" ? "(no comment: this element as context)" : quoteBlock(words)}`,
			`   - Page: ${one.url}${one.title === "" ? "" : ` (${one.title})`}`,
			`   - Element: <${one.tag}>${one.text === "" ? "" : ` "${one.text}"`}`,
			`   - CSS selector: \`${one.selector}\``,
			`   - XPath: \`${one.xpath}\``,
			`   - Box: x ${round(one.box.x)}, y ${round(one.box.y)}, ${round(one.box.width)}×${round(one.box.height)} (CSS px in the viewport, when picked)`,
		];
		if (one.screenshot !== undefined) {
			picture += 1;
			lines.push(`   - Picture: ${String(picture)} of the attached`);
		}
		if (detached.has(one.id))
			lines.push(
				"   - Not found on the page any more (it changed since the pick): the selector and XPath are as they were",
			);
		return lines.join("\n");
	});
	const count = comments.length;
	return [
		`The person commented on ${count === 1 ? "an element" : `${String(count)} elements`} in DevHub's browser:`,
		"",
		items.join("\n\n"),
	].join("\n");
}

function quoteBlock(words: string): string {
	return words.includes("\n")
		? `\n${words
				.split("\n")
				.map((line) => `   > ${line}`)
				.join("\n")}`
		: words;
}

function round(value: number): string {
	return String(Math.round(value));
}

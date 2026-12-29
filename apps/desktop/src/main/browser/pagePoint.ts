/**
 * Where an element of a page is, and what is at a point of it: the one
 * place that turns an element into the point an Agent's input acts at
 * (`elementPoint`) and into the box it is drawn in (`elementBox`), and a
 * point into what is there (`nodeAt`). Every verb, a script's locators, the
 * press done in the page (`pagePress.ts`) and the person's comments
 * (`elementFinder.ts`) go through it.
 *
 * Chromium's debugger speaks three coordinate systems, all in CSS pixels
 * (measured on Chromium 158, scrolled, right to left and pinched):
 *
 * - **the viewport's**, from the corner of what is seen now:
 *   `Input.dispatchMouseEvent` takes it, `DOM.getContentQuads` and
 *   `DOM.getBoxModel` answer in it. A `Point` here is one of these.
 * - **the document's**, from its corner however far it is scrolled:
 *   `DOM.getNodeForLocation` and the clip of `Page.captureScreenshot` take
 *   it. It is the viewport's plus where the viewport is in the document
 *   (`Viewport.page`; negative on a right-to-left page scrolled left).
 * - **a frame's client point**, a `MouseEvent`'s `clientX`: from the corner
 *   of the frame's own layout viewport. In the page itself it is the
 *   viewport's plus where a pinched page is seen from (`Viewport.offset`);
 *   in an iframe, the point in the iframe's content (`intoFrame`).
 */

import { hasNoArea, wholeOf } from "../../model/geometry.js";
import { programSaid } from "../../model/programSaid.js";
import { Refusal } from "../../model/refusal.js";
import { thrownWords, type EvaluateResult } from "./pageThrown.js";

const NOT_DONE = "頼まれた操作はしていない。";
const BRING_IT_OUT =
	"それを出す操作 (メニューや折り畳みを開くなど) を先にする。";

/** Send one command to the page's debugger, at the session named. */
export type PageSender<Method extends string = string> = (
	method: Method,
	params: Record<string, unknown>,
	cdpSession?: string,
) => Promise<unknown>;

/** What finding an element's frame and its box sends: nothing that acts. */
export type LookMethod =
	| "Page.getLayoutMetrics"
	| "Page.getFrameTree"
	| "DOM.getFrameOwner"
	| "DOM.describeNode"
	| "DOM.resolveNode"
	| "DOM.getBoxModel"
	| "Runtime.callFunctionOn"
	| "Runtime.releaseObject";

/** Let go of an object of the page's, once what was asked of it is known. */
export function letGo(
	send: PageSender<"Runtime.releaseObject">,
	objectId: string,
	cdpSession?: string,
): void {
	void send("Runtime.releaseObject", { objectId }, cdpSession).catch(
		() => undefined,
	);
}

/** A node: by the debugger's number for it, or as an object of one of the page's worlds. */
export type DomNodeRef =
	| { readonly backendNodeId: number }
	| { readonly objectId: string };

export interface Point {
	readonly x: number;
	readonly y: number;
}

export interface Rect extends Point {
	readonly width: number;
	readonly height: number;
}

/** What is seen of a page now, and where that is. */
export interface Viewport {
	readonly width: number;
	readonly height: number;
	/** Its corner in the document. */
	readonly page: Point;
	/** Its corner in the layout viewport: past 0 only in a pinched page. */
	readonly offset: Point;
}

export async function viewportOf(
	send: PageSender<LookMethod>,
	cdpSession?: string,
): Promise<Viewport> {
	const { cssVisualViewport: now } = (await send(
		"Page.getLayoutMetrics",
		{},
		cdpSession,
	)) as {
		cssVisualViewport: {
			clientWidth: number;
			clientHeight: number;
			pageX: number;
			pageY: number;
			offsetX: number;
			offsetY: number;
		};
	};
	return {
		width: now.clientWidth,
		height: now.clientHeight,
		page: { x: now.pageX, y: now.pageY },
		offset: { x: now.offsetX, y: now.offsetY },
	};
}

/** A point of the viewport, in the document. */
export function inDocument(viewport: Viewport, at: Point): Point {
	return { x: viewport.page.x + at.x, y: viewport.page.y + at.y };
}

/** What is at a point of a page's viewport. */
export interface NodeAt {
	readonly backendNodeId: number;
	/** The frame whose document it is in. */
	readonly frameId: string;
	/**
	 * It is an iframe drawn by another process (`UNSEEN_FRAME`), and this is
	 * its frame: what it holds is not this session's to see.
	 */
	readonly remoteFrameId: string | undefined;
	readonly viewport: Viewport;
}

/** Chromium's answer where a document has nothing: a point off the page. */
const NOTHING_THERE = "No node found at given location";

/** The node at a point of the session's page; `undefined`: nothing is there. */
export async function nodeAt(
	send: PageSender,
	at: Point,
	cdpSession?: string,
): Promise<NodeAt | undefined> {
	const viewport = await viewportOf(send, cdpSession);
	const place = inDocument(viewport, at);
	let found: { backendNodeId: number; frameId: string };
	try {
		found = (await send(
			"DOM.getNodeForLocation",
			// Whole pixels only: the one the point is in.
			{ x: Math.floor(place.x), y: Math.floor(place.y) },
			cdpSession,
		)) as typeof found;
	} catch (error) {
		if (error instanceof Error && error.message.includes(NOTHING_THERE))
			return undefined;
		throw error;
	}
	const held = await frameHeld(send, found, found.frameId, cdpSession);
	return {
		backendNodeId: found.backendNodeId,
		frameId: found.frameId,
		remoteFrameId: held?.remote === true ? held.frameId : undefined,
		viewport,
	};
}

/**
 * What an iframe drawn by another process is, for whoever's press came to
 * one: Chromium draws apart another site's, and one its `sandbox` gives no
 * origin of its own.
 */
export const UNSEEN_FRAME =
	"別のサイトの枠（iframe）か sandbox の付いた枠で、DevHub からは中が見えない";

/** The frame an iframe holds. */
export interface HeldFrame {
	readonly frameId: string;
	/** Another process draws it (`UNSEEN_FRAME`): its document is not this session's to see. */
	readonly remote: boolean;
}

/** The frame a node of the document of `frameId` holds, if it is an iframe. */
export async function frameHeld(
	send: PageSender<LookMethod>,
	node: DomNodeRef,
	frameId: string,
	cdpSession?: string,
): Promise<HeldFrame | undefined> {
	const { node: said } = (await send(
		"DOM.describeNode",
		"objectId" in node
			? { objectId: node.objectId }
			: { backendNodeId: node.backendNodeId },
		cdpSession,
	)) as { node: { frameId?: string; contentDocument?: unknown } };
	// A document's root element is told with the frame it is in.
	return said.frameId === undefined || said.frameId === frameId
		? undefined
		: { frameId: said.frameId, remote: said.contentDocument === undefined };
}

interface FrameTree {
	readonly frame: { readonly id: string };
	readonly childFrames?: readonly FrameTree[];
}

async function frameTreeOf(
	send: PageSender<"Page.getFrameTree">,
	cdpSession?: string,
): Promise<FrameTree> {
	const { frameTree } = (await send("Page.getFrameTree", {}, cdpSession)) as {
		frameTree: FrameTree;
	};
	return frameTree;
}

/** The frames of a page, its own first. */
export async function framesOf(
	send: PageSender<"Page.getFrameTree">,
): Promise<readonly [string, ...string[]]> {
	const inside = ({ childFrames = [] }: FrameTree): readonly string[] =>
		childFrames.flatMap((child) => [child.frame.id, ...inside(child)]);
	const tree = await frameTreeOf(send);
	return [tree.frame.id, ...inside(tree)];
}

/** The frames a frame is in, itself first, the session's own document's last. */
async function framePath(
	send: PageSender<LookMethod>,
	frameId: string,
	cdpSession?: string,
): Promise<readonly string[]> {
	const path = (tree: FrameTree): readonly string[] | undefined => {
		if (tree.frame.id === frameId) return [frameId];
		for (const child of tree.childFrames ?? []) {
			const inside = path(child);
			if (inside !== undefined) return [...inside, tree.frame.id];
		}
		return undefined;
	};
	const around = path(await frameTreeOf(send, cdpSession));
	if (around === undefined)
		throw new Refusal(`その場所の枠（iframe）はもうない (${frameId})`);
	return around;
}

/**
 * The iframes a frame is in, innermost first: each by the frame it holds.
 * None: it is the session's own document.
 */
async function framesAround(
	send: PageSender<LookMethod>,
	frameId: string,
	cdpSession?: string,
): Promise<readonly string[]> {
	return (await framePath(send, frameId, cdpSession)).slice(0, -1);
}

async function frameOwner(
	send: PageSender<LookMethod>,
	frameId: string,
	cdpSession?: string,
): Promise<number> {
	const { backendNodeId } = (await send(
		"DOM.getFrameOwner",
		{ frameId },
		cdpSession,
	)) as { backendNodeId: number };
	return backendNodeId;
}

/** The frame an element is in. */
export interface ElementFrame {
	/** The page's own frame. */
	readonly page: string;
	/**
	 * The iframes the element is in, outermost first: each one's element, and
	 * the frame it holds. The element is in the last one's document; with
	 * none, in the page's own.
	 */
	readonly iframes: readonly {
		readonly owner: number;
		readonly frameId: string;
	}[];
}

/** An element as an object of the page, to call a function on or with; refused when there is none. */
export async function objectOf(
	send: PageSender<"DOM.resolveNode">,
	node: {
		readonly backendNodeId: number;
		readonly executionContextId?: number;
	},
): Promise<string> {
	const { object } = (await send("DOM.resolveNode", node)) as {
		object: { objectId?: string };
	};
	if (object.objectId === undefined) throw new Refusal("その要素に届かない");
	return object.objectId;
}

/** The frame whose document an element is in, and the iframes that hold it. */
export async function frameOf(
	send: PageSender<LookMethod>,
	backendNodeId: number,
): Promise<ElementFrame> {
	const element = await objectOf(send, { backendNodeId });
	const objects = [element];
	try {
		// Chromium says a frame of a document's root element alone.
		const { result: root } = (await send("Runtime.callFunctionOn", {
			objectId: element,
			functionDeclaration: `function () { return this.ownerDocument.documentElement; }`,
		})) as { result: { objectId?: string } };
		if (root.objectId !== undefined) objects.push(root.objectId);
		const frameId =
			root.objectId === undefined
				? undefined
				: (
						(await send("DOM.describeNode", { objectId: root.objectId })) as {
							node: { frameId?: string };
						}
					).node.frameId;
		if (frameId === undefined) throw new Refusal("その要素はもうページにない");
		const [page, ...inside] = [...(await framePath(send, frameId))].reverse();
		return {
			page: page!,
			iframes: await Promise.all(
				inside.map(async (held) => ({
					owner: await frameOwner(send, held),
					frameId: held,
				})),
			),
		};
	} finally {
		for (const objectId of objects) letGo(send, objectId);
	}
}

/** The client point an event at `at` has in the document of the node there. */
export async function clientPoint(
	send: PageSender,
	hit: NodeAt,
	at: Point,
	cdpSession?: string,
): Promise<Point> {
	const [inside] = await framesAround(send, hit.frameId, cdpSession);
	return inside === undefined
		? { x: hit.viewport.offset.x + at.x, y: hit.viewport.offset.y + at.y }
		: intoFrame(
				send,
				await frameOwner(send, inside, cdpSession),
				at,
				cdpSession,
			);
}

/** What `DOM.getBoxModel` answers: quads in the viewport, corners clockwise from the top left. */
export interface BoxModel {
	readonly content: readonly number[];
	readonly border: readonly number[];
	/** The border box's own size, whatever it is drawn at. */
	readonly width: number;
	readonly height: number;
}

/** Chromium's answer for a node that is not drawn, or has no box of its own. */
const NO_BOX = "Could not compute box model";

async function boxModel(
	send: PageSender<LookMethod>,
	node: DomNodeRef,
	cdpSession?: string,
): Promise<BoxModel> {
	const { model } = (await send(
		"DOM.getBoxModel",
		{ ...node },
		cdpSession,
	)) as {
		model: BoxModel;
	};
	return model;
}

/** A point over an iframe, in the iframe's own viewport. */
export async function intoFrame(
	send: PageSender,
	owner: number,
	at: Point,
	cdpSession?: string,
): Promise<Point> {
	return framePoint(
		await boxModel(send, { backendNodeId: owner }, cdpSession),
		at,
	);
}

/**
 * `intoFrame`'s arithmetic: how far the point is along the content's two
 * edges — whichever way a transform draws them — at the scale it draws
 * them.
 */
export function framePoint(model: BoxModel, at: Point): Point {
	const edges = (quad: readonly number[]) => ({
		across: { x: quad[2]! - quad[0]!, y: quad[3]! - quad[1]! },
		down: { x: quad[6]! - quad[0]!, y: quad[7]! - quad[1]! },
	});
	const { across, down } = edges(model.content);
	const from = { x: at.x - model.content[0]!, y: at.y - model.content[1]! };
	const area = across.x * down.y - across.y * down.x;
	const along = (from.x * down.y - from.y * down.x) / area;
	const below = (across.x * from.y - across.y * from.x) / area;
	const border = edges(model.border);
	// The own size is whole pixels: within one of it, nothing scales it.
	const scale = (drawn: number, own: number) =>
		Math.abs(drawn - own) < 1 ? 1 : drawn / own;
	const length = (edge: Point) => Math.hypot(edge.x, edge.y);
	return {
		x: (along * length(across)) / scale(length(border.across), model.width),
		y: (below * length(down)) / scale(length(border.down), model.height),
	};
}

/** The upright box round a quad: its four corners, x and y in turn. */
export function boxOf(quad: readonly number[]): Rect {
	const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
	const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The most places of one element tried (a long link's lines are many). */
const PLACES_MAX = 27;

/**
 * The points an element can be acted on at, best first, of the parts of its
 * boxes that are in sight: each part's centre, then around it.
 */
export function placesOf(
	quads: readonly (readonly number[])[],
	viewport: Pick<Viewport, "width" | "height">,
): readonly Point[] {
	const seen = quads.map(boxOf).flatMap((box): Rect[] => {
		const part = shared(box, wholeOf(viewport));
		return part === undefined ? [] : [part];
	});
	const at = (box: Rect, across: number, down: number): Point => ({
		x: box.x + box.width * across,
		y: box.y + box.height * down,
	});
	const around = [1 / 6, 1 / 2, 5 / 6].flatMap((down) =>
		[1 / 6, 1 / 2, 5 / 6].map((across) => [across, down] as const),
	);
	return [
		...seen.map((box) => at(box, 1 / 2, 1 / 2)),
		...seen.flatMap((box) =>
			around
				.filter(([across, down]) => across !== 1 / 2 || down !== 1 / 2)
				.map(([across, down]) => at(box, across, down)),
		),
	].slice(0, PLACES_MAX);
}

/**
 * Called on an element with the node a press at its place would reach:
 * `null` when that is a press on the element — the node is it or in it, or
 * is in the button, link or label it is part of, or in its own label —
 * else what is there, in words. Plain JavaScript with no outside name: a
 * source is all that crosses.
 */
export const COVERED_BY = `function (hit) {
  const up = (node) => node.assignedSlot || node.parentElement || (node.getRootNode() instanceof ShadowRoot ? node.getRootNode().host : null);
  const top = hit.nodeType === 1 ? hit : up(hit);
  const within = (node, one) => { for (; node; node = up(node)) if (node === one) return true; return false; };
  if (!top || within(top, this)) return null;
  const whole = this.closest("a, button, summary, label, [role=button], [role=link]");
  if (whole && within(top, whole)) return null;
  const label = top.closest("label");
  if (label && label.control === this) return null;
  const words = (el) => {
    const mark = el.id ? ' id="' + el.id + '"' : typeof el.className === "string" && el.className.trim() ? ' class="' + el.className.trim() + '"' : "";
    const text = (el.getAttribute("aria-label") || el.innerText || "").replace(/\\s+/g, " ").trim();
    return "<" + el.localName + mark.slice(0, 80) + ">" + (text ? " 「" + (text.length > 60 ? text.slice(0, 60) + "…" : text) + "」" : "");
  };
  const dialog = top.closest("dialog, [role=dialog], [role=alertdialog], [aria-modal=true]");
  return words(top) + (dialog && dialog !== top ? " (" + words(dialog) + " の中)" : "");
}`;

/** Scroll the element to the middle of what is seen, at once whatever the page's CSS says. */
const TO_THE_MIDDLE = `function () { this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); }`;

/** What `functionDeclaration` answers, called on a node with these, each a value or an object (`objectOf`). */
export async function callOn(
	send: PageSender,
	node: number,
	functionDeclaration: string,
	args: readonly (
		| { readonly value: unknown }
		| { readonly objectId: string }
	)[] = [],
): Promise<unknown> {
	const { result, exceptionDetails } = (await send("Runtime.callFunctionOn", {
		objectId: await objectOf(send, { backendNodeId: node }),
		functionDeclaration,
		arguments: args,
		returnByValue: true,
	})) as EvaluateResult;
	// A page may have put its own functions in the place of the browser's.
	if (exceptionDetails !== undefined)
		throw new Refusal(
			`ページの要素を調べる途中で、ページの JavaScript が例外を投げた: ${programSaid(thrownWords(exceptionDetails))}。操作が済んだかどうかは分からない。スナップショットを取り直して、今の状態を見てから次を決める。`,
		);
	return result.value;
}

/**
 * What a press at a place of an element would reach instead of it, in
 * words; `undefined` when it would reach the element.
 */
export async function coveredBy(
	send: PageSender,
	node: number,
	at: Point,
): Promise<string | undefined> {
	const hit = await nodeAt(send, at);
	if (hit === undefined) return "ページの外";
	// What is in an iframe covers as the iframe does, in the page's document.
	const outermost = (await framesAround(send, hit.frameId)).at(-1);
	const there =
		outermost === undefined
			? hit.backendNodeId
			: await frameOwner(send, outermost);
	if (there === node) return undefined;
	const words = await callOn(send, node, COVERED_BY, [
		{ objectId: await objectOf(send, { backendNodeId: there }) },
	]);
	return typeof words === "string" ? words : undefined;
}

/** A point as a refusal says it. */
const said = (at: Point) =>
	`x ${String(Math.round(at.x))}, y ${String(Math.round(at.y))}`;

/**
 * The point of the viewport an Agent's input acts on an element at:
 * scrolled into view, then measured — the centre of what is in sight of it,
 * or, that being covered, another place of it that is not. An element under
 * something everywhere (a page's fixed header, over what was scrolled just
 * into view) is brought to the middle and measured once more.
 *
 * Refused, saying what is in the way, when no place of it can be reached:
 * an input there would act on something else and be told as done.
 * `covered` lets it be: a drop is at a place, whatever is drawn there.
 */
export async function elementPoint(
	send: PageSender,
	node: number,
	/** The element, as the refusal names it. */
	name: string,
	{ covered = false }: { readonly covered?: boolean } = {},
): Promise<Point> {
	await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }).catch(
		// A node with no box: said below, by its having none.
		() => undefined,
	);
	for (let middle = false; ; middle = true) {
		const { quads } = (await send("DOM.getContentQuads", {
			backendNodeId: node,
		}).catch(() => ({ quads: [] }))) as { quads: number[][] };
		const drawn = quads.filter((quad) => {
			const box = boxOf(quad);
			return box.width > 0 && box.height > 0;
		});
		const [first] = drawn;
		if (first === undefined)
			throw new Refusal(
				`${name} は描かれておらず (非表示か、大きさがない)、ポインタを当てる場所がない。${NOT_DONE}${BRING_IT_OUT}`,
			);
		const viewport = await viewportOf(send);
		const places = placesOf(drawn, viewport);
		const [centre] = places;
		let there: string | undefined;
		if (centre !== undefined) {
			if (covered) return centre;
			for (const at of places) {
				const over = await coveredBy(send, node, at);
				if (over === undefined) return at;
				there ??= over;
			}
		}
		if (!middle) {
			await callOn(send, node, TO_THE_MIDDLE);
			continue;
		}
		if (centre === undefined)
			throw new Refusal(
				`${name} はページの見える範囲 (${String(Math.round(viewport.width))}×${String(Math.round(viewport.height))}) の外 (${said(boxOf(first))}) にあり、スクロールしても入らないので、ポインタが届かない。${NOT_DONE}${BRING_IT_OUT}`,
			);
		throw new Refusal(
			`${name} は ${there ?? ""} に覆われていて、ポインタが届かない (${said(centre)})。${NOT_DONE}覆っているものを閉じるかどけてから、もう一度する。`,
		);
	}
}

/** What two boxes share; `undefined`: nothing. */
export function shared(one: Rect, other: Rect): Rect | undefined {
	const x = Math.max(one.x, other.x);
	const y = Math.max(one.y, other.y);
	const width = Math.min(one.x + one.width, other.x + other.width) - x;
	const height = Math.min(one.y + one.height, other.y + other.height) - y;
	return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** Where an element is drawn, in the page's viewport whichever frame it is in. */
export interface ElementBox {
	/** Its border box, all of it. */
	readonly box: Rect;
	/** The part the iframes it is in show; `undefined`: scrolled out of one. */
	readonly shown: Rect | undefined;
}

/**
 * Where an element is drawn, with the iframes it is in, each of which shows
 * only what is within its content's edges. `undefined`: it is in the page
 * and not drawn (`display: none`), or has no box of its own.
 */
export async function elementBox(
	send: PageSender<LookMethod>,
	node: DomNodeRef,
	iframes: readonly DomNodeRef[] = [],
): Promise<ElementBox | undefined> {
	try {
		const [model, ...around] = await Promise.all(
			[node, ...iframes].map((one) => boxModel(send, one)),
		);
		const box = boxOf(model!.border);
		return {
			box,
			shown: around.reduce<Rect | undefined>(
				(left, iframe) => left && shared(left, boxOf(iframe.content)),
				hasNoArea(box) ? undefined : box,
			),
		};
	} catch (error) {
		if (error instanceof Error && error.message.includes(NO_BOX))
			return undefined;
		throw error;
	}
}

/**
 * An element's border box in the document, for a picture of it: where it is
 * whether or not all of it is in sight.
 */
export async function documentBox(
	send: PageSender,
	node: number,
): Promise<Rect & { readonly inSight: boolean }> {
	const box = boxOf((await boxModel(send, { backendNodeId: node })).border);
	const viewport = await viewportOf(send);
	return {
		...inDocument(viewport, box),
		width: box.width,
		height: box.height,
		inSight:
			box.x >= 0 &&
			box.y >= 0 &&
			box.x + box.width <= viewport.width &&
			box.y + box.height <= viewport.height,
	};
}

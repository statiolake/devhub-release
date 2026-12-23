// @vitest-environment jsdom
/**
 * An element named and found again in whichever of the page's documents it
 * is (`elementFinder.ts`): the sources DevHub's world runs, run on jsdom's
 * documents, behind a debugger that answers as Chromium's does (measured on
 * Chromium 158) — a node known only to its own document's worlds, every box
 * in the page's viewport, an iframe of another site with no document to see.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
	findElements,
	focusedUnreachable,
	nameElement,
	type ElementPlace,
} from "./elementFinder.js";

type Box = readonly [x: number, y: number, width: number, height: number];

/** The page in front, its iframes and what is drawn where. */
function fakePage() {
	const nodes: Element[] = [];
	const boxes = new Map<Element, Box>();
	const remote = new Set<Element>();
	const objects = new Map<string, Element>();
	const groups = new Map<string, string[]>();
	const numberOf = (element: Element) => {
		if (!nodes.includes(element)) nodes.push(element);
		return nodes.indexOf(element) + 1;
	};
	/** A frame's id is its iframe's, which it does not keep across a reload. */
	let load = 1;
	const frameOfIframe = (iframe: Element) =>
		`frame-${String(load)}-${String(numberOf(iframe))}`;
	const iframesIn = (from: Document) => [
		...from.querySelectorAll<HTMLIFrameElement>("iframe"),
	];
	const seen = (iframe: HTMLIFrameElement) =>
		remote.has(iframe) ? null : iframe.contentDocument;
	interface Frame {
		readonly id: string;
		readonly document: Document;
		readonly owner?: Element;
		readonly inside: readonly Frame[];
	}
	const frame = (id: string, from: Document, owner?: Element): Frame => ({
		id,
		document: from,
		...(owner === undefined ? {} : { owner }),
		inside: iframesIn(from).flatMap((iframe) => {
			const held = seen(iframe);
			return held === null ? [] : [frame(frameOfIframe(iframe), held, iframe)];
		}),
	});
	const page = () => frame(`page-${String(load)}`, document);
	const all = (from: Frame): readonly Frame[] => [
		from,
		...from.inside.flatMap(all),
	];
	const held = (id: unknown) => {
		const found = all(page()).find((one) => one.id === id);
		if (found === undefined) throw new Error("No frame for given id found");
		return found;
	};
	const tree = (from: Frame): unknown => ({
		frame: { id: from.id },
		childFrames: from.inside.map(tree),
	});
	let made = 0;
	const keep = (element: Element, group?: unknown) => {
		made += 1;
		const id = `object-${String(made)}`;
		objects.set(id, element);
		if (typeof group === "string")
			groups.set(group, [...(groups.get(group) ?? []), id]);
		return { objectId: id };
	};
	const node = (params: Record<string, unknown>): Element => {
		const found =
			typeof params["objectId"] === "string"
				? objects.get(params["objectId"])
				: nodes[Number(params["backendNodeId"]) - 1];
		if (found === undefined) throw new Error("Could not find node");
		return found;
	};
	/** A world's number is its frame's place in the page. */
	const worlds: string[] = [];
	const answer = (method: string, params: Record<string, unknown>): unknown => {
		switch (method) {
			case "Page.getFrameTree":
				return { frameTree: tree(page()) };
			case "Page.createIsolatedWorld": {
				const { id } = held(params["frameId"]);
				if (!worlds.includes(id)) worlds.push(id);
				return { executionContextId: worlds.indexOf(id) + 1 };
			}
			case "DOM.getFrameOwner":
				return { backendNodeId: numberOf(held(params["frameId"]).owner!) };
			case "DOM.resolveNode": {
				const element = node(params);
				const world = params["executionContextId"];
				// Of another document than the world's: no object.
				if (
					typeof world === "number" &&
					held(worlds[world - 1]).document !== element.ownerDocument
				)
					return { object: {} };
				return { object: keep(element) };
			}
			case "DOM.describeNode": {
				const element = node(params);
				if (element === element.ownerDocument.documentElement)
					return {
						node: {
							frameId: all(page()).find(
								(one) => one.document === element.ownerDocument,
							)!.id,
						},
					};
				if (element.localName !== "iframe") return { node: {} };
				return {
					node: {
						frameId: frameOfIframe(element),
						...(seen(element as HTMLIFrameElement) === null
							? {}
							: { contentDocument: {} }),
					},
				};
			}
			case "DOM.getBoxModel": {
				const box = boxes.get(node(params));
				if (box === undefined) throw new Error("Could not compute box model.");
				const [x, y, width, height] = box;
				const quad = [x, y, x + width, y, x + width, y + height, x, y + height];
				return { model: { content: quad, border: quad, width, height } };
			}
			case "Runtime.callFunctionOn": {
				const world = params["executionContextId"];
				const called = new Function(
					"document",
					`return (${String(params["functionDeclaration"])})`,
				)(
					typeof world === "number"
						? held(worlds[world - 1]).document
						: undefined,
				) as (...args: unknown[]) => unknown;
				const value = called.apply(
					typeof world === "number" ? undefined : node(params),
					((params["arguments"] ?? []) as { value: unknown }[]).map(
						(one) => one.value,
					),
				);
				if (params["returnByValue"] === true) return { result: { value } };
				return {
					result:
						value === null
							? { value }
							: keep(value as Element, params["objectGroup"]),
				};
			}
			case "Runtime.releaseObject":
				objects.delete(String(params["objectId"]));
				return {};
			case "Runtime.releaseObjectGroup":
				for (const id of groups.get(String(params["objectGroup"])) ?? [])
					objects.delete(id);
				return {};
			default:
				throw new Error(`not a command of the finder's: ${method}`);
		}
	};
	return {
		send: async (method: string, params: Record<string, unknown>) =>
			answer(method, params),
		numberOf,
		draw: (element: Element, box: Box) => boxes.set(element, box),
		hide: (element: Element) => boxes.delete(element),
		/** The iframe now shows another site's page. */
		away: (iframe: Element) => remote.add(iframe),
		/** Every frame and world is another from here. */
		reload: () => {
			load += 1;
		},
		/** The objects not let go. */
		held: () => objects.size,
	};
}

const at = (from: Document, selector: string) => from.querySelector(selector)!;
const inside = (iframe: Element) =>
	(iframe as HTMLIFrameElement).contentDocument!;
/** What is let go is let go after the answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The page: a button, and an iframe with one of the same id, and one in an iframe in it. */
function pageWithFrames() {
	const page = fakePage();
	const outer = at(document, "#outer");
	inside(outer).body.innerHTML =
		'<button id="save">In the iframe</button><iframe id="deep"></iframe>';
	const deep = at(inside(outer), "#deep");
	inside(deep).body.innerHTML = '<p>first</p><p id="note">In both</p>';
	page.draw(at(document, "#save"), [10, 10, 100, 40]);
	page.draw(outer, [200, 100, 300, 200]);
	page.draw(at(inside(outer), "#save"), [220, 120, 100, 40]);
	page.draw(deep, [220, 180, 200, 100]);
	page.draw(at(inside(deep), "#note"), [230, 250, 400, 60]);
	return { page, outer, deep };
}

beforeEach(() => {
	document.body.innerHTML =
		'<button id="save">In the page</button><iframe id="outer"></iframe>';
});

describe("an element picked in an iframe", () => {
	it("is named in the iframe's document, with the iframes that lead there, its box in the page's viewport", async () => {
		const { page, outer, deep } = pageWithFrames();
		await expect(
			nameElement(page.send, page.numberOf(at(inside(outer), "#save"))),
		).resolves.toEqual({
			selector: "#save",
			xpath: "/html/body/button",
			tag: "button",
			text: "In the iframe",
			frames: [{ selector: "#outer", xpath: "/html/body/iframe" }],
			box: { x: 220, y: 120, width: 100, height: 40 },
			shown: { x: 220, y: 120, width: 100, height: 40 },
		});
		// Past both iframes' edges: all of its box, and what they show of it.
		await expect(
			nameElement(page.send, page.numberOf(at(inside(deep), "#note"))),
		).resolves.toMatchObject({
			frames: [{ selector: "#outer" }, { selector: "#deep" }],
			box: { x: 230, y: 250, width: 400, height: 60 },
			shown: { x: 230, y: 250, width: 190, height: 30 },
		});
		await settle();
		expect(page.held()).toBe(0);
	});

	it("is named with no iframe in the page's own document", async () => {
		const { page } = pageWithFrames();
		const named = await nameElement(
			page.send,
			page.numberOf(at(document, "#save")),
		);
		expect(named.text).toBe("In the page");
		expect("frames" in named).toBe(false);
	});
});

describe("finding elements again", () => {
	const place = (selector: string, ...frames: string[]): ElementPlace => ({
		selector,
		xpath: "",
		...(frames.length === 0
			? {}
			: { frames: frames.map((one) => ({ selector: one, xpath: "" })) }),
	});

	it("looks in the iframe each was picked in, after a reload too, never at one of the same name elsewhere", async () => {
		const { page } = pageWithFrames();
		page.reload();
		const found = await findElements(page.send, [
			place("#save"),
			place("#save", "#outer"),
			place("#note", "#outer", "#deep"),
			place("#note", "#outer"),
		]);
		expect(
			found.map((one) => (one.kind === "drawn" ? one.at.shown : one.kind)),
		).toEqual([
			{ x: 10, y: 10, width: 100, height: 40 },
			{ x: 220, y: 120, width: 100, height: 40 },
			{ x: 230, y: 250, width: 190, height: 30 },
			"gone",
		]);
		await settle();
		expect(page.held()).toBe(0);
	});

	it("tells an element not drawn, one scrolled out of its iframe, one gone with its iframe, and one out of reach apart", async () => {
		const { page, outer, deep } = pageWithFrames();
		page.hide(at(document, "#save"));
		page.draw(at(inside(outer), "#save"), [220, -80, 100, 40]);
		page.away(deep);
		const wanted = [
			place("#save"),
			place("#save", "#outer"),
			place("#note", "#outer", "#deep"),
		];
		expect(await findElements(page.send, wanted)).toEqual([
			{ kind: "undrawn" },
			{
				kind: "drawn",
				at: {
					box: { x: 220, y: -80, width: 100, height: 40 },
					shown: undefined,
				},
			},
			{ kind: "unreachable" },
		]);
		outer.remove();
		expect(
			(await findElements(page.send, wanted)).map((one) => one.kind),
		).toEqual(["undrawn", "gone", "gone"]);
	});
});

describe("where a press that picked nothing went", () => {
	it("is the iframe out of reach that has the keyboard, however deep; none when the page's own has it", async () => {
		const { page, outer, deep } = pageWithFrames();
		await expect(focusedUnreachable(page.send)).resolves.toBeUndefined();
		// Each document says the iframe in it that has the keyboard.
		const focused = (from: Document, element: Element) =>
			Object.defineProperty(from, "activeElement", {
				configurable: true,
				get: () => element,
			});
		focused(document, outer);
		focused(inside(outer), deep);
		try {
			await expect(focusedUnreachable(page.send)).resolves.toBeUndefined();
			Object.defineProperty(deep, "src", {
				value: "https://pay.example.com/form",
			});
			page.away(deep);
			await expect(focusedUnreachable(page.send)).resolves.toEqual({
				src: "https://pay.example.com/form",
			});
		} finally {
			delete (document as { activeElement?: unknown }).activeElement;
		}
	});
});

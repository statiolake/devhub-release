/**
 * An Agent's eyes and hands on one page: its snapshot and its text, a ref's
 * element, the pointer and the keys. Each command goes through the client it
 * is handed, so through the policy and the gate (`debuggerMux.ts`), whichever
 * road asks: a verb (`driver.ts`) or a script (`script.ts`).
 */

import type { MuxClient } from "./debuggerMux.js";
import type { DocumentGuard } from "./documentGuard.js";
import { MODIFIER_BITS, parseKey } from "./keys.js";
import { callOn, coveredBy, elementPoint, type Point } from "./pagePoint.js";
import {
	formatSnapshot,
	refNode,
	withoutValues,
	type AxNode,
} from "./snapshot.js";
import { Refusal } from "../../model/refusal.js";
import { failureText } from "../../model/failure.js";

/** An exception thrown in the page, as Chromium tells of one. */
export interface ExceptionDetails {
	readonly text?: string;
	readonly exception?: { readonly description?: string };
}

/** What an exception said, in the page's own words: scrubbed (`programSaid`) by whoever puts them in a sentence. */
export function thrownWords(
	{ exception, text }: ExceptionDetails = {},
	unsaid = "例外",
): string {
	return exception?.description ?? text ?? unsaid;
}

/** What Chromium answers an evaluation with. */
export interface EvaluateResult {
	readonly result: { readonly value?: unknown };
	readonly exceptionDetails?: ExceptionDetails;
}

/**
 * The page's aria snapshot, Playwright MCP's format (also the script's
 * `page.ariaSnapshot`); of a page DevHub filled a secret into, with no
 * field's value.
 */
export async function pageSnapshot(
	client: MuxClient,
	guard: DocumentGuard,
): Promise<string> {
	const fills = guard.fills();
	const { nodes } = (await client.send("Accessibility.getFullAXTree")) as {
		nodes: AxNode[];
	};
	const links = new Map<number, string>();
	const linkIds = nodes
		.filter(
			(node) =>
				node.role?.value === "link" && node.backendDOMNodeId !== undefined,
		)
		.map((node) => node.backendDOMNodeId!);
	for (const id of linkIds.slice(0, 200)) {
		const href = await callOn(
			client.send,
			id,
			"function(){ return this.getAttribute && this.getAttribute('href'); }",
		).catch(() => undefined);
		if (typeof href === "string") links.set(id, href);
	}
	return formatSnapshot(
		guard.filledSince(fills) ? withoutValues(nodes) : nodes,
		links,
	);
}

/** A ref's node, still in the page: in the document the tab shows now. */
export async function nodeOf(client: MuxClient, ref: string): Promise<number> {
	const node = refNode(ref);
	const gone = new Refusal(
		`${ref} はもうページにない。スナップショットを取り直し ('devhub --tell browser snapshot')、その ref を使う。`,
	);
	let connected: unknown;
	try {
		connected = await callOn(
			client.send,
			node,
			"function(){ return this.isConnected === true && this.ownerDocument === document; }",
		);
	} catch {
		throw gone;
	}
	if (connected !== true) throw gone;
	return node;
}

/**
 * Put the pointer on an element (`elementPoint`), as a hover does. What
 * is over it once the pointer is there, the hover itself brought (a
 * tooltip).
 */
export async function hoverElement(
	client: MuxClient,
	node: number,
	name: string,
): Promise<void> {
	await movePointer(client, await elementPoint(client.send, node, name));
}

/**
 * Put the pointer on an element and answer where, the element there
 * still: the person watches the Agent's cursor glide to it first
 * (`agentCursor.ts`), and the page may scroll, move it or draw something
 * over it meanwhile — then it is measured again.
 */
async function pointAt(
	client: MuxClient,
	node: number,
	name: string,
	modifiers = 0,
): Promise<Point> {
	for (let tries = 0; tries < 3; tries += 1) {
		const at = await elementPoint(client.send, node, name);
		await movePointer(client, at, { modifiers });
		if ((await coveredBy(client.send, node, at)) === undefined) return at;
	}
	throw new Refusal(
		`${name} は動き続けていて、ポインタを合わせられない。押していない。止まってから ('wait-for --time 1' などで待って) もう一度する。`,
	);
}

/** Click an element: every verb's click, and a script's. */
export async function clickElement(
	client: MuxClient,
	node: number,
	name: string,
	{
		button = "left",
		count = 1,
		modifiers = 0,
	}: {
		readonly button?: string;
		readonly count?: number;
		readonly modifiers?: number;
	} = {},
): Promise<void> {
	const at = await pointAt(client, node, name, modifiers);
	for (let clickCount = 1; clickCount <= count; clickCount += 1)
		for (const type of ["mousePressed", "mouseReleased"])
			await client.send("Input.dispatchMouseEvent", {
				type,
				...at,
				button,
				clickCount,
				modifiers,
			});
}

/**
 * Press one element and let go at another. The end is measured once the
 * start is pressed: bringing it into view scrolls the start away. Asked
 * for before too, so that one that is not drawn is refused with nothing
 * pressed.
 */
export async function dragElement(
	client: MuxClient,
	start: { readonly node: number; readonly name: string },
	end: { readonly node: number; readonly name: string },
): Promise<void> {
	const drop = () =>
		elementPoint(client.send, end.node, end.name, { covered: true });
	await drop();
	let at = await pointAt(client, start.node, start.name);
	const button = { button: "left", clickCount: 1 };
	await client.send("Input.dispatchMouseEvent", {
		type: "mousePressed",
		...at,
		...button,
	});
	try {
		at = await drop();
		await movePointer(client, at, { button: "left" });
	} catch (error) {
		throw new Refusal(
			`${start.name} を押したあと、${end.name} まで動かせなかったので、その場で離した。${failureText(error)}`,
			undefined,
			{ cause: error },
		);
	} finally {
		// Never left held.
		await client.send("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			...at,
			...button,
		});
	}
}

/** One key, as Playwright names it, pressed and released. */
export async function pressKey(client: MuxClient, spec: string): Promise<void> {
	const { key, modifiers } = parseKey(spec);
	const text = modifiers & ~MODIFIER_BITS.Shift ? undefined : key.text;
	await client.send("Input.dispatchKeyEvent", {
		type: text === undefined ? "rawKeyDown" : "keyDown",
		key: key.key,
		code: key.code,
		windowsVirtualKeyCode: key.keyCode,
		modifiers,
		...(text === undefined ? {} : { text }),
	});
	await client.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: key.key,
		code: key.code,
		windowsVirtualKeyCode: key.keyCode,
		modifiers,
	});
}

/** `text` typed into an element a key at a time, as a person does: a page that listens for keys hears each. */
export async function typeKeys(
	client: MuxClient,
	node: number,
	text: string,
): Promise<void> {
	await client.send("DOM.focus", { backendNodeId: node });
	for (const char of text)
		await pressKey(client, char === "\n" ? "Enter" : char);
}

/**
 * The page's text, or `undefined` while it has none: between a
 * navigation's start and its document's first script context, Chromium
 * answers that it has no context to evaluate in (measured on a tab's
 * first page, sent while its element's own empty page gives way to it).
 */
export async function pageText(client: MuxClient): Promise<string | undefined> {
	let answer: EvaluateResult;
	try {
		answer = (await client.send("Runtime.evaluate", {
			expression: "document.body ? document.body.innerText : ''",
			returnByValue: true,
		})) as EvaluateResult;
	} catch (error) {
		if (
			error instanceof Error &&
			error.message === "Cannot find default execution context"
		)
			return undefined;
		throw error;
	}
	const { result } = answer;
	return typeof result.value === "string" ? result.value : undefined;
}

/** Move the page's pointer, a button held while it drags. */
async function movePointer(
	client: MuxClient,
	at: Point,
	how: { readonly modifiers?: number; readonly button?: "left" } = {},
): Promise<void> {
	await client.send("Input.dispatchMouseEvent", {
		type: "mouseMoved",
		...at,
		...how,
	});
}

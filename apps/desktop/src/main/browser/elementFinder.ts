/**
 * An element of a page the person commented on: named where it is, and
 * found there again (`docs/browser.md`, "Comments on a page").
 *
 * An element in an iframe is named in the iframe's own document, with the
 * iframes that lead there from the page's (`ElementPlace.frames`), each named
 * the same way in the document it is in. Finding it walks them again: a
 * frame's id does not outlive a reload. Where it is drawn is the page's to
 * say, not its document's (`elementBox`, `pagePoint.ts`).
 *
 * An iframe whose page is another process's is out of reach, which is not the
 * element being gone, and is said apart.
 */

import type { DevHubMethod } from "./debuggerMux.js";
import { devhubWorld } from "./devhubWorlds.js";
import {
	FIND_SOURCE,
	FOCUSED_SOURCE,
	IDENTIFY_SOURCE,
	type ElementAddress,
	type ElementIdentity,
} from "./elementIdentity.js";
import {
	elementBox,
	frameHeld,
	frameOf,
	framesOf,
	objectOf,
	type ElementBox,
	type DomNodeRef,
	type PageSender,
	letGo,
} from "./pagePoint.js";
import { thrownWords, type EvaluateResult } from "./pageThrown.js";
import { programSaid } from "../../model/programSaid.js";
import { Refusal } from "../../model/refusal.js";

/** What finds an element again in a page. */
export interface ElementPlace extends ElementAddress {
	/**
	 * The iframes it is in, outermost first, each in the document of the one
	 * before; absent when it is in the page's own.
	 */
	readonly frames?: readonly ElementAddress[];
}

/** `box` is empty for one with no box of its own. */
export interface NamedElement
	extends ElementIdentity,
		ElementPlace,
		ElementBox {}

export type FoundElement =
	| { readonly kind: "drawn"; readonly at: ElementBox }
	/** In the page and not drawn (`display: none`), or with no box of its own. */
	| { readonly kind: "undrawn" }
	/** The page no longer has it, or an iframe it was in. */
	| { readonly kind: "gone" }
	/** An iframe it was in holds a document the page's debugger does not see. */
	| { readonly kind: "unreachable" };

type Send = PageSender<DevHubMethod>;

const worldIn = (send: Send, frameId: string): Promise<number> =>
	devhubWorld(send, frameId, "comments");

async function identify(
	send: Send,
	backendNodeId: number,
	frameId: string,
): Promise<ElementIdentity> {
	const objectId = await objectOf(send, {
		backendNodeId,
		executionContextId: await worldIn(send, frameId),
	});
	try {
		const answer = (await send("Runtime.callFunctionOn", {
			objectId,
			functionDeclaration: IDENTIFY_SOURCE,
			returnByValue: true,
		})) as EvaluateResult & {
			readonly result: { readonly value?: ElementIdentity };
		};
		if (answer.exceptionDetails !== undefined || !answer.result.value)
			throw new Refusal(
				programSaid(
					thrownWords(answer.exceptionDetails, "要素の名前を読めなかった"),
				),
			);
		return answer.result.value;
	} finally {
		letGo(send, objectId);
	}
}

/** In whichever of the page's documents it is. */
export async function nameElement(
	send: Send,
	backendNodeId: number,
): Promise<NamedElement> {
	const { page, iframes } = await frameOf(send, backendNodeId);
	const documents = [page, ...iframes.map((one) => one.frameId)];
	const [identity, at, ...frames] = await Promise.all([
		identify(send, backendNodeId, documents.at(-1)!),
		elementBox(
			send,
			{ backendNodeId },
			iframes.map(({ owner }) => ({ backendNodeId: owner })),
		),
		...iframes.map(async ({ owner }, index): Promise<ElementAddress> => {
			const { selector, xpath } = await identify(
				send,
				owner,
				documents[index]!,
			);
			return { selector, xpath };
		}),
	]);
	return {
		...identity,
		...(frames.length === 0 ? {} : { frames }),
		box: at?.box ?? { x: 0, y: 0, width: 0, height: 0 },
		shown: at?.shown,
	};
}

/** Kept in `group`. */
async function elementFrom(
	send: Send,
	world: number,
	source: string,
	group: string,
	values: readonly string[] = [],
): Promise<string | undefined> {
	const { result } = (await send("Runtime.callFunctionOn", {
		executionContextId: world,
		functionDeclaration: source,
		arguments: values.map((value) => ({ value })),
		objectGroup: group,
	})) as { result: { objectId?: string } };
	return result.objectId;
}

let groups = 0;

/** `group`: for the objects `run` asks for, all let go when it ends. */
async function withObjects<T>(
	send: Send,
	run: (group: string) => Promise<T>,
): Promise<T> {
	groups += 1;
	const group = `devhub-elements-${String(groups)}`;
	try {
		return await run(group);
	} finally {
		void send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(
			() => undefined,
		);
	}
}

/**
 * One of the page's: its frame, DevHub's world there, and the iframes that lead
 * to it.
 */
interface InDocument {
	readonly frameId: string;
	readonly world: number;
	readonly iframes: readonly DomNodeRef[];
}

type DocumentFound =
	| { readonly kind: "in"; readonly document: InDocument }
	| { readonly kind: "gone" }
	| { readonly kind: "unreachable" };

/** In their order. */
export function findElements(
	send: Send,
	wanted: readonly ElementPlace[],
): Promise<readonly FoundElement[]> {
	return withObjects(send, async (group) => {
		const find = async (
			inside: InDocument,
			{ selector, xpath }: ElementAddress,
		): Promise<DomNodeRef | undefined> => {
			const objectId = await elementFrom(
				send,
				inside.world,
				FIND_SOURCE,
				group,
				[selector, xpath],
			);
			return objectId === undefined ? undefined : { objectId };
		};
		// Each document once, however many of the elements are in it.
		const documents = new Map<string, Promise<DocumentFound>>();
		const documentOf = (frames: readonly ElementAddress[]) => {
			const key = JSON.stringify(
				frames.map(({ selector, xpath }) => [selector, xpath]),
			);
			const known = documents.get(key) ?? enter(frames);
			documents.set(key, known);
			return known;
		};
		const enter = async (
			frames: readonly ElementAddress[],
		): Promise<DocumentFound> => {
			const last = frames.at(-1);
			if (last === undefined) {
				const [frameId] = await framesOf(send);
				return {
					kind: "in",
					document: {
						frameId,
						world: await worldIn(send, frameId),
						iframes: [],
					},
				};
			}
			const outer = await documentOf(frames.slice(0, -1));
			if (outer.kind !== "in") return outer;
			const { document } = outer;
			const iframe = await find(document, last);
			const held = iframe && (await frameHeld(send, iframe, document.frameId));
			if (iframe === undefined || held === undefined) return { kind: "gone" };
			if (held.remote) return { kind: "unreachable" };
			return {
				kind: "in",
				document: {
					frameId: held.frameId,
					world: await worldIn(send, held.frameId),
					iframes: [...document.iframes, iframe],
				},
			};
		};
		return Promise.all(
			wanted.map(async (one): Promise<FoundElement> => {
				const inside = await documentOf(one.frames ?? []);
				if (inside.kind !== "in") return inside;
				const element = await find(inside.document, one);
				if (element === undefined) return { kind: "gone" };
				const at = await elementBox(send, element, inside.document.iframes);
				return at === undefined ? { kind: "undrawn" } : { kind: "drawn", at };
			}),
		);
	});
}

export interface UnreachableFrame {
	/** The address it was given, "" when it was given none. */
	readonly src: string;
}

/**
 * The iframe out of the debugger's reach that has the keyboard, if one has:
 * where the person's press went when it went into one, which nothing else
 * says of it.
 */
export function focusedUnreachable(
	send: Send,
): Promise<UnreachableFrame | undefined> {
	return withObjects(send, async (group) => {
		for (let [frameId] = await framesOf(send); ; ) {
			const objectId = await elementFrom(
				send,
				await worldIn(send, frameId),
				FOCUSED_SOURCE,
				group,
			);
			if (objectId === undefined) return undefined;
			const held = await frameHeld(send, { objectId }, frameId);
			if (held === undefined) return undefined;
			if (held.remote) {
				const { result } = (await send("Runtime.callFunctionOn", {
					objectId,
					functionDeclaration: `function () { return this.src || ""; }`,
					returnByValue: true,
				})) as Pick<EvaluateResult, "result">;
				return {
					src: typeof result.value === "string" ? result.value : "",
				};
			}
			frameId = held.frameId;
		}
	});
}

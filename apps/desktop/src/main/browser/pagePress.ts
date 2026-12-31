import { type Result, ok, refused } from "../../model/result.js";
/**
 * An Agent's press on a page, pressed inside the page: never the keyboard
 * taken from the person.
 *
 * A tab's page was a `<webview>` guest in the window's document when this
 * was measured (it is a view over the window now, `tabViews.ts`; the rule
 * is kept until measured otherwise), and Chromium answers a trusted press on a guest — whatever road it came by —
 * by making the guest the focused web contents of the whole window: the
 * document's field the person was typing in loses the focus, its IME
 * composition is ended mid-word, and the keys go to the page. Measured on
 * this Electron (`test/browser`): `Input.dispatchMouseEvent`'s and
 * `webContents.sendInputEvent`'s presses, left and right, on a field and
 * on a heading, with the page's `mousedown` prevented, with the webview
 * `inert` or under `pointer-events: none`, and a touch, every one, on a tab
 * on screen and on one that is not; while a move, a wheel, a scroll or
 * pinch gesture, `Input.dispatchDragEvent`, keys and text by the page's own
 * input, `DOM.focus` and the page's own `focus()` leave the document's
 * focus alone (on screen and off it), and a press done in the page lands on
 * its node at a zoom of 150 % as at 100 %.
 *
 * So no Agent's press reaches Chromium as one. The press is done in the
 * page, as the page would see it done: at the point of the viewport the
 * Agent named, the node there (`nodeAt`, `pagePoint.ts`, through iframes in
 * another process the client attached to), its `pointerdown` and
 * `mousedown`, the focus going where the press puts it (the nearest element
 * that takes it, else nowhere), and on the release its `pointerup`,
 * `mouseup` and `click` (`auxclick`, `contextmenu` and `dblclick` as the
 * button and count say),
 * each with the client point, buttons and modifiers it would have had. It
 * runs as a user gesture, so what a click may only do with one (a popup, a
 * file chooser) it does.
 *
 * What this costs: the events are the page's untrusted ones
 * (`isTrusted` is false), and what only the browser's own press starts —
 * a text selection dragged, a native drag and drop — does not start. A
 * move with no button held is the browser's own (a hover changes no focus).
 * Touches and taps are refused, said (`policy.ts`): a touch is a press of the same kind,
 * and a page that needs one is pressed with the mouse. A press where the
 * page has nothing (off what is seen of it), or on an iframe of another
 * process (`UNSEEN_FRAME`) no client attached to, reaches nothing: refused,
 * said, never answered as one made.
 */

import type { Point } from "../../model/geometry.js";
import { failureStack, failureText } from "../../model/failure.js";
import { MODIFIER_BITS } from "./keys.js";
import {
	clientPoint,
	intoFrame,
	nodeAt,
	UNSEEN_FRAME,
	type PageSender,
	letGo,
} from "./pagePoint.js";
import { Refusal } from "../../model/refusal.js";

/** A button pressed and not yet released, on one session. */
interface Held {
	readonly button: string;
	/** The node pressed, in the page's main world: the click goes to it and the release's common ancestor. */
	readonly objectId: string | undefined;
	readonly cdpSession: string | undefined;
}

/** CDP's button names, as `MouseEvent.button`. */
const BUTTON: Readonly<Record<string, number>> = {
	left: 0,
	middle: 1,
	right: 2,
	back: 3,
	forward: 4,
};
/** And as a bit of `MouseEvent.buttons`. */
const BUTTON_BIT: Readonly<Record<string, number>> = {
	left: 1,
	right: 2,
	middle: 4,
	back: 8,
	forward: 16,
};

/** The event's own word of each modifier, from the bits the page is handed. */
const KEYS_HELD = Object.entries({
	altKey: MODIFIER_BITS.Alt,
	ctrlKey: MODIFIER_BITS.Control,
	metaKey: MODIFIER_BITS.Meta,
	shiftKey: MODIFIER_BITS.Shift,
})
	.map(([key, bit]) => `${key}: (modifiers & ${String(bit)}) !== 0`)
	.join(", ");

/**
 * The press, release or move, done in the page by `this`, the node at the
 * point; `x` and `y` its client point, in its own frame.
 */
const PRESS_IN_PAGE = `function (kind, x, y, button, buttons, detail, modifiers, pressed) {
  const up = (node) => node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentElement;
  const target = this.nodeType === 1 ? this : up(this);
  if (!target) return;
  const doc = target.ownerDocument;
  const view = doc.defaultView;
  const init = {
    bubbles: true, cancelable: true, composed: true, view,
    clientX: x, clientY: y, screenX: x, screenY: y,
    button, buttons, detail,
    ${KEYS_HELD},
  };
  const pointer = { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, pressure: buttons === 0 ? 0 : 0.5 };
  const Pointer = view.PointerEvent, Mouse = view.MouseEvent;
  if (kind === "move") {
    if (target.dispatchEvent(new Pointer("pointermove", pointer)))
      target.dispatchEvent(new Mouse("mousemove", init));
    return;
  }
  if (kind === "down") {
    if (!target.dispatchEvent(new Pointer("pointerdown", pointer))) return;
    if (!target.dispatchEvent(new Mouse("mousedown", init))) return;
    let focused = false;
    for (let node = target; node && !focused; node = up(node)) {
      if (typeof node.focus !== "function") continue;
      node.focus({ preventScroll: true });
      focused = node.getRootNode().activeElement === node;
    }
    if (!focused && doc.activeElement && doc.activeElement !== doc.body) doc.activeElement.blur();
    if (button === 2) target.dispatchEvent(new Mouse("contextmenu", init));
    return;
  }
  target.dispatchEvent(new Pointer("pointerup", pointer));
  target.dispatchEvent(new Mouse("mouseup", init));
  let clicked = target;
  if (pressed && pressed !== target) {
    const chain = new Set();
    for (let node = pressed; node; node = up(node)) chain.add(node);
    while (clicked && !chain.has(clicked)) clicked = up(clicked);
  }
  if (!clicked) return;
  if (button === 0) {
    clicked.dispatchEvent(new Pointer("click", pointer));
    if (detail === 2) clicked.dispatchEvent(new Mouse("dblclick", init));
  } else clicked.dispatchEvent(new Pointer("auxclick", pointer));
}`;

/** The node at a point, and the session it is in. */
interface Hit {
	readonly objectId: string;
	readonly cdpSession: string | undefined;
	/** The point in the node's own frame. */
	readonly client: Point;
}

/**
 * The presses of one page: the button each session holds, and the iframes
 * in another process a client attached to, to press through.
 */
export class PagePress {
	private readonly held = new Map<string, Held>();
	/** An iframe's target id (its frame id) to the session attached to it. */
	private readonly frames = new Map<string, string>();

	constructor(private readonly send: PageSender) {}

	/** Whether this is a command to press in the page rather than send. */
	handles(method: string, params: Readonly<Record<string, unknown>>): boolean {
		if (method !== "Input.dispatchMouseEvent") return false;
		const type = params["type"];
		return (
			type === "mousePressed" ||
			type === "mouseReleased" ||
			(type === "mouseMoved" && this.held.size > 0)
		);
	}

	/** Hear the attachment's events: the iframes attached, and gone. */
	event(method: string, params: Record<string, unknown>): void {
		if (method === "Target.attachedToTarget") {
			const info = params["targetInfo"] as Record<string, unknown> | undefined;
			const session = params["sessionId"];
			if (typeof info?.["targetId"] === "string" && typeof session === "string")
				this.frames.set(info["targetId"], session);
		} else if (method === "Target.detachedFromTarget") {
			const session = params["sessionId"];
			for (const [frame, one] of this.frames)
				if (one === session) this.frames.delete(frame);
			for (const [key, one] of this.held)
				if (one.cdpSession === session) this.held.delete(key);
		}
	}

	/** The attachment was made again: nothing of the last one holds. */
	clear(): void {
		this.held.clear();
		this.frames.clear();
	}

	/** Do `Input.dispatchMouseEvent`'s press, release or held move in the page. */
	async mouse(
		params: Readonly<Record<string, unknown>>,
		cdpSession: string | undefined,
	): Promise<Record<string, never>> {
		const key = cdpSession ?? "";
		const type = params["type"];
		const x = Number(params["x"]);
		const y = Number(params["y"]);
		if (!Number.isFinite(x) || !Number.isFinite(y))
			throw new Refusal("Input.dispatchMouseEvent には x と y が要る。");
		const modifiers = Number(params["modifiers"] ?? 0);
		const name =
			typeof params["button"] === "string" ? params["button"] : "left";
		const holding = this.held.get(key);
		const button = type === "mouseMoved" ? (holding?.button ?? name) : name;
		const bit = BUTTON_BIT[button] ?? 0;
		const buttons =
			typeof params["buttons"] === "number"
				? params["buttons"]
				: type === "mouseReleased"
					? 0
					: bit;
		const detail = Number(
			params["clickCount"] ?? (type === "mouseMoved" ? 0 : 1),
		);
		const found = await this.hit({ x, y }, cdpSession).catch(
			(error: unknown) => {
				if (type === "mousePressed")
					throw error instanceof Refusal
						? error
						: new Refusal(
								`(${String(Math.round(x))}, ${String(Math.round(y))}) に何があるかを調べられなかったので、押していない: ${failureText(error)}。ページが移動しているか、閉じたのかもしれない。'devhub --tell browser snapshot' でいまのページを見てから押す。`,
							);
				// The page is going, and the release or the move with it.
				console.warn(
					`[devhub] browser: an Agent's ${String(type)} did not reach the page:`,
					failureStack(error),
				);
				return undefined;
			},
		);
		if (found === undefined || found.kind === "refused") {
			if (type === "mousePressed" && found !== undefined)
				throw new Refusal(found.refusal);
			// A release still lets go, or every move after would be held.
			if (type === "mouseReleased") {
				this.held.delete(key);
				if (holding !== undefined) this.release(holding);
			}
			return {};
		}
		const hit = found.value;
		const kind =
			type === "mousePressed"
				? "down"
				: type === "mouseReleased"
					? "up"
					: "move";
		const pressed =
			kind === "up" && holding?.cdpSession === hit.cdpSession
				? holding?.objectId
				: undefined;
		try {
			await this.send(
				"Runtime.callFunctionOn",
				{
					objectId: hit.objectId,
					functionDeclaration: PRESS_IN_PAGE,
					arguments: [
						{ value: kind },
						{ value: hit.client.x },
						{ value: hit.client.y },
						{ value: BUTTON[button] ?? 0 },
						{ value: buttons },
						{ value: detail },
						{ value: modifiers },
						pressed === undefined ? { value: null } : { objectId: pressed },
					],
					userGesture: true,
					silent: true,
				},
				hit.cdpSession,
			);
		} finally {
			if (kind === "down") {
				const before = this.held.get(key);
				if (before?.objectId !== undefined) this.release(before);
				this.held.set(key, {
					button,
					objectId: hit.objectId,
					cdpSession: hit.cdpSession,
				});
			} else {
				this.release({
					button,
					objectId: hit.objectId,
					cdpSession: hit.cdpSession,
				});
				if (kind === "up") {
					this.held.delete(key);
					if (holding !== undefined) this.release(holding);
				}
			}
		}
		return {};
	}

	/**
	 * The node at a point of the session's viewport, in the main world of the
	 * frame it is in: through an iframe in another process when a client
	 * attached to it.
	 */
	private async hit(
		at: Point,
		cdpSession: string | undefined,
	): Promise<Result<Hit>> {
		const found = await nodeAt(this.send, at, cdpSession);
		const where = `(${String(Math.round(at.x))}, ${String(Math.round(at.y))})`;
		if (found === undefined)
			return refused(
				`${where} はページの見える範囲の外で、押すものがない。押していない。点は見える範囲の左上からの CSS ピクセルで言う。押す要素をスクロールして見える範囲に入れ、位置を測り直してから押す。`,
			);
		if (found.remoteFrameId !== undefined) {
			const inner = this.frames.get(found.remoteFrameId);
			if (inner === undefined)
				return refused(
					`${where} にあるのは${UNSEEN_FRAME}。ここから押しても中には届かない。押していない。中の要素は、Playwright を CDP でつないで押す ('devhub --tell browser cdp-endpoint' がつなぎ先を言う)。`,
				);
			return this.hit(
				await intoFrame(this.send, found.backendNodeId, at, cdpSession),
				inner,
			);
		}
		const { object } = (await this.send(
			"DOM.resolveNode",
			{ backendNodeId: found.backendNodeId },
			cdpSession,
		)) as { object: { objectId: string } };
		return ok({
			objectId: object.objectId,
			cdpSession: cdpSession,
			client: await clientPoint(this.send, found, at, cdpSession),
		});
	}

	private release(held: Held): void {
		if (held.objectId === undefined) return;
		letGo(this.send, held.objectId, held.cdpSession);
	}
}

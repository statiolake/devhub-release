/**
 * An Agent's press on a page, pressed inside the page: never the keyboard
 * taken from the person (#335).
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
 * page, as the page would see it done: at the point the Agent named, the
 * node there (`DOM.getNodeForLocation`, through iframes in another process
 * the client attached to), its `pointerdown` and `mousedown`, the focus going
 * where the press puts it (the nearest element that takes it, else
 * nowhere), and on the release its `pointerup`, `mouseup` and `click`
 * (`auxclick`, `contextmenu` and `dblclick` as the button and count say),
 * each with the client point, buttons and modifiers it would have had. It
 * runs as a user gesture, so what a click may only do with one (a popup, a
 * file chooser) it does.
 *
 * What this costs: the events are the page's untrusted ones
 * (`isTrusted` is false), and what only the browser's own press starts —
 * a text selection dragged, a native drag and drop — does not start. A
 * move with no button held is the browser's own (a hover changes no focus).
 * Touches and taps are refused, said: a touch is a press of the same kind,
 * and a page that needs one is pressed with the mouse.
 */

/** Send one command to the page's debugger, at the session named. */
export type PageCommand = (
	method: string,
	params: Record<string, unknown>,
	sessionId: string | undefined,
) => Promise<unknown>;

/** The input methods that would press the page as Chromium's own: refused, said. */
const TOUCHES: ReadonlySet<string> = new Set([
	"Input.dispatchTouchEvent",
	"Input.synthesizeTapGesture",
	"Input.emulateTouchFromMouseEvent",
]);

/** Why a touch is refused. */
export function touchRefusal(method: string): string | undefined {
	if (!TOUCHES.has(method)) return undefined;
	return `${method} は DevHub のブラウザのページでは使えない。タッチはマスターのキーボードをページに移してしまうので、ページは Input.dispatchMouseEvent で押す (DevHub がページの中で押す)。`;
}

/** A button pressed and not yet released, on one session. */
interface Held {
	readonly button: string;
	/** The node pressed, in the page's main world: the click goes to it and the release's common ancestor. */
	readonly objectId: string | undefined;
	readonly sessionId: string | undefined;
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

/**
 * The press, release or move, done in the page by `this`, the node at the
 * point. Its client point is the one in its own frame (the Agent's is the
 * top frame's).
 */
const PRESS_IN_PAGE = `function (kind, x, y, button, buttons, detail, modifiers, pressed) {
  const up = (node) => node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentElement;
  const target = this.nodeType === 1 ? this : up(this);
  if (!target) return;
  const doc = target.ownerDocument;
  const view = doc.defaultView;
  let cx = x, cy = y;
  const frames = [];
  for (let w = view; w && w.frameElement; w = w.parent) frames.unshift(w.frameElement);
  for (const frame of frames) {
    const box = frame.getBoundingClientRect();
    const style = frame.ownerDocument.defaultView.getComputedStyle(frame);
    cx -= box.left + frame.clientLeft + parseFloat(style.paddingLeft);
    cy -= box.top + frame.clientTop + parseFloat(style.paddingTop);
  }
  const init = {
    bubbles: true, cancelable: true, composed: true, view,
    clientX: cx, clientY: cy, screenX: cx, screenY: cy,
    button, buttons, detail,
    altKey: (modifiers & 1) !== 0, ctrlKey: (modifiers & 2) !== 0,
    metaKey: (modifiers & 4) !== 0, shiftKey: (modifiers & 8) !== 0,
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
	readonly sessionId: string | undefined;
	/** The point in that session's frame. */
	readonly x: number;
	readonly y: number;
}

/**
 * The presses of one page: the button each session holds, and the iframes
 * in another process a client attached to, to press through.
 */
export class PagePress {
	private readonly held = new Map<string, Held>();
	/** An iframe's target id (its frame id) to the session attached to it. */
	private readonly frames = new Map<string, string>();

	constructor(private readonly send: PageCommand) {}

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
				if (one.sessionId === session) this.held.delete(key);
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
		sessionId: string | undefined,
	): Promise<Record<string, never>> {
		const key = sessionId ?? "";
		const type = params["type"];
		const x = Number(params["x"]);
		const y = Number(params["y"]);
		if (!Number.isFinite(x) || !Number.isFinite(y))
			throw new Error("Input.dispatchMouseEvent には x と y が要る。");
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
		const hit = await this.hit(x, y, sessionId).catch(() => undefined);
		if (hit === undefined) {
			// Nothing there to press (the page going, a point off it): a
			// release still lets go, or every move after would be held.
			if (type === "mouseReleased") {
				this.held.delete(key);
				if (holding !== undefined) this.release(holding);
			}
			return {};
		}
		const kind =
			type === "mousePressed"
				? "down"
				: type === "mouseReleased"
					? "up"
					: "move";
		const pressed =
			kind === "up" && holding?.sessionId === hit.sessionId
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
						{ value: hit.x },
						{ value: hit.y },
						{ value: BUTTON[button] ?? 0 },
						{ value: buttons },
						{ value: detail },
						{ value: modifiers },
						pressed === undefined ? { value: null } : { objectId: pressed },
					],
					userGesture: true,
					silent: true,
				},
				hit.sessionId,
			);
		} finally {
			if (kind === "down") {
				const before = this.held.get(key);
				if (before?.objectId !== undefined) this.release(before);
				this.held.set(key, {
					button,
					objectId: hit.objectId,
					sessionId: hit.sessionId,
				});
			} else {
				this.release({
					button,
					objectId: hit.objectId,
					sessionId: hit.sessionId,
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
	 * The node at the point, in the main world of the frame it is in: through
	 * an iframe in another process when a client attached to it, else the
	 * iframe itself.
	 */
	private async hit(
		x: number,
		y: number,
		sessionId: string | undefined,
	): Promise<Hit | undefined> {
		let session = sessionId;
		let at = { x, y };
		for (let depth = 0; depth < 8; depth += 1) {
			const found = (await this.send(
				"DOM.getNodeForLocation",
				{ x: Math.round(at.x), y: Math.round(at.y) },
				session,
			).catch(() => undefined)) as { backendNodeId?: number } | undefined;
			const node = found?.backendNodeId;
			if (node === undefined) return undefined;
			const inner = await this.innerFrame(node, session);
			if (inner !== undefined) {
				session = inner.sessionId;
				at = { x: at.x - inner.left, y: at.y - inner.top };
				continue;
			}
			const resolved = (await this.send(
				"DOM.resolveNode",
				{ backendNodeId: node },
				session,
			)) as { object?: { objectId?: string } };
			const objectId = resolved.object?.objectId;
			if (objectId === undefined) return undefined;
			return { objectId, sessionId: session, ...at };
		}
		return undefined;
	}

	/** An iframe in another process at `node`, attached: its session and where its content starts. */
	private async innerFrame(
		node: number,
		sessionId: string | undefined,
	): Promise<{ sessionId: string; left: number; top: number } | undefined> {
		if (this.frames.size === 0) return undefined;
		const described = (await this.send(
			"DOM.describeNode",
			{ backendNodeId: node },
			sessionId,
		).catch(() => undefined)) as
			| { node?: { frameId?: string; contentDocument?: unknown } }
			| undefined;
		const frameId = described?.node?.frameId;
		if (frameId === undefined || described?.node?.contentDocument !== undefined)
			return undefined;
		const inner = this.frames.get(frameId);
		if (inner === undefined) return undefined;
		const box = (await this.send(
			"DOM.getBoxModel",
			{ backendNodeId: node },
			sessionId,
		).catch(() => undefined)) as { model?: { content?: number[] } } | undefined;
		const content = box?.model?.content;
		if (content === undefined || content.length < 2) return undefined;
		return { sessionId: inner, left: content[0] ?? 0, top: content[1] ?? 0 };
	}

	private release(held: Held): void {
		if (held.objectId === undefined) return;
		void this.send(
			"Runtime.releaseObject",
			{ objectId: held.objectId },
			held.sessionId,
		).catch(() => undefined);
	}
}

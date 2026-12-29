/**
 * An extension page's web frames (`docs/extensions.md`, "Web
 * frames"): `devhub-frame://<token>/<path>`.
 *
 * A `frame` node is a sandboxed iframe (`sandbox="allow-scripts
 * allow-same-origin allow-forms"`: its origin is its own token's,
 * `devhub-frame://<token>`, never its page's) on the Editor page or a page
 * host. Its page makes a random token, registers it here
 * (`WEB_FRAME_CALLS.register`) and only then loads the iframe. Each file the
 * frame loads comes to this handler, which asks the page that registered the
 * token (`onRead`); the page asks the UI host, which reads the extension's
 * `page/` or asks the part that served the directory, over the port mesh.
 * Main never reads a frame's file itself.
 *
 * Every answer, a refusal included, carries the frame's policy (`frameCsp`):
 * nothing but its own token's files, no network, no nested frame, worker or
 * plugin. A form's `submit` fires for the frame's own script to handle
 * (`allow-forms`; without it the browser fires nothing and the script never
 * learns why), and that is all it does: a form is sent nowhere, its own
 * token included (`form-action 'none'`). An HTML file gets DevHub's frame
 * script first (after its doctype, so the document keeps its mode): the
 * theme's colours as CSS variables, `devhub.post`/`devhub.onMessage`,
 * `<Esc><Esc>` handed back to the page, the focus coming and going said to
 * it, and every error the frame's scripts leave unhandled said to it with
 * its stack; and it takes the theme's changes the page sends (`theme`), so a
 * frame is never in the colours it was opened in. The frame's scripts are of its
 * own origin, so that error is the script's own: in an opaque origin every
 * file the frame loads is another origin's, and the browser hides what such a
 * script throws behind "Script error." (and drops its rejections). A navigation of the frame elsewhere is refused by
 * `sendLinksToTheBrowser` (`staysInItsFrame`, `isFrameOf`).
 *
 * `/.devhub/` on every frame's origin is DevHub's own: the UI parts
 * (`docs/extensions.md`, "The UI parts"; `scripts/build-frame-parts.mjs`),
 * answered here and never asked of the page. A frame has them by linking
 * them, under the policy it has anyway.
 */

import { limitLength } from "../../model/amounts.js";
import { doctypeApart } from "../../model/htmlPolicy.js";
import { MODIFIER_KEYS } from "../../model/vimKeys.js";
import { servedTypeOf } from "../contentTypes.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	FRAME_SCHEME,
	frameOrigin,
	FRAME_GONE,
	WEB_FRAME_CALLS,
	type FrameTheme,
	type WebFrameAnswerWire,
	type WebFrameReadWire,
} from "../../ipc/webFrames.js";
import { failureText } from "../../model/failure.js";
import { electron } from "../electron.js";
import { documentsHeld } from "../pageDocument.js";
import { answerCalls, pageIpc } from "../pageIpc.js";
import { builtPath } from "./appRoot.js";
import { PAGE_REQUEST_TIMEOUT_MS } from "../../ipc/extensionHost.js";

/** The scheme's privileges, registered before `ready` (`main.ts`). */
export const FRAME_SCHEME_PRIVILEGES = {
	scheme: FRAME_SCHEME,
	privileges: {
		standard: true,
		secure: true,
		supportFetchAPI: true,
		corsEnabled: true,
	},
} as const;

/**
 * How long a file may take: longer than the page's own wait on the UI host,
 * so the page's reason is the one said.
 */
const READ_TIMEOUT_MS = PAGE_REQUEST_TIMEOUT_MS + 5_000;

/**
 * Where the UI parts are on a frame's origin, and in the app. A path of a
 * URL, not a folder: no Workspace's `.devhub` is under it.
 */
const PARTS_PATH = ".devhub/";
const PARTS_DIRECTORY = builtPath("frameParts");

/** A frame's policy: its own token's files and nothing else. */
export function frameCsp(token: string): string {
	const own = frameOrigin(token);
	return [
		"default-src 'none'",
		`script-src ${own} 'unsafe-inline' 'wasm-unsafe-eval'`,
		`style-src ${own} 'unsafe-inline'`,
		`img-src ${own} data: blob:`,
		`font-src ${own} data:`,
		`media-src ${own} data: blob:`,
		// Its own files only (a visualizer fetches its `.wasm`): DevHub's
		// bytes over the mesh, not the network.
		`connect-src ${own}`,
		"frame-src 'none'",
		"child-src 'none'",
		"worker-src 'none'",
		"object-src 'none'",
		"form-action 'none'",
		"base-uri 'none'",
	].join("; ");
}

/**
 * DevHub's frame script, first in each HTML file. Its key listener is on
 * `window` in the capture phase, before any of the frame's own: a second
 * `<Esc>` straight after a first (no other key between) goes back to the
 * page; the first `<Esc>` is the frame's. Its document is hidden while its page
 * is off screen, as a tab's is in a browser (`document.hidden`,
 * `visibilityState`, `visibilitychange`): the engine says it of the window
 * alone. WebRTC is taken away:
 * its traffic is outside the policy. An uncaught error or an unhandled
 * rejection is said to the page (`error`, its stack) once every listener has
 * had it, unless the frame's own listener handled it (`preventDefault`, the
 * web's way to say an error is dealt with).
 */
export const FRAME_SCRIPT = `(() => {
  const parentWindow = window.parent;
  const send = (data) => parentWindow.postMessage({ devhubFrame: data }, "*");
  const listeners = new Set();
  Object.defineProperty(window, "devhub", {
    value: Object.freeze({
      post: (message) => send({ kind: "message", message: JSON.parse(JSON.stringify(message ?? null)) }),
      onMessage: (fn) => {
        listeners.add(fn);
        return { dispose: () => listeners.delete(fn) };
      },
    }),
  });
  const engines = (name) => Object.getOwnPropertyDescriptor(Document.prototype, name).get;
  const hidden = engines("hidden");
  const visibilityState = engines("visibilityState");
  let offScreen = false;
  Object.defineProperties(document, {
    hidden: { get: () => offScreen || hidden.call(document) },
    visibilityState: { get: () => (offScreen ? "hidden" : visibilityState.call(document)) },
  });
  window.addEventListener("message", (event) => {
    if (event.source !== parentWindow) return;
    const data = event.data && event.data.devhubFrame;
    if (!data) return;
    if (data.kind === "message") for (const fn of [...listeners]) fn(data.message);
    if (data.kind === "shown") {
      const before = document.visibilityState;
      offScreen = !data.shown;
      if (document.visibilityState !== before)
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    }
    if (data.kind === "theme") {
      // The new colours land in one frame, whatever has a transition.
      const root = document.documentElement;
      root.dataset.recoloring = "";
      for (const [name, value] of data.properties) root.style.setProperty(name, value);
      void root.offsetHeight;
      requestAnimationFrame(() => delete root.dataset.recoloring);
    }
  });
  const modifiers = ${JSON.stringify([...MODIFIER_KEYS])};
  let escaped = false;
  window.addEventListener("keydown", (event) => {
    const plain = !event.metaKey && !event.altKey && !event.shiftKey;
    if (plain && !event.ctrlKey && event.key === "Escape") {
      if (escaped) {
        event.preventDefault();
        event.stopImmediatePropagation();
        escaped = false;
        send({ kind: "leave" });
        return;
      }
      escaped = true;
      return;
    }
    if (!modifiers.includes(event.key)) escaped = false;
  }, true);
  const described = (value) =>
    value instanceof Error
      ? (typeof value.stack === "string" && value.stack !== "" ? value.stack : value.name + ": " + value.message)
      : String(value);
  const unhandled = (event, text) =>
    setTimeout(() => {
      if (!event.defaultPrevented) send({ kind: "error", text });
    }, 0);
  window.addEventListener("error", (event) =>
    unhandled(
      event,
      event.error === undefined || event.error === null
        ? event.message + " (" + event.filename + ":" + event.lineno + ":" + event.colno + ")"
        : described(event.error),
    ),
  );
  window.addEventListener("unhandledrejection", (event) =>
    unhandled(event, "処理されない Promise の拒否: " + described(event.reason)),
  );
  window.addEventListener("focus", () => send({ kind: "entered" }));
  window.addEventListener("blur", () => send({ kind: "exited" }));
  window.addEventListener("pointermove", (event) => send({ kind: "pointer", x: event.clientX, y: event.clientY }), { passive: true });
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCRtpSender", "RTCRtpReceiver"]) {
    delete window[name];
  }
  window.addEventListener("load", () => send({ kind: "ready" }));
})();`;

/** The frame script and the page's appearance, after the doctype of `html`. */
export function withFrameScript(html: string, properties: FrameTheme): string {
	const theme =
		properties.length === 0
			? ""
			: // Over the parts' own values for a page nobody told its theme.
				`<style>:root:root{${properties
					.map(([name, value]) => `${name}:${value};`)
					.join("")}}</style>`;
	const prelude = `${theme}<script>${FRAME_SCRIPT}</script>`;
	const [doctype, rest] = doctypeApart(html);
	return doctype + prelude + rest;
}

/** Each registered token's page, and the appearance its document starts in. */
const registered = new Map<
	string,
	{ readonly page: Electron.WebContents; readonly theme: FrameTheme }
>();
const waiting = new Map<
	number,
	{
		readonly contents: Electron.WebContents;
		readonly done: (answer: WebFrameAnswerWire) => void;
	}
>();
let nextRead = 1;
/** The frames of a page's document go as it ends. */
const heldBy = documentsHeld((page) => {
	const { session } = page;
	return () => {
		for (const [each, frame] of registered)
			if (frame.page === page) forget(each, session);
		for (const [id, one] of waiting)
			if (one.contents === page) one.done({ id, error: FRAME_GONE });
	};
});

/** Whether `url` is a frame `contents` registered (a navigation it may make). */
export function isFrameOf(
	url: string,
	contents: Electron.WebContents,
): boolean {
	if (!url.startsWith(`${FRAME_SCHEME}://`)) return false;
	try {
		return registered.get(new URL(url).host)?.page === contents;
	} catch {
		return false;
	}
}

function refusal(token: string, status: number, text: string): Response {
	return new Response(text, {
		status,
		headers: frameHeaders(token, "text/plain; charset=utf-8"),
	});
}

function frameHeaders(token: string, type: string): Record<string, string> {
	return {
		"Content-Type": type,
		"Content-Security-Policy": frameCsp(token),
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "no-store",
	};
}

function ask(
	contents: Electron.WebContents,
	request: Omit<WebFrameReadWire, "id">,
): Promise<WebFrameAnswerWire> {
	const id = nextRead++;
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			waiting.delete(id);
			resolve({
				id,
				error: `the page did not answer in ${limitLength(READ_TIMEOUT_MS, "en")}`,
			});
		}, READ_TIMEOUT_MS);
		waiting.set(id, {
			contents,
			done: (answer) => {
				clearTimeout(timer);
				waiting.delete(id);
				resolve(answer);
			},
		});
		contents.send(WEB_FRAME_CALLS.onRead.channel, { id, ...request });
	});
}

/** `page` lets go of its frame `token`; nothing where the token is another page's. */
function unregister(
	page: Electron.WebContents,
	token: string,
	session: Electron.Session,
): void {
	if (registered.get(token)?.page === page) forget(token, session);
}

/**
 * A frame gone: its token serves no more, and what its origin stored (its
 * origin is its token's alone, so nothing will read it again) is cleared.
 */
function forget(token: string, session: Electron.Session): void {
	registered.delete(token);
	session
		.clearStorageData({ origin: frameOrigin(token) })
		.catch((error: unknown) => {
			console.error(
				`the storage of frame ${token} could not be cleared: ${failureText(error)}`,
			);
		});
}

/** One of the UI parts' files; what is not one is said with those there are. */
async function part(token: string, name: string): Promise<Response> {
	// One directory, no path in it: nothing of the app's beside it is served.
	if (!/^[\w-]+(?:\.[\w-]+)+$/u.test(name))
		return refusal(token, 404, `/${PARTS_PATH}${name}: no such part`);
	try {
		return new Response(
			new Uint8Array(await readFile(join(PARTS_DIRECTORY, name))),
			{
				headers: frameHeaders(token, servedTypeOf(name)),
			},
		);
	} catch (error) {
		const why = failureText(error);
		console.error(`a frame's UI part could not be read: ${why}`);
		return refusal(
			token,
			404,
			`/${PARTS_PATH}${name} could not be read (${why}). The parts are /${PARTS_PATH}parts.css and /${PARTS_PATH}parts.js.`,
		);
	}
}

/**
 * The scheme's handler and the pages' channels.
 */
export function installWebFrames(): void {
	const { protocol } = electron;
	// The Editor page's and a page host's: DevHub's own pages, so behind the
	// one guard (`pageIpc.ts`) like every other call — a browser tab must
	// not register a frame token, or the scheme would serve it.
	answerCalls(pageIpc(), WEB_FRAME_CALLS, {
		register: (page, token, theme) => {
			if (registered.has(token))
				throw new Error(`frame ${token} is registered already`);
			registered.set(token, { page, theme });
			heldBy(page);
		},
		unregister: (page, token) => {
			unregister(page, token, page.session);
		},
		answer: (page, answer) => {
			const one = waiting.get(answer.id);
			// Only the page asked may answer.
			if (one === undefined || one.contents !== page) return;
			one.done(answer);
		},
	});
	protocol.handle(FRAME_SCHEME, async (request) => {
		const url = new URL(request.url);
		const token = url.host;
		const frame = registered.get(token);
		if (frame === undefined || frame.page.isDestroyed()) {
			return refusal(token, 404, FRAME_GONE);
		}
		let path: string;
		try {
			path = decodeURIComponent(url.pathname).replace(/^\//u, "");
		} catch {
			return refusal(token, 400, `${request.url}: not a path`);
		}
		if (path.startsWith(PARTS_PATH))
			return part(token, path.slice(PARTS_PATH.length));
		const answer = await ask(frame.page, { token, path });
		if ("error" in answer) return refusal(token, 404, answer.error);
		const type = servedTypeOf(path);
		if (type.startsWith("text/html")) {
			const html = withFrameScript(
				new TextDecoder().decode(answer.bytes),
				frame.theme,
			);
			return new Response(html, { headers: frameHeaders(token, type) });
		}
		return new Response(new Uint8Array(answer.bytes), {
			headers: frameHeaders(token, type),
		});
	});
}

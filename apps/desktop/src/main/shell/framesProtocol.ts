/**
 * An extension page's web frames (`docs/editor-extensions.md`, "Web
 * frames"): `devhub-frame://<token>/<path>`.
 *
 * A `frame` node is a sandboxed iframe (`sandbox="allow-scripts
 * allow-same-origin"`: its origin is its own token's, `devhub-frame://<token>`,
 * never its page's) on the Editor page or a right area. Its page makes a random
 * token, registers it here (`WebFramesBridge.register`) and only then loads
 * the iframe. Each file the frame loads comes to this handler, which asks
 * the page that registered the token (`frameRead`); the page asks the UI
 * host, which reads the extension's `page/` or asks the part that served the
 * directory, over the port mesh. Main never reads a frame's file itself.
 *
 * Every answer, a refusal included, carries the frame's policy (`frameCsp`):
 * nothing but its own token's files, no network, no nested frame, worker,
 * form or plugin. An HTML file gets DevHub's frame script first (after its
 * doctype, so the document keeps its mode): the theme's colours as CSS
 * variables, `devhub.post`/`devhub.onMessage`, `<C-w>` and `<Esc><Esc>`
 * handed back to the page, and every error the frame's scripts leave
 * unhandled said to the page with its stack. The frame's scripts are of its
 * own origin, so that error is the script's own: in an opaque origin every
 * file the frame loads is another origin's, and the browser hides what such a
 * script throws behind "Script error." (and drops its rejections). A navigation of the frame elsewhere is refused by
 * `sendLinksToTheBrowser` (`staysInItsFrame`, `isFrameOf`).
 */

import { extname } from "node:path";
import {
	CHANNELS,
	type WebFrameAnswerWire,
	type WebFrameReadWire,
} from "../../ipc/contract.js";
import { paletteVariables, type ShellPalette } from "../../ipc/palette.js";
import { electron } from "../electron.js";
import { pageIpc } from "../pageIpc.js";

export const FRAME_SCHEME = "devhub-frame";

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
 * How long a file may take: longer than the page's own wait on the UI host
 * (`PART_CALL_TIMEOUT_MS`), so the page's reason is the one said.
 */
const READ_TIMEOUT_MS = 45_000;

const TOKEN = /^[0-9a-f-]{16,64}$/u;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".wasm": "application/wasm",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
};

export function frameContentType(path: string): string {
	return (
		CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream"
	);
}

/** A frame's policy: its own token's files and nothing else. */
export function frameCsp(token: string): string {
	const own = `${FRAME_SCHEME}://${token}`;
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
 * `window` in the capture phase, before any of the frame's own: `<C-w>`
 * and a second `<Esc>` straight after a first (no other key between) go
 * back to the page; the first `<Esc>` is the frame's. WebRTC is taken away:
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
  window.addEventListener("message", (event) => {
    if (event.source !== parentWindow) return;
    const data = event.data && event.data.devhubFrame;
    if (data && data.kind === "message") for (const fn of [...listeners]) fn(data.message);
  });
  let escaped = false;
  window.addEventListener("keydown", (event) => {
    const plain = !event.metaKey && !event.altKey && !event.shiftKey;
    if (plain && event.ctrlKey && event.code === "KeyW") {
      event.preventDefault();
      event.stopImmediatePropagation();
      escaped = false;
      send({ kind: "leave", key: "<C-w>" });
      return;
    }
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
    if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) escaped = false;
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
    unhandled(event, "a promise was rejected and not handled: " + described(event.reason)),
  );
  window.addEventListener("focus", () => send({ kind: "entered" }));
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCRtpSender", "RTCRtpReceiver"]) {
    delete window[name];
  }
  window.addEventListener("load", () => send({ kind: "ready" }));
})();`;

/** The frame script and the theme's colours, after the doctype of `html`. */
export function withFrameScript(
	html: string,
	palette: ShellPalette | undefined,
): string {
	const theme =
		palette === undefined
			? ""
			: `<style>:root{${paletteVariables(palette)
					.map(([name, value]) =>
						name.startsWith("--")
							? `--devhub-${name.slice(2)}:${value};`
							: `${name}:${value};`,
					)
					.join("")}}</style>`;
	const prelude = `${theme}<script>${FRAME_SCRIPT}</script>`;
	const doctype = /^\uFEFF?\s*<!doctype[^>]*>/iu.exec(html);
	if (doctype === null) return prelude + html;
	return doctype[0] + prelude + html.slice(doctype[0].length);
}

/** Each registered token's page. */
const registered = new Map<string, Electron.WebContents>();
const waiting = new Map<
	number,
	{
		readonly contents: Electron.WebContents;
		readonly done: (answer: WebFrameAnswerWire) => void;
	}
>();
let nextRead = 1;

/** Whether `url` is a frame `contents` registered (a navigation it may make). */
export function isFrameOf(
	url: string,
	contents: Electron.WebContents,
): boolean {
	if (!url.startsWith(`${FRAME_SCHEME}://`)) return false;
	try {
		return registered.get(new URL(url).host) === contents;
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
				error: `the page did not answer in ${String(READ_TIMEOUT_MS / 1000)} s`,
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
		contents.send(CHANNELS.frameRead, { id, ...request });
	});
}

/**
 * A frame gone: its token serves no more, and what its origin stored (its
 * origin is its token's alone, so nothing will read it again) is cleared.
 */
function forget(token: string, session: Electron.Session): void {
	registered.delete(token);
	session
		.clearStorageData({ origin: `${FRAME_SCHEME}://${token}` })
		.catch((error: unknown) => {
			console.error(
				`the storage of frame ${token} could not be cleared: ${error instanceof Error ? error.message : String(error)}`,
			);
		});
}

/**
 * The scheme's handler and the pages' channels. `palette` is the theme the
 * frame script gives.
 */
export function installWebFrames(
	palette: () => ShellPalette | undefined,
): void {
	const { protocol } = electron;
	// The Editor page's and a right area's: DevHub's own pages, so behind the
	// one guard (`pageIpc.ts`) like every other channel — a browser tab must
	// not register a frame token, or the scheme would serve it.
	const ipc = pageIpc();
	ipc.handle(CHANNELS.frameRegister, (event, token: unknown) => {
		if (typeof token !== "string" || !TOKEN.test(token)) {
			throw new Error(`${String(token)} is not a frame token`);
		}
		if (registered.has(token))
			throw new Error(`frame ${token} is registered already`);
		const contents = event.sender;
		const { session } = contents;
		registered.set(token, contents);
		contents.once("destroyed", () => {
			if (registered.get(token) === contents) forget(token, session);
		});
	});
	ipc.on(CHANNELS.frameUnregister, (event, token: unknown) => {
		if (typeof token === "string" && registered.get(token) === event.sender) {
			forget(token, event.sender.session);
		}
	});
	ipc.on(CHANNELS.frameAnswer, (event, answer: WebFrameAnswerWire) => {
		const one = waiting.get(answer.id);
		// Only the page asked may answer.
		if (one === undefined || one.contents !== event.sender) return;
		one.done(answer);
	});
	protocol.handle(FRAME_SCHEME, async (request) => {
		const url = new URL(request.url);
		const token = url.host;
		const contents = registered.get(token);
		if (contents === undefined || contents.isDestroyed()) {
			return refusal(token, 404, `${request.url}: no such frame`);
		}
		let path: string;
		try {
			path = decodeURIComponent(url.pathname).replace(/^\//u, "");
		} catch {
			return refusal(token, 400, `${request.url}: not a path`);
		}
		const answer = await ask(contents, { token, path });
		if ("error" in answer) return refusal(token, 404, answer.error);
		const type = frameContentType(path);
		if (type.startsWith("text/html")) {
			const html = withFrameScript(
				new TextDecoder().decode(answer.bytes),
				palette(),
			);
			return new Response(html, { headers: frameHeaders(token, type) });
		}
		return new Response(new Uint8Array(answer.bytes), {
			headers: frameHeaders(token, type),
		});
	});
}

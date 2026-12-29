/**
 * A sandboxed page: where DevHub runs code it does not answer for (the `ui`
 * parts of extensions and the person's commands, `extensions/uiRunner.ts`;
 * an Agent's `browser run` script, `browser/scriptPage.ts`).
 *
 * It is one hidden renderer: an unattached `WebContentsView` (a hidden
 * window would keep DevHub open on Linux when its last window closes),
 * `sandbox: true`, context isolation, no Node in the page or its Workers, a
 * preload that is the bridge for main's messages alone
 * (`src/sandboxedPage/preload.ts`), a session of its kind's own (in memory)
 * that serves its directory of the build under `devhub-app://<host>/` with
 * its policy on every response, refuses every permission and cancels every
 * request to the network. What it can do is what the port main gives it can.
 */

import { contentTypeOf } from "./contentTypes.js";
import { PAGE_SCHEME } from "../model/origins.js";
import { readFile } from "node:fs/promises";
import { basename, join, normalize } from "node:path";
import { isWithin } from "../model/pathWithin.js";
import { programSaid } from "../model/programSaid.js";
import { SANDBOXED_PAGE_POST } from "../sandboxedPage/protocol.js";
import { electron } from "./electron.js";
import type { MeshPort } from "./extensionHosts/hosts.js";
import { type BuiltPart, builtPath } from "./shell/appRoot.js";

/** One of the kinds of sandboxed page. */
export interface SandboxedPageKind {
	/** Which part of the build it is, and its session's name after `devhub-`. */
	readonly name: BuiltPart;
	/** The policy on the response for a file of it, by its name. */
	readonly csp: (file: string) => string;
	/** What its console's warnings are logged under. */
	readonly label: string;
}

export interface SandboxedPage {
	/** What the page lives by (Electron's view), held with it: an unattached view nothing holds is collected. */
	readonly holds: unknown;
	/** Settles when the page has loaded (or could not be). */
	readonly loaded: Promise<void>;
	/** Say `message` to the page's window, handing `ports` over. */
	post(message: unknown, ports: readonly MeshPort[]): void;
	/** Once, when the page's process is gone. */
	onGone(listener: (reason: string) => void): void;
	/** End the page, and all that runs in it, whatever it is doing. */
	close(): void;
}

/** Each kind's session, set up once. */
const sessions = new Map<string, Electron.Session>();

function sessionFor(
	kind: SandboxedPageKind,
	directory: string,
): Electron.Session {
	const made = sessions.get(kind.name);
	if (made !== undefined) return made;
	const session = electron.session.fromPartition(`devhub-${kind.name}`);
	const base = normalize(directory);
	session.protocol.handle(PAGE_SCHEME, async (request) => {
		const url = new URL(request.url);
		const path = normalize(join(base, decodeURIComponent(url.pathname)));
		const type = contentTypeOf(path);
		if (!isWithin(path, base) || type === undefined) {
			return new Response(null, { status: 404 });
		}
		return new Response(await readFile(path), {
			headers: {
				"content-type": type,
				"content-security-policy": kind.csp(basename(path)),
			},
		});
	});
	// The policy is the guard; this is a second one: nothing in the page
	// reaches the network, nor any permission.
	session.webRequest.onBeforeRequest(
		{ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
		(_details, callback) => callback({ cancel: true }),
	);
	session.setPermissionRequestHandler((_contents, _permission, callback) =>
		callback(false),
	);
	session.setPermissionCheckHandler(() => false);
	sessions.set(kind.name, session);
	return session;
}

/**
 * A page of `kind`, its origin `devhub-app://<host>`: two pages of one host
 * share what an origin shares (its storage, its channels, perhaps its
 * process). `directory` is the app's own build of it unless a test names one.
 */
export function openSandboxedPage(
	kind: SandboxedPageKind,
	host: string,
	directory = builtPath(kind.name),
): SandboxedPage {
	const view = new electron.WebContentsView({
		webPreferences: {
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInWorker: false,
			nodeIntegrationInSubFrames: false,
			webSecurity: true,
			session: sessionFor(kind, directory),
			preload: join(directory, "preload.js"),
			// Never throttled for being unseen: throttled as a hidden page is,
			// the ui parts' 1 s watch read a Worker that answers at once as hung
			// and killed it (measured).
			backgroundThrottling: false,
		},
	});
	const contents = view.webContents;
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.on("console-message", (event) => {
		if (event.level === "error" || event.level === "warning") {
			process.stderr.write(`[${kind.label}] ${programSaid(event.message)}\n`);
		}
	});
	const gone: ((reason: string) => void)[] = [];
	const goneWith = (reason: string): void => {
		for (const listener of gone.splice(0)) listener(reason);
	};
	contents.on("render-process-gone", (_event, details) =>
		goneWith(`exited (${details.reason}, code ${String(details.exitCode)})`),
	);
	contents.once("destroyed", () => goneWith("was closed"));
	return {
		holds: view,
		loaded: contents.loadURL(`${PAGE_SCHEME}://${host}/index.html`),
		post: (message, ports) => {
			if (contents.isDestroyed()) return;
			contents.postMessage(
				SANDBOXED_PAGE_POST,
				message,
				ports as Electron.MessagePortMain[],
			);
		},
		onGone: (listener) => gone.push(listener),
		close: () => {
			if (!contents.isDestroyed()) contents.close();
		},
	};
}

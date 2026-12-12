/**
 * The UI part runner (`docs/editor-extensions.md`, "Hosts and the one RPC";
 * the `ui` part runner): main's side. The broker asks for a `ui` part (`part/runUi`); main
 * reads the part's bundle on this Mac, hands it and the part's port to the
 * runner's page, and only then connects the port's other end to the UI host
 * as that part (`HostPeer` `uiPart`, `hosts.ts`).
 *
 * **The runner** is one hidden renderer: an unattached `WebContentsView` (a
 * hidden window would keep DevHub open on Linux when its last window
 * closes), `sandbox: true`, context isolation, no Node in the page or its
 * Workers, a preload that is the port bridge alone, a session of its own
 * (in memory) that serves `out/ui-runner/` under `devhub-app://ui-runner/`
 * with `UI_RUNNER_CSP` on every response, refuses every permission and
 * cancels every request to the network.
 *
 * **The restart rule.** A runner that dies takes its Workers with it: their
 * ports close, and the broker restarts each part (its own rule), whose
 * `part/runUi` makes the runner again here, charged to the runner's own
 * `RestartBudget` (5 in 3 minutes); past it the runner is `down` and every
 * `part/runUi` is refused with why.
 */

import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import { partFormat } from "../../extensionHost/parts/format.js";
import { RestartBudget } from "../../extensionHost/restarts.js";
import {
	UI_RUNNER_CSP,
	UI_RUNNER_END_ALL,
	UI_RUNNER_PART,
	type UiPartStart,
} from "../../extensionUiRunner/protocol.js";
import { electron } from "../electron.js";
import type { MeshPort } from "../extensionHosts/hosts.js";
import { APP_ROOT } from "../shell/appRoot.js";

/** The app's build of the runner (`scripts/build-ui-runner.mjs`). */
export const UI_RUNNER_DIRECTORY = join(APP_ROOT, "out", "ui-runner");

/** A Worker that has not answered a ping for this long is ended. */
export const HANG_MS = 10_000;

/** The runner's page, as `UiRunner` uses it. */
export interface RunnerPage {
	/** What the page lives by (Electron's view), held with it. */
	readonly holds?: unknown;
	/** Settles when the page has loaded (or could not be). */
	readonly loaded: Promise<void>;
	/** Start a part in a Worker of its own, its port transferred. */
	run(start: UiPartStart, port: MeshPort): void;
	/** End every Worker (the UI host went with their ports). */
	endAll(reason: string): void;
	/** Once, when the page's process is gone. */
	onGone(listener: (reason: string) => void): void;
	close(): void;
}

export interface UiRunnerPorts {
	open(): RunnerPage;
	now(): number;
	log(line: string): void;
}

export type UiRunnerState =
	| { readonly state: "stopped" }
	| { readonly state: "running" }
	| { readonly state: "down"; readonly message: string };

export class UiRunner {
	readonly #ports: UiRunnerPorts;
	readonly #budget = new RestartBudget();
	#page: RunnerPage | undefined;
	#down: string | undefined;
	#disposed = false;

	constructor(ports: UiRunnerPorts) {
		this.#ports = ports;
	}

	get state(): UiRunnerState {
		if (this.#down !== undefined) return { state: "down", message: this.#down };
		return { state: this.#page === undefined ? "stopped" : "running" };
	}

	/** Start `start` in a Worker with `port`, the runner made if need be. */
	async run(start: UiPartStart, port: MeshPort): Promise<void> {
		const page = this.#ensure();
		await page.loaded;
		if (this.#page !== page) {
			throw new Error(
				`the UI part runner went before the ui part of ${start.repository} could start`,
			);
		}
		page.run(start, port);
	}

	/** The UI host went: every Worker ends (not the runner's fault). */
	endAll(reason: string): void {
		this.#page?.endAll(reason);
	}

	dispose(): void {
		this.#disposed = true;
		const page = this.#page;
		this.#page = undefined;
		page?.close();
	}

	#ensure(): RunnerPage {
		if (this.#disposed) throw new Error("DevHub is quitting");
		if (this.#down !== undefined) {
			throw new Error(`the UI part runner is down: ${this.#down}`);
		}
		if (this.#page !== undefined) return this.#page;
		const page = this.#ports.open();
		this.#page = page;
		page.loaded.catch((failure: unknown) => {
			if (this.#page !== page) return;
			this.#gone(page, `could not load: ${text(failure)}`);
		});
		page.onGone((reason) => this.#gone(page, reason));
		return page;
	}

	#gone(page: RunnerPage, reason: string): void {
		if (this.#page !== page) return;
		this.#page = undefined;
		page.close();
		if (this.#disposed) return;
		const message = `the UI part runner ${reason}`;
		if (!this.#budget.take(this.#ports.now())) {
			this.#down = `${message}, and has been restarted as often as the rule allows (5 times in 3 minutes)`;
			this.#ports.log(this.#down);
			return;
		}
		// Made again by the next part's start: the broker restarts each part.
		this.#ports.log(`${message}; it is made again for the next ui part`);
	}
}

/**
 * What main reads of a `ui` part to run it: its bundle, inside the
 * extension's directory on this Mac, and how Node would read it.
 */
export async function uiPartStart(
	extension: BrokerExtension,
	hangMs = HANG_MS,
): Promise<UiPartStart> {
	const part = extension.manifest.parts.ui;
	if (part === undefined) {
		throw new Error(`${extension.manifest.name} has no ui part`);
	}
	const directory = normalize(extension.directory);
	const main = normalize(join(directory, part.main));
	if (!main.startsWith(directory + sep)) {
		throw new Error(
			`the ui part of ${extension.manifest.name} names ${part.main}, outside its directory`,
		);
	}
	const source = await readFile(main, "utf8");
	return {
		repository: extension.repository,
		main,
		source,
		format: partFormat(main, directory, source),
		hangMs,
	};
}

function text(failure: unknown): string {
	return failure instanceof Error ? failure.message : String(failure);
}

// --- Electron ---------------------------------------------------------------

/** The runner's origin in its own session. */
const RUNNER_ORIGIN = "devhub-app://ui-runner";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
};

/** The session the runner's pages share, set up once. */
let runnerSession: Electron.Session | undefined;

function sessionFor(directory: string): Electron.Session {
	if (runnerSession !== undefined) return runnerSession;
	const session = electron.session.fromPartition("devhub-ui-runner");
	const base = normalize(directory);
	session.protocol.handle("devhub-app", async (request) => {
		const url = new URL(request.url);
		const path = normalize(join(base, decodeURIComponent(url.pathname)));
		const type = CONTENT_TYPES[extname(path)];
		if (
			url.host !== "ui-runner" ||
			!path.startsWith(base + sep) ||
			type === undefined
		) {
			return new Response(null, { status: 404 });
		}
		return new Response(await readFile(path), {
			headers: {
				"content-type": type,
				"content-security-policy": UI_RUNNER_CSP,
			},
		});
	});
	// The policy is the guard; this is a second one: nothing in the runner
	// reaches the network, nor any permission.
	session.webRequest.onBeforeRequest(
		{ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
		(_details, callback) => callback({ cancel: true }),
	);
	session.setPermissionRequestHandler((_contents, _permission, callback) =>
		callback(false),
	);
	session.setPermissionCheckHandler(() => false);
	runnerSession = session;
	return session;
}

/** The runner's page in Electron, from `directory` (`UI_RUNNER_DIRECTORY`). */
export function electronRunnerPage(directory: string): RunnerPage {
	const view = new electron.WebContentsView({
		webPreferences: {
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInWorker: false,
			nodeIntegrationInSubFrames: false,
			webSecurity: true,
			session: sessionFor(directory),
			preload: join(directory, "preload.js"),
			// Its timers find a hung Worker, and it is never shown: throttled
			// as a hidden page is, its 1 s watch read a Worker that answers
			// at once as hung and killed it (the pty stage's XT4, measured
			// 2026-12). So never throttled for being unseen.
			backgroundThrottling: false,
		},
	});
	const contents = view.webContents;
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.on("console-message", (event) => {
		if (event.level === "error" || event.level === "warning") {
			process.stderr.write(`[ui part runner] ${event.message}\n`);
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
	const loaded = contents.loadURL(`${RUNNER_ORIGIN}/index.html`);
	return {
		// Held while the page is: an unattached view nothing holds is
		// collected, and its page with it.
		holds: view,
		loaded,
		run: (start, port) => {
			contents.postMessage(UI_RUNNER_PART, start, [
				port as Electron.MessagePortMain,
			]);
		},
		endAll: (reason) => {
			if (!contents.isDestroyed()) contents.send(UI_RUNNER_END_ALL, reason);
		},
		onGone: (listener) => gone.push(listener),
		close: () => {
			if (!contents.isDestroyed()) contents.close();
		},
	};
}

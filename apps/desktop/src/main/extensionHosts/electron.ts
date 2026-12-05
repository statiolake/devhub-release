/**
 * The extension hosts in Electron (`hosts.ts` is the supervisor): the UI
 * host as a utility process, the mesh's ports as `MessageChannelMain`s, the
 * Editor page's ends and states sent to its web contents, the page's two
 * requests, and where the host program is on each place.
 */

import { join } from "node:path";
import { devhubProduct } from "../product.js";
import { electron } from "../electron.js";
import { APP_ROOT } from "../shell/appRoot.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { CHANNELS } from "../../ipc/contract.js";
import {
	deliverHostScript,
	readHostScript,
	type HostScript,
} from "./delivery.js";
import type {
	ExtensionHosts,
	MeshChannel,
	PageEnds,
	UiHostProcess,
} from "./hosts.js";

/** The app's build of the host program. */
export const HOST_DIRECTORY = join(APP_ROOT, "out", "extension-host");

/** A pair of ports, Electron's. */
export function electronChannel(): MeshChannel {
	return new electron.MessageChannelMain();
}

/** The UI host: the host program as a utility process, `--ui`. */
export function electronUiHost(): UiHostProcess {
	const child = electron.utilityProcess.fork(
		join(HOST_DIRECTORY, "host.js"),
		["--ui"],
		{
			serviceName: "DevHub UI Host",
			// Main's environment as it is now, after the login environment's
			// import, as the conversation engine's: what a server a `ui` part
			// declares runs in (LS14).
			env: { ...process.env },
			stdio: "pipe",
		},
	);
	// Its stdout and stderr are the host's log of last resort; kept in
	// main's, as the process host's are.
	child.stdout?.on("data", (chunk: Buffer) =>
		process.stderr.write(`[ui host] ${chunk.toString("utf8")}`),
	);
	child.stderr?.on("data", (chunk: Buffer) =>
		process.stderr.write(`[ui host] ${chunk.toString("utf8")}`),
	);
	return {
		connect: (message, port) =>
			child.postMessage(message, [port as Electron.MessagePortMain]),
		onExit: (listener) => child.once("exit", listener),
		kill: () => {
			child.kill();
		},
	};
}

/** An Editor page's ends, sent to its web contents while it lives. */
export function pageEndsOf(contents: Electron.WebContents): PageEnds {
	return {
		deliver: (end, port) => {
			if (contents.isDestroyed()) {
				port.close();
				return;
			}
			contents.postMessage(CHANNELS.extensionHostPort, end, [
				port as Electron.MessagePortMain,
			]);
		},
		state: (state) => {
			if (!contents.isDestroyed()) {
				contents.send(CHANNELS.extensionHostState, state);
			}
		},
	};
}

let appScript: Promise<HostScript> | undefined;

/** The app's host program, read once: what every host runs and is held to. */
export function appHostScript(): Promise<HostScript> {
	appScript ??= readHostScript(HOST_DIRECTORY);
	return appScript;
}

/**
 * Where the host program is on `place`: the app's own file on this Mac,
 * written by digest anywhere else (`delivery.ts`), once per place.
 */
export function hostProgramOn(
	thisMac: string,
): (place: ToolchainRuntime) => Promise<string> {
	const delivered = new Map<string, Promise<string>>();
	return (place) => {
		const script = appHostScript();
		if (place.id === thisMac) return script.then((read) => read.path);
		let path = delivered.get(place.id);
		if (path === undefined) {
			path = script.then((read) =>
				deliverHostScript(
					place,
					read,
					`${devhubProduct().serverDataFolderName}/extension-host`,
				),
			);
			// A failed delivery is asked again next time, as a tool's is.
			path.catch(() => delivered.delete(place.id));
			delivered.set(place.id, path);
		}
		return path;
	};
}

/**
 * The Editor page's two requests. `workspaceOf` names the page's
 * Workspace; a page that goes ends its hosts.
 */
export function installExtensionHostIpc(
	hosts: ExtensionHosts,
	listen: (
		channel: string,
		listener: (event: Electron.IpcMainEvent) => void,
	) => void,
	workspaceOf: (contents: Electron.WebContents) => string | undefined,
	sideOf: (contents: Electron.WebContents) => string | undefined,
): void {
	// A right area's port to the UI host, for its extension tabs (XT6).
	const sides = new Map<number, PageEnds>();
	listen(CHANNELS.startSidePages, (event) => {
		const contents = event.sender;
		const workspace = sideOf(contents);
		if (workspace === undefined) return;
		let ends = sides.get(contents.id);
		if (ends === undefined) {
			const made = pageEndsOf(contents);
			ends = made;
			sides.set(contents.id, made);
			const id = contents.id;
			contents.once("destroyed", () => {
				sides.delete(id);
				hosts.detachSide(workspace, made);
			});
		}
		hosts.attachSide(workspace, ends);
	});
	/** Each page's ends, by its web contents' id, while it lives. */
	const pages = new Map<number, PageEnds>();
	listen(CHANNELS.startExtensionHosts, (event) => {
		const contents = event.sender;
		const workspace = workspaceOf(contents);
		if (workspace === undefined) return;
		let page = pages.get(contents.id);
		if (page === undefined) {
			const ends = pageEndsOf(contents);
			page = ends;
			pages.set(contents.id, ends);
			const id = contents.id;
			contents.once("destroyed", () => {
				pages.delete(id);
				hosts.detachPage(workspace, ends);
			});
		}
		hosts.attachPage(workspace, page);
	});
	listen(CHANNELS.reconnectExtensionHosts, (event) => {
		const workspace = workspaceOf(event.sender);
		if (workspace !== undefined) hosts.reconnect(workspace);
	});
}

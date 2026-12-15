/**
 * The extension hosts in Electron (`hosts.ts` is the supervisor): the UI
 * host as a utility process, the mesh's ports as `MessageChannelMain`s, the
 * Editors' and page hosts' ends and states sent to their instances, their
 * requests, and where the host program is on each place.
 */

import { join } from "node:path";
import { devhubProduct } from "../product.js";
import { electron } from "../electron.js";
import { APP_ROOT } from "../shell/appRoot.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { CHANNELS } from "../../ipc/contract.js";
import type { RegionInstance, RegionKind } from "../shell/regionInstances.js";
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
			// declares runs in.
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

/** An Editor's (or a page host's) ends, sent to its instance while it lives. */
export function pageEndsOf(instance: RegionInstance): PageEnds {
	return {
		deliver: (end, port) => {
			if (instance.isDestroyed()) {
				port.close();
				return;
			}
			instance.postPort(end, port as Electron.MessagePortMain);
		},
		state: (state) => {
			instance.send(CHANNELS.extensionHostState, state);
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
 * The Editor's two requests, and a page host's one, each naming its
 * instance (`regionInstances.ts`); an instance that ends ends its hosts.
 */
export function installExtensionHostIpc(
	hosts: ExtensionHosts,
	listen: (
		channel: string,
		listener: (event: Electron.IpcMainEvent, instance: unknown) => void,
	) => void,
	instance: (id: unknown, kind: RegionKind) => RegionInstance,
): void {
	// A page host's port to the UI host, for its extension tabs.
	const sides = new Map<number, PageEnds>();
	listen(CHANNELS.startPageHostPages, (_event, id) => {
		const side = instance(id, "pageHost");
		let ends = sides.get(side.id);
		if (ends === undefined) {
			const made = pageEndsOf(side);
			ends = made;
			sides.set(side.id, made);
			side.once("destroyed", () => {
				sides.delete(side.id);
				hosts.detachSide(side.workspaceId, made);
			});
		}
		hosts.attachSide(side.workspaceId, ends);
	});
	/** Each Editor's ends, by its instance, while it lives. */
	const pages = new Map<number, PageEnds>();
	listen(CHANNELS.startExtensionHosts, (_event, id) => {
		const editor = instance(id, "editor");
		let page = pages.get(editor.id);
		if (page === undefined) {
			const ends = pageEndsOf(editor);
			page = ends;
			pages.set(editor.id, ends);
			editor.once("destroyed", () => {
				pages.delete(editor.id);
				hosts.detachPage(editor.workspaceId, ends);
			});
		}
		hosts.attachPage(editor.workspaceId, page);
	});
	listen(CHANNELS.reconnectExtensionHosts, (_event, id) => {
		hosts.reconnect(instance(id, "editor").workspaceId);
	});
}

/**
 * The extension hosts in Electron (`hosts.ts` is the supervisor): the UI
 * host as a utility process, the mesh's ports as `MessageChannelMain`s, the
 * Editors' and page hosts' ends and states sent to their instances, their
 * requests, and where the host program is on each place.
 */

import type { MachineId } from "../../model/machineId.js";
import type { WorkspaceId } from "../../model/ids.js";
import { HELPERS } from "../process/helpers.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
import { join } from "node:path";
import { electron } from "../electron.js";
import { builtPath } from "../shell/appRoot.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import type { Pushed, RegionKind } from "../../ipc/calls.js";
import {
	type ExtensionHostStateWire,
	roleFlag,
} from "../../ipc/extensionHost.js";
import {
	EDITOR_HOST_CALLS,
	PAGE_HOST_HOST_CALLS,
} from "../../ipc/extensionHostPages.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { STREAM_STDERR_BYTES } from "../terminal/streamRun.js";
import type { RegionInstance } from "../shell/regionInstances.js";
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
import { keptUnlessFailed } from "../../model/keptUnlessFailed.js";

/** The app's build of the host program. */
export const HOST_DIRECTORY = builtPath("extensionHost");

/** A pair of ports, Electron's. */
export function electronChannel(): MeshChannel {
	return new electron.MessageChannelMain();
}

/** The UI host: the host program as a utility process, `--ui`. */
export function electronUiHost(): UiHostProcess {
	const child = electron.utilityProcess.fork(
		join(HOST_DIRECTORY, "host.js"),
		[roleFlag("ui")],
		{
			serviceName: HELPERS.uiHost.serviceName,
			// Main's environment as it is now, after the login environment's
			// import, as the conversation engine's: what a server a `ui` part
			// declares runs in.
			env: { ...process.env },
			stdio: "pipe",
		},
	);
	// Its stdout and stderr are the host's log of last resort; kept in
	// main's, as the process host's are.
	const logged = (chunk: Buffer) =>
		process.stderr.write(`[ui host] ${chunk.toString("utf8")}`);
	child.stdout?.on("data", logged);
	let stderr = Buffer.alloc(0);
	child.stderr?.on("data", (chunk: Buffer) => {
		logged(chunk);
		stderr = Buffer.concat([stderr, chunk]).subarray(-STREAM_STDERR_BYTES);
	});
	return {
		connect: (message, port) =>
			child.postMessage(message, [port as Electron.MessagePortMain]),
		onExit: (listener) => child.once("exit", listener),
		kill: () => {
			child.kill();
		},
		lastStderr: () => stderr.toString("utf8"),
	};
}

/**
 * An Editor's (or a page host's) ends, sent to its instance while it lives,
 * and the hosts' states, on `said`, its own family's push.
 */
function endsOf(
	instance: RegionInstance,
	said: Pushed<ExtensionHostStateWire>,
): PageEnds {
	return {
		deliver: (end, port) => {
			if (instance.isDestroyed()) {
				port.close();
				return;
			}
			instance.postPort(end, port as Electron.MessagePortMain);
		},
		state: (state) => {
			instance.tell(said, state);
		},
	};
}

/** Each instance's ends, made at its first asking and let go of (`detach`) when it ends. */
function endsWhileThere(
	said: Pushed<ExtensionHostStateWire>,
	detach: (workspace: WorkspaceId, ends: PageEnds) => void,
): (instance: RegionInstance) => PageEnds {
	const held = new Map<number, PageEnds>();
	return (instance) => {
		const known = held.get(instance.id);
		if (known !== undefined) return known;
		const made = endsOf(instance, said);
		held.set(instance.id, made);
		instance.once("destroyed", () => {
			held.delete(instance.id);
			detach(instance.workspaceId, made);
		});
		return made;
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
	thisMac: MachineId,
): (place: ToolchainRuntime) => Promise<string> {
	const delivered = new Map<string, Promise<string>>();
	return (place) => {
		const script = appHostScript();
		if (place.id === thisMac) return script.then((read) => read.path);
		return keptUnlessFailed(delivered, place.id, async () =>
			deliverHostScript(
				place,
				await script,
				deliveredDirectory("extension-host"),
			),
		);
	};
}

/**
 * Answer the Editors and the page hosts about their extension hosts, each
 * by its instance (`regionInstances.ts`); an instance that ends ends its
 * hosts.
 */
export function installExtensionHostIpc(
	hosts: ExtensionHosts,
	ipc: PageAnswers,
	instance: (id: unknown, kind: RegionKind) => RegionInstance,
): void {
	// A page host's port to the UI host, for its extension tabs.
	const side = endsWhileThere(
		PAGE_HOST_HOST_CALLS.onExtensionHostState,
		(workspace, ends) => {
			hosts.detachSide(workspace, ends);
		},
	);
	answerCalls(
		ipc,
		PAGE_HOST_HOST_CALLS,
		{
			startPageHostPages: (region) => {
				hosts.attachSide(region.workspaceId, side(region));
			},
		},
		instance,
	);
	const page = endsWhileThere(
		EDITOR_HOST_CALLS.onExtensionHostState,
		(workspace, ends) => {
			hosts.detachPage(workspace, ends);
		},
	);
	answerCalls(
		ipc,
		EDITOR_HOST_CALLS,
		{
			startExtensionHosts: (editor) => {
				hosts.attachPage(editor.workspaceId, page(editor));
			},
			reconnectExtensionHosts: (editor) => {
				hosts.reconnect(editor.workspaceId);
			},
		},
		instance,
	);
}

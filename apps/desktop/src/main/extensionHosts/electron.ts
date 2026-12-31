/**
 * The extension hosts in Electron (`hosts.ts` is the supervisor).
 */

import type { PortPair } from "../../ipc/eventPort.js";
import type { MachineId } from "../../model/machineId.js";
import type { WorkspaceId } from "../../model/ids.js";
import { HELPERS } from "../process/helpers.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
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
import { stderrEnd } from "../../model/programSaid.js";
import type { RegionInstance } from "../shell/regionInstances.js";
import {
	deliverHostScript,
	hostProgram,
	readHostScript,
	type HostScript,
} from "./delivery.js";
import type { ExtensionHosts, PageEnds, UiHostProcess } from "./hosts.js";
import { keptUnlessFailed } from "../../model/keptUnlessFailed.js";

export const HOST_DIRECTORY = builtPath("extensionHost");

export function electronChannel(): PortPair {
	return new electron.MessageChannelMain();
}

export function electronUiHost(): UiHostProcess {
	const child = electron.utilityProcess.fork(
		hostProgram(HOST_DIRECTORY),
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
	const logged = (chunk: string) => process.stderr.write(`[ui host] ${chunk}`);
	for (const stream of [child.stdout, child.stderr])
		stream?.setEncoding("utf8").on("data", logged);
	let stderr = "";
	child.stderr?.on("data", (chunk: string) => {
		stderr = stderrEnd(stderr, chunk);
	});
	return {
		connect: (message, port) =>
			child.postMessage(message, [port as Electron.MessagePortMain]),
		onExit: (listener) => child.once("exit", listener),
		kill: () => {
			child.kill();
		},
		lastStderr: () => stderr,
	};
}

/**
 * An Editor's (or a page host's) ends, sent to its instance while it lives, and
 * the hosts' states, on `said`.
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

function endsWhileThere(
	said: Pushed<ExtensionHostStateWire>,
	detach: (workspaceId: WorkspaceId, ends: PageEnds) => void,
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

export function installExtensionHostIpc(
	hosts: ExtensionHosts,
	ipc: PageAnswers,
	instance: (id: unknown, kind: RegionKind) => RegionInstance,
): void {
	const pageHost = endsWhileThere(
		PAGE_HOST_HOST_CALLS.onExtensionHostState,
		(workspaceId, ends) => {
			hosts.detachPageHost(workspaceId, ends);
		},
	);
	answerCalls(
		ipc,
		PAGE_HOST_HOST_CALLS,
		{
			startPageHostPages: (region) => {
				hosts.attachPageHost(region.workspaceId, pageHost(region));
			},
		},
		instance,
	);
	const page = endsWhileThere(
		EDITOR_HOST_CALLS.onExtensionHostState,
		(workspaceId, ends) => {
			hosts.detachPage(workspaceId, ends);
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

/*
 * An Editor's or a page host's end of the extension hosts' mesh, as main
 * posts it (`RegionInstance.postPort`: the instance and the end as one
 * message, the port transferred with it), reaches the document's own world
 * marked with that instance — which is how each region takes its own port
 * and leaves every other region's (`PageHostPages.tsx`, `editor/page/hosts.ts`).
 */

import { aWorkspaceId } from "../model/ids.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_HOST_PORT_MESSAGE } from "../ipc/extensionHost.js";
import { EXTENSION_HOST_PORT_CHANNEL } from "../ipc/extensionHostPages.js";
import { RegionInstance } from "../main/shell/regionInstances.js";
import { fakeOf } from "../model/fake.testKit.js";
import type { RegionDocument } from "../main/shell/regionInstances.js";

const listeners = vi.hoisted(
	() => new Map<string, (event: unknown, ...args: unknown[]) => void>(),
);

vi.mock("electron", () => ({
	contextBridge: { exposeInMainWorld: () => undefined },
	ipcRenderer: {
		on: (
			channel: string,
			listener: (event: unknown, ...args: unknown[]) => void,
		) => {
			listeners.set(channel, listener);
		},
		removeListener: () => undefined,
		send: () => undefined,
		invoke: () => new Promise(() => undefined),
		sendSync: () => undefined,
	},
	webFrame: { getZoomFactor: () => 1, setZoomFactor: () => undefined },
	webUtils: { getPathForFile: () => "" },
}));

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("an instance's port to the extension hosts", () => {
	it("reaches the document marked with the instance main posted it for", async () => {
		const posted: unknown[][] = [];
		vi.stubGlobal("window", {
			postMessage: (...args: unknown[]) => posted.push(args),
		});
		await import("./shell.js");
		// What main posts, exactly as `RegionInstance.postPort` posts it.
		const sent: { channel: string; message: unknown; ports: unknown[] }[] = [];
		const contents = fakeOf<RegionDocument>("RegionDocument", {
			isDestroyed: () => false,
			postMessage: (channel: string, message: unknown, ports: unknown[]) =>
				sent.push({ channel, message, ports }),
		});
		const end = { generation: 2, peer: { kind: "ui" } };
		const port = fakeOf<Electron.MessagePortMain>("MessagePortMain", {});
		new RegionInstance(
			7,
			"pageHost",
			aWorkspaceId("w1"),
			() => contents,
		).postPort(end, port);
		expect(sent).toHaveLength(1);
		const listener = listeners.get(EXTENSION_HOST_PORT_CHANNEL);
		if (listener === undefined) throw new Error("the preload never listened");
		listener({ ports: sent[0]!.ports }, sent[0]!.message);
		expect(posted).toEqual([
			[{ type: EXTENSION_HOST_PORT_MESSAGE, instance: 7, end }, "*", [port]],
		]);
	});
});

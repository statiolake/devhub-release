/*
 * Marked with its instance, an end of the mesh is taken by its own region and
 * left by every other (`PageHostPages.tsx`, `editor/page/hosts.ts`).
 */

import { aWorkspaceId } from "../model/ids.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_HOST_PORT_MESSAGE } from "../ipc/extensionHost.js";
import { EXTENSION_HOST_PORT_CHANNEL } from "../ipc/extensionHostPages.js";
import { RegionInstance } from "../main/shell/regionInstances.js";
import { fakeOf } from "../model/fake.testKit.js";
import { fakeElectron } from "./exposed.testKit.js";
import type { RegionDocument } from "../main/shell/regionInstances.js";

type Listener = (event: unknown, ...args: unknown[]) => void;
const listeners = vi.hoisted(() => new Map<string, Listener>());

vi.mock("electron", () => {
	const electron = fakeElectron();
	return {
		...electron,
		ipcRenderer: {
			...electron.ipcRenderer,
			on: (channel: string, listener: Listener) => {
				listeners.set(channel, listener);
			},
		},
	};
});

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

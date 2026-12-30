/** What the supervisor (`hosts.ts`) is given, for the tests that make one. */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { bothRead } from "../../model/refusal.js";
import type {
	ExtensionHostsPorts,
	HostsExtensions,
	WorkspacePlaces,
} from "./hosts.js";

export const NO_EXTENSIONS: HostsExtensions = {
	config: () => ({ extensions: [] }),
	deliver: () => Promise.reject(new Error("no extension here")),
	runUi: () => Promise.reject(new Error("no extension here")),
	service: () => Promise.resolve(null),
	files: () => Promise.resolve([]),
	uiHostGone: () => undefined,
};

export const aWorkspaceInfo = (
	over: Partial<WorkspacePlaces["info"]> = {},
): WorkspacePlaces["info"] => ({
	id: aWorkspaceId("w1"),
	label: "w1",
	folder: "/work",
	machine: { kind: "local" },
	...over,
});

/** No extension, no server, every program allowed, and nothing said to anyone: a test names what its case is about. */
export const QUIET_PORTS: Omit<
	ExtensionHostsPorts,
	"channel" | "launchUiHost" | "places" | "hostProgram" | "hostDigest"
> = {
	extensions: NO_EXTENSIONS,
	agents: () => "",
	uiNode: () =>
		Promise.resolve({
			kind: "unavailable",
			reason: bothRead("not in this test"),
		}),
	devhubVersion: "1.0.0",
	languageServers: () => Promise.resolve([]),
	programsCovered: (_workspace, targets) =>
		Promise.resolve(targets.map(() => undefined)),
	whyUntrusted: () => Promise.resolve(undefined),
	waitsForTrust: () => undefined,
	serverProblems: () => undefined,
	settingsUnread: () => undefined,
	failed: () => undefined,
	log: () => undefined,
	now: () => Date.now(),
};

/** A whole one of what `ipc/extensionBroker.ts` declares, for the tests that make them. */

import { fakeOf } from "../model/fake.testKit.js";
import type { ExtensionManifest } from "../model/extensions/manifest.js";
import type { WorkspaceId } from "../model/ids.js";
import type { Caller } from "./extensionAccess.js";
import type { ActiveEditorWire, BrokerExtension } from "./extensionBroker.js";

/** A whole `BrokerExtension`: a test names what its case is about. */
export const aBrokerExtension = (
	over: Pick<BrokerExtension, "manifest" | "approved"> &
		Partial<BrokerExtension>,
): BrokerExtension => ({
	repository: "o/ghost",
	tag: "v1",
	grants: [],
	directory: "/ext",
	secrets: {},
	...over,
});

/** The part of `me/<name>` that runs as `role` on this machine, asking the broker something. */
export const aCaller = (
	role: Caller["role"],
	workspace: WorkspaceId | null,
	name = "sample",
): Caller => ({
	extension: aBrokerExtension({
		repository: `me/${name}`,
		manifest: fakeOf<ExtensionManifest>("ExtensionManifest", { name }),
		approved: {},
	}),
	role,
	workspace,
	place: { kind: "local" },
	label: `${role}@local`,
});

/** What an Editor page says of `file` as it becomes the active one. */
export const anActiveEditor = (
	file: string,
	over: Partial<ActiveEditorWire> = {},
): ActiveEditorWire => ({
	file,
	languageId: "rust",
	version: 1,
	selections: [],
	mode: "normal",
	settings: {},
	...over,
});

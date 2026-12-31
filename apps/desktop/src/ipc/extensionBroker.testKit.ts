import { anExtension } from "../model/ids.testKit.js";
import { fakeOf } from "../model/fake.testKit.js";
import type { ExtensionManifest } from "../model/extensions/manifest.js";
import type { WorkspaceId } from "../model/ids.js";
import type { Caller } from "./extensionAccess.js";
import type { ActiveEditorWire, BrokerExtension } from "./extensionBroker.js";

export const aBrokerExtension = (
	over: Pick<BrokerExtension, "manifest" | "approved"> &
		Partial<BrokerExtension>,
): BrokerExtension => ({
	repository: anExtension("o/ghost"),
	tag: "v1",
	grants: [],
	directory: "/ext",
	secrets: {},
	...over,
});

export const aCaller = (
	role: Caller["role"],
	workspaceId: WorkspaceId | null,
	name = "sample",
): Caller => ({
	extension: aBrokerExtension({
		repository: anExtension(`me/${name}`),
		manifest: fakeOf<ExtensionManifest>("ExtensionManifest", { name }),
		approved: {},
	}),
	role,
	workspaceId,
	place: { kind: "local" },
	label: `${role}@local`,
});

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

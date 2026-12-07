/**
 * The approval (`docs/editor-extensions.md`, "Capabilities"): what a
 * version asks for is shown in Settings ▸ Extensions, and its Allow writes
 * it to the lock (`recordApproval`); a version that asks for more than was
 * approved does not run until allowed again. Nothing asks at launch or at
 * activation.
 *
 * What is approved is each part's `effectiveCapabilities` (a `ui` part's
 * server counts as `host.exec`), the set the broker checks.
 */

import type { ExtensionAskWire } from "../../ipc/extensions.js";
import {
	effectiveCapabilities,
	HOST_SENSITIVE,
	PART_ROLES,
	type Capability,
	type ExtensionManifest,
	type PartRole,
} from "../../ipc/extensionManifest.js";
import type { LockEntry } from "./lock.js";

export type Approved = Readonly<
	Partial<Record<PartRole, readonly Capability[]>>
>;

/** Each part's effective capabilities: what Allow approves. */
export function asked(manifest: ExtensionManifest): Approved {
	const out: Partial<Record<PartRole, readonly Capability[]>> = {};
	for (const role of PART_ROLES) {
		const part = manifest.parts[role];
		if (part !== undefined) out[role] = effectiveCapabilities(role, part);
	}
	return out;
}

/**
 * What the lock approved for this version, when it covers every part's
 * capabilities; `null` when it has not been allowed (never, or the version
 * asks for more).
 */
export function approvedFor(
	entry: LockEntry | undefined,
	manifest: ExtensionManifest,
): Approved | null {
	const approved = entry?.approved;
	if (approved === undefined) return null;
	for (const [role, capabilities] of Object.entries(asked(manifest))) {
		const given = approved[role] ?? [];
		if (!capabilities.every((capability) => given.includes(capability))) {
			return null;
		}
	}
	return approved as Approved;
}

/**
 * What a version asks for, part by part, as the settings window shows it
 * before Allow: each part's effective capabilities (the host-sensitive ones
 * of parts that may run remotely marked "not on remote hosts unless
 * granted"), its `node` flags and the servers it starts.
 */
export function asks(manifest: ExtensionManifest): ExtensionAskWire[] {
	return PART_ROLES.flatMap((role) => {
		const part = manifest.parts[role];
		if (part === undefined) return [];
		const capabilities = effectiveCapabilities(role, part).map((capability) =>
			role !== "ui" && HOST_SENSITIVE.has(capability)
				? `${capability} (not on remote hosts unless granted)`
				: capability,
		);
		const node = part.node;
		const flags =
			node === undefined
				? []
				: [
						...node.fs.read.map((path) => `reads ${path}`),
						...node.fs.write.map((path) => `writes ${path}`),
						...(node.exec.length > 0 ? [`runs ${node.exec.join(", ")}`] : []),
						...(node.worker ? ["starts Workers"] : []),
						...(node.net ? ["uses the network (not enforced)"] : []),
					];
		const servers = part.servers.map(
			(server) => `starts the server ${server.command.join(" ")}`,
		);
		const items = [...capabilities, ...flags, ...servers];
		return [
			{
				role,
				items:
					items.length === 0 ? ["nothing beyond its own extension"] : items,
			},
		];
	});
}

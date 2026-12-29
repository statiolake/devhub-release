/**
 * What a part may do (`docs/extensions.md`, "The broker"), asked by whichever
 * process answers it: a member's capability (`API_MEMBERS`) by the access rule
 * (`accessOf`), which Workspace it may name, and the words of a refusal. The
 * broker asks it of every call (`memberRefusal`), and of the Workspace where
 * it answers the member itself; main asks it of the Workspace of every member
 * it answers (`main/extensions/services.ts`).
 */

import { SETTINGS_FILE_NAME } from "../model/workspaceSettings.js";
import type { WorkspaceId } from "../model/ids.js";
import type {
	Capability,
	PartRole,
} from "../../../../packages/extension-api/devhub.js";
import { memberNamed } from "../model/extensions/apiMembers.js";
import { accessOf, type PartPlace } from "../model/extensions/capabilities.js";
import type { BrokerExtension, PlacedPart } from "./extensionBroker.js";
import {
	type PermissionRefusal,
	refused,
	RPC_ERRORS,
	RpcError,
	partOf,
} from "./extensionHost.js";

/** Who called, as DevHub knows it from the port: the part and its Workspace (`homeOf`), and its extension whole. */
export interface Caller extends Pick<PlacedPart, "role" | "workspace"> {
	readonly extension: BrokerExtension;
	readonly place: PartPlace;
	/** `machine@build-box`, for the log. */
	readonly label: string;
}

export function partPlaceLabel(place: PartPlace): string {
	return place.kind === "local" ? "local" : place.hostKey;
}

/** Whether `caller` may use `member`: the reason it may not, or none. */
export function memberRefusal(
	caller: Caller,
	member: string,
): RpcError | undefined {
	const known = memberNamed(member);
	if (known === undefined)
		return refused(`${member} is not a member of @devhub/api`);
	const { capability } = known;
	if (capability === null) return undefined;
	return capabilityRefusal(caller, member, capability);
}

/** Whether `caller` has `capability` where it runs, for `what`: the reason it has not, or none. */
export function capabilityRefusal(
	caller: Caller,
	what: string,
	capability: Capability,
): RpcError | undefined {
	const { manifest } = caller.extension;
	const who = partOf(caller.role, manifest.name);
	const denied = (message: string, hostsLine?: string): RpcError =>
		new RpcError({
			code: RPC_ERRORS.permission,
			message,
			data: {
				capability,
				...(hostsLine === undefined ? {} : { hostsLine }),
			} satisfies PermissionRefusal,
		});
	const access = accessOf(
		caller.role,
		manifest.parts[caller.role],
		caller.extension.approved[caller.role] ?? [],
		capability,
		caller.place,
		new Map(caller.extension.grants),
	);
	switch (access) {
		case "granted":
			return undefined;
		case "undeclared":
			return denied(
				`${what} needs "${capability}", which ${who} does not declare`,
			);
		case "unapproved":
			return denied(
				`${what} needs "${capability}", which was not approved for ${who} ${manifest.version}`,
			);
		case "notThere":
			return denied(
				`${what} needs "${capability}", which ${who} cannot have on ${partPlaceLabel(caller.place)}`,
			);
		default:
			return denied(
				`${what} needs "${capability}", which ${who} on ${partPlaceLabel(caller.place)} has only by a grant: add ${access.hostsLine} under [extensions."${caller.extension.repository}".hosts] in ${SETTINGS_FILE_NAME}`,
				access.hostsLine,
			);
	}
}

/**
 * The Workspace a part runs for, once `workspace` wants it: a machine or
 * toolchain part is one for each, a `ui` part one for them all, so no
 * Workspace is its own (`null`).
 */
export function homeOf<Named extends string>(
	role: PartRole,
	workspace: Named,
): Named | null {
	return role === "ui" ? null : workspace;
}

/**
 * Whether `workspace` is the part's own (`homeOf`). The role is asked too, not
 * only what the caller says it serves: a `ui` part has none, whatever it says.
 */
export function isOwnWorkspace(
	part: Pick<PlacedPart, "role" | "workspace">,
	workspace: string,
): boolean {
	return (
		part.workspace === workspace && homeOf(part.role, workspace) === workspace
	);
}

/** Whether what happens in `workspace` is the part's to hear: in its own, or in any for one that has none. */
export function hears(
	part: Pick<PlacedPart, "role" | "workspace">,
	workspace: WorkspaceId,
): boolean {
	return part.workspace === null || isOwnWorkspace(part, workspace);
}

/**
 * Whether `caller` may have `member` done in `workspace`: in its own always,
 * in any other with `workspaces`. The reason it may not, or none. `workspace`
 * is as the caller named it: a name that is no id is no Workspace of its own.
 */
export function workspaceRefusal(
	caller: Caller,
	member: string,
	workspace: string,
): RpcError | undefined {
	return isOwnWorkspace(caller, workspace)
		? undefined
		: capabilityRefusal(caller, `${member} in ${workspace}`, "workspaces");
}

/**
 * What a part may do (`docs/extensions.md`, "The broker"), asked by whichever
 * process answers it: the broker asks it of every call, and of the Workspace
 * where it answers the member itself; main of the Workspace of every member it
 * answers (`main/extensions/services.ts`).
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

/** Who called, as DevHub knows it from the port its call came in on. */
export interface Caller extends Pick<PlacedPart, "role" | "workspaceId"> {
	readonly extension: BrokerExtension;
	readonly place: PartPlace;
	readonly label: string;
}

export function partPlaceLabel(place: PartPlace): string {
	return place.kind === "local" ? "local" : place.hostKey;
}

/** A part in its place (`partPlaceLabel`), as the log names it: `machine@build-box`. */
export function partCalled(role: PartRole, placeLabel: string): string {
	return `${role}@${placeLabel}`;
}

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
	switch (access.kind) {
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
		case "byHostsLine":
			return denied(
				`${what} needs "${capability}", which ${who} on ${partPlaceLabel(caller.place)} has only by a grant: add ${access.line} under [extensions."${caller.extension.repository}".hosts] in ${SETTINGS_FILE_NAME}`,
				access.line,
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
 * The role is asked too, not only what the caller says it serves: a `ui` part
 * has none, whatever it says.
 */
export function isOwnWorkspace(
	part: Pick<PlacedPart, "role" | "workspaceId">,
	workspace: string,
): boolean {
	return (
		part.workspaceId === workspace && homeOf(part.role, workspace) === workspace
	);
}

export function hears(
	part: Pick<PlacedPart, "role" | "workspaceId">,
	workspaceId: WorkspaceId,
): boolean {
	return part.workspaceId === null || isOwnWorkspace(part, workspaceId);
}

/**
 * `workspace` is as the caller named it: a name that is no id is no Workspace
 * of its own.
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

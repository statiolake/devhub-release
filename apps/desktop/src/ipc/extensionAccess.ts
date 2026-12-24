/**
 * What a part may do (`docs/extensions.md`, "The broker"), asked by whichever
 * process answers it: a member's capability (`API_MEMBERS`) by the access rule
 * (`accessOf`), which Workspace it may name, and the words of a refusal. The
 * broker asks it of every call (`memberRefusal`), and of the Workspace where
 * it answers the member itself; main asks it of the Workspace of every member
 * it answers (`main/extensions/services.ts`).
 */

import type {
	Capability,
	PartRole,
} from "../../../../packages/extension-api/devhub.js";
import { memberNamed } from "../model/extensions/apiMembers.js";
import { accessOf, type PartPlace } from "../model/extensions/capabilities.js";
import type { BrokerExtension } from "./extensionBroker.js";
import { RPC_ERRORS, RpcError } from "./extensionHost.js";

/** Who called, as DevHub knows it from the port. */
export interface Caller {
	readonly extension: BrokerExtension;
	readonly role: PartRole;
	/** The Workspace a machine or toolchain part serves; `null` for `ui`. */
	readonly workspace: string | null;
	readonly place: PartPlace;
	/** `machine@build-box`, for the log. */
	readonly label: string;
}

/** A refusal that is not a capability's: the message says why. */
export function refused(message: string): RpcError {
	return new RpcError({ code: RPC_ERRORS.refused, message });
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
	const who = `the ${caller.role} part of ${manifest.name}`;
	const denied = (message: string, hostsLine?: string): RpcError =>
		new RpcError({
			code: RPC_ERRORS.permission,
			message,
			data: {
				capability,
				...(hostsLine === undefined ? {} : { hostsLine }),
			},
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
				`${what} needs "${capability}", which ${who} on ${partPlaceLabel(caller.place)} has only by a grant: add ${access.hostsLine} under [extensions."${caller.extension.repository}".hosts] in settings.toml`,
				access.hostsLine,
			);
	}
}

/**
 * Whether `workspace` is the part's own: the one its host was started for. A
 * `ui` part is no Workspace's, so none is its own.
 */
export function isOwnWorkspace(
	part: { readonly role: PartRole; readonly workspace: string | null },
	workspace: string,
): boolean {
	return part.role !== "ui" && workspace === part.workspace;
}

/**
 * Whether `caller` may have `member` done in `workspace`: in its own always,
 * in any other with `workspaces`. The reason it may not, or none.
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

/**
 * What a caller may do (`docs/extensions.md`, "The broker"): a member's
 * capability (`API_MEMBERS`) by the access rule (`accessOf`), and the words
 * of a refusal. The one check there is: every call of a part goes through
 * `memberRefusal`.
 */

import type {
  Capability,
  PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import { RPC_ERRORS, RpcError } from "../../ipc/extensionHost.js";
import { memberNamed } from "../../model/extensions/apiMembers.js";
import { argumentReaders } from "../../model/extensions/arguments.js";
import {
  accessOf,
  type PartPlace,
} from "../../model/extensions/capabilities.js";

/** Who called, as the broker knows it from the port. */
export interface Caller {
  readonly extension: BrokerExtension;
  readonly role: PartRole;
  /** The Workspace a machine or toolchain part serves; `null` for `ui`. */
  readonly workspace: string | null;
  readonly place: PartPlace;
  /** `machine@build-box`, for the log. */
  readonly label: string;
}

/** What answers a member. */
export type Service = (
  caller: Caller,
  args: readonly JsonValue[],
  subscription: string | undefined,
) => JsonValue | Promise<JsonValue>;

/** A refusal that is not a capability's: the message says why. */
export function refused(message: string): RpcError {
  return new RpcError({ code: RPC_ERRORS.refused, message });
}

/** A part's arguments, read and refused in words. */
export const read = argumentReaders(refused);

/** A part that can run the folder's code, in a folder that is not trusted: not started until it is, and no failure. */
export class WaitsForTrust extends RpcError {
  constructor(message: string) {
    super({ code: RPC_ERRORS.refused, message });
  }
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

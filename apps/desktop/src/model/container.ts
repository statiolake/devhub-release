import type { ContainerRef } from "../../../../packages/extension-api/devhub.js";
import { hasControlCharacter } from "./controlCharacters.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import { isAbsolutePath } from "./pathNames.js";

/**
 * A container attached to a Workspace as its toolchain
 * (`docs/container-workspaces.md`). The Workspace stays its folder on its
 * machine (`location`, `locationKey` unchanged); this says where its
 * language servers, `:!` and builds run.
 */
export interface ContainerAttachment {
  readonly ref: ContainerRef;
  /** Else the definition's `remoteUser`/`containerUser`, else the image's `User`. */
  readonly user?: string;
  /** The Docker id DevHub started, for `shutdownAction`: only that one is stopped. */
  readonly startedId?: string;
}

/** What a caller says about an attachment, before any of it is checked. */
export type RequestedContainerAttachment = Pick<ContainerAttachment, "ref"> & {
  readonly [K in "user" | "startedId"]?: ContainerAttachment[K] | undefined;
};

/** Docker's own rule for a container name. */
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

/** A label value DevHub filters `docker ps` by: one line, nothing invisible. */
function isLabelValue(value: string): boolean {
  return value !== "" && !hasControlCharacter(value);
}

/** A user as `docker exec -u` takes one: a name or uid, `:group` or `:gid` optional. */
const CONTAINER_USER =
  /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_][a-zA-Z0-9_.-]*)?$/;

/** A Docker id, short or full. */
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;

/**
 * The one way a `ContainerAttachment` is made, checked: a name Docker would
 * take, label values on one line, an absolute `devcontainer.json`, a user
 * `docker exec -u` takes and a Docker id. Anything else is
 * `INVALID_CONTAINER`.
 */
export function containerAttachment(
  requested: RequestedContainerAttachment,
): ContainerAttachment {
  const check = (ok: boolean): void => {
    if (!ok) throw invalid(DomainErrorCode.InvalidContainer);
  };
  let ref: ContainerRef;
  const raw = requested.ref;
  switch (raw.by) {
    case "name":
      check(CONTAINER_NAME.test(raw.name));
      ref = { by: "name", name: raw.name };
      break;
    case "compose":
      check(isLabelValue(raw.project) && isLabelValue(raw.service));
      ref = { by: "compose", project: raw.project, service: raw.service };
      break;
    case "devcontainer":
      check(isAbsolutePath(raw.configFile) && isLabelValue(raw.configFile));
      ref = { by: "devcontainer", configFile: raw.configFile };
      break;
    default:
      throw invalid(DomainErrorCode.InvalidContainer);
  }
  if (requested.user !== undefined) check(CONTAINER_USER.test(requested.user));
  if (requested.startedId !== undefined) {
    check(CONTAINER_ID.test(requested.startedId));
  }
  return {
    ref,
    ...(requested.user === undefined ? {} : { user: requested.user }),
    ...(requested.startedId === undefined
      ? {}
      : { startedId: requested.startedId }),
  };
}

export function sameContainerRef(
  left: ContainerRef,
  right: ContainerRef,
): boolean {
  switch (left.by) {
    case "name":
      return right.by === "name" && left.name === right.name;
    case "compose":
      return (
        right.by === "compose" &&
        left.project === right.project &&
        left.service === right.service
      );
    case "devcontainer":
      return (
        right.by === "devcontainer" && left.configFile === right.configFile
      );
  }
}

/** Whether two attachments (or their absence) say the same. */
export function sameContainerAttachment(
  left: ContainerAttachment | undefined,
  right: ContainerAttachment | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    sameContainerRef(left.ref, right.ref) &&
    left.user === right.user &&
    left.startedId === right.startedId
  );
}

/** A container's id as Docker's own lists show it: Docker's length, not `shortId`'s, which is DevHub's own. */
export const shortContainerId = (id: string): string => id.slice(0, 12);

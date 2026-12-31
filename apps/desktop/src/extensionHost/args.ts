import { type WorkspaceId, readId } from "../model/ids.js";
import type { PartRole } from "../../../../packages/extension-api/devhub.js";
import { roleFlag, type HostPeer } from "../ipc/extensionHost.js";
import { WORKSPACE_SIDES } from "../model/workspaceFile.js";
import { PART_ROLES } from "../model/extensions/manifest.js";

export type HostArguments =
  | {
      readonly kind: "ui";
    }
  | ({ readonly kind: "link" } & Omit<
      Extract<HostPeer, { readonly kind: "host" }>,
      "kind"
    >)
  | { readonly kind: "part" }
  | { readonly kind: "refused"; readonly reason: string };

export function parseHostArguments(argv: readonly string[]): HostArguments {
  if (argv.length === 1 && argv[0] === "--part") return { kind: "part" };
  const roles = new Set<PartRole>();
  let workspaceId: WorkspaceId | undefined;
  for (const word of argv) {
    const role = PART_ROLES.find((one) => roleFlag(one) === word);
    if (role !== undefined) roles.add(role);
    else if (word.startsWith("--workspace=")) {
      workspaceId = readId<WorkspaceId>(word.slice("--workspace=".length));
    } else {
      return { kind: "refused", reason: `unknown argument ${word}` };
    }
  }
  if (roles.has("ui")) {
    return roles.size === 1 && workspaceId === undefined
      ? { kind: "ui" }
      : {
          kind: "refused",
          reason: "--ui is a role of its own, with no Workspace",
        };
  }
  if (roles.size === 0) {
    return {
      kind: "refused",
      reason: "no role: --ui, --machine or --toolchain",
    };
  }
  if (workspaceId === undefined || workspaceId.length === 0) {
    return {
      kind: "refused",
      reason: "a machine or toolchain host needs --workspace=<id>",
    };
  }
  return {
    kind: "link",
    roles: WORKSPACE_SIDES.filter((role) => roles.has(role)),
    workspaceId,
  };
}

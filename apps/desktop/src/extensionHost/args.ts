/** The extension host's arguments (`entry.ts`). */

import { workspaceIdWritten, type WorkspaceId } from "../model/ids.js";
import type { PartRole } from "../../../../packages/extension-api/devhub.js";
import { roleFlag, type HostPeer } from "../ipc/extensionHost.js";
import { WORKSPACE_SIDES } from "../model/workspaceFile.js";
import { PART_ROLES } from "../model/extensions/manifest.js";

/** What the arguments say, or why they say nothing. */
export type HostArguments =
  | {
      readonly kind: "ui";
    }
  /** A Workspace's host on its machine: who it is at its link (`HostPeer`). */
  | ({ readonly kind: "link" } & Omit<
      Extract<HostPeer, { readonly kind: "host" }>,
      "kind"
    >)
  /** A part's own process (`parts/runner.ts`), forked by its host. */
  | { readonly kind: "part" }
  | { readonly kind: "refused"; readonly reason: string };

export function parseHostArguments(argv: readonly string[]): HostArguments {
  if (argv.length === 1 && argv[0] === "--part") return { kind: "part" };
  const roles = new Set<PartRole>();
  let workspace: WorkspaceId | undefined;
  for (const word of argv) {
    const role = PART_ROLES.find((one) => roleFlag(one) === word);
    if (role !== undefined) roles.add(role);
    else if (word.startsWith("--workspace=")) {
      workspace = workspaceIdWritten(word.slice("--workspace=".length));
    } else {
      return { kind: "refused", reason: `unknown argument ${word}` };
    }
  }
  if (roles.has("ui")) {
    return roles.size === 1 && workspace === undefined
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
  if (workspace === undefined || workspace.length === 0) {
    return {
      kind: "refused",
      reason: "a machine or toolchain host needs --workspace=<id>",
    };
  }
  return {
    kind: "link",
    roles: WORKSPACE_SIDES.filter((role) => roles.has(role)),
    workspace,
  };
}

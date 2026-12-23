/** The extension host's arguments (`entry.ts`). */

import type { PartRole } from "../../../../packages/extension-api/devhub.js";
import { WORKSPACE_SIDES } from "../model/workspaceFile.js";

/** What the arguments say, or why they say nothing. */
export type HostArguments =
  | {
      readonly kind: "ui";
    }
  | {
      readonly kind: "link";
      readonly roles: readonly PartRole[];
      readonly workspace: string;
    }
  /** A part's own process (`parts/runner.ts`), forked by its host. */
  | { readonly kind: "part" }
  | { readonly kind: "refused"; readonly reason: string };

export function parseHostArguments(argv: readonly string[]): HostArguments {
  if (argv.length === 1 && argv[0] === "--part") return { kind: "part" };
  const roles = new Set<PartRole>();
  let workspace: string | undefined;
  for (const word of argv) {
    if (word === "--ui") roles.add("ui");
    else if (word === "--machine") roles.add("machine");
    else if (word === "--toolchain") roles.add("toolchain");
    else if (word.startsWith("--workspace=")) {
      workspace = word.slice("--workspace=".length);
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

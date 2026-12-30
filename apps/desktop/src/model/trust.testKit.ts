import { refused } from "./result.js";
import { THIS_MACHINE, type MachineId } from "./machineId.js";
import type { TrustUnit, UntrustedFolder } from "./trust.js";
import { aWorkspaceId } from "./ids.testKit.js";

export const anUntrustedFolder = (
  over: Partial<UntrustedFolder> = {},
): UntrustedFolder => ({
  workspace: aWorkspaceId("w1"),
  folder: "/home/user/new",
  own: true,
  files: [".vscode/settings.json"],
  servers: [],
  extensions: [],
  trust: refused("git が見つかりません"),
  ...over,
});

/** The folder `path` trusted by itself, in no Git repository. */
export const loneFolder = (path: string, machine: MachineId = THIS_MACHINE) =>
  ({
    kind: "folder",
    machine,
    path,
    reason: "not-a-repository",
  }) as const satisfies TrustUnit;

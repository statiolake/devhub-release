/**
 * The words trust is shown in, the same on the trust question
 * (`TrustReviewSheet`) and in Settings ▸ Trust.
 */

import { localMachineLabel } from "../../ipc/trust";
import type {
  HiddenValueWire,
  McpFileWire,
  McpIdentityWire,
  TrustFolderReason,
  TrustUnitWire,
} from "../../ipc/trust";

/** The machine, as a person reads it. */
export function machineLabel(machine: string, hostname?: string): string {
  return machine === "local"
    ? localMachineLabel(hostname)
    : `${machine.slice("ssh:".length)} (SSH)`;
}

/** Why a folder is asked about on its own, in a sentence. */
export const FOLDER_REASON: Readonly<Record<TrustFolderReason, string>> = {
  "not-a-repository": "Not in a git repository, so only this folder.",
  untracked:
    "Inside a repository whose commits do not have it, so only this folder, not the repository.",
  "git-unavailable":
    "DevHub cannot run git on this machine to tell its repository, so only this folder.",
  "granted-before": "Trusted before trust covered whole repositories.",
};

export function unitPath(unit: TrustUnitWire): string {
  return unit.kind === "repository" ? unit.worktree : unit.path;
}

/** What a unit is, in one or two words. */
export function unitKind(unit: TrustUnitWire): string {
  switch (unit.kind) {
    case "repository":
      return "Repository";
    case "folder":
      return "Folder";
    case "parent":
      return "Everything under";
  }
}

/** A hash, short enough to read and long enough to compare. */
export function shortHash(hash: string): string {
  const [algorithm, value] = hash.includes(":")
    ? (hash.split(/:(.*)/su) as [string, string])
    : hash.includes("-") && /^sha\d+-/u.test(hash)
      ? (hash.split(/-(.*)/su) as [string, string])
      : ["sha256", hash];
  return `${algorithm}:${value.slice(0, 12)}…`;
}

function word(value: string | HiddenValueWire): string {
  return typeof value === "string" ? value : "‹hidden›";
}

/** What a server runs or connects to, in one line, nothing hidden shown. */
export function identityTarget(identity: McpIdentityWire): string {
  if (identity.transport === "http") return identity.url ?? "";
  return [identity.command ?? "", ...(identity.args ?? [])].map(word).join(" ");
}

function fileFact(label: string, file: McpFileWire): readonly [string, string] {
  return file.kind === "hashed"
    ? [label, `${file.path} (${shortHash(file.sha256)})`]
    : [label, `${file.path}, not hashed: ${file.reason}`];
}

/** One label and value per fact of a server's identity, for a list of them. */
export function identityFacts(
  identity: McpIdentityWire,
): readonly (readonly [string, string])[] {
  const facts: (readonly [string, string])[] = [];
  if (identity.transport === "http") {
    facts.push(["Connects to", identity.url ?? ""]);
    if ((identity.headers ?? []).length > 0)
      facts.push([
        "Headers",
        `${(identity.headers ?? []).map((header) => header.name).join(", ")} (values hidden)`,
      ]);
    return facts;
  }
  facts.push(["Runs", identityTarget(identity)]);
  const pkg = identity.package;
  if (pkg !== undefined) {
    facts.push([
      "Package",
      `${pkg.spec} (${pkg.ecosystem}, ${pkg.pinned ? "pinned" : "unpinned: trusted as what it is now, asked again when that changes"})`,
    ]);
    facts.push([
      "Resolves to",
      pkg.resolved.kind === "resolved"
        ? `${pkg.resolved.version} · ${shortHash(pkg.resolved.digest)} · from ${pkg.resolved.from}`
        : `could not be told: ${pkg.resolved.reason}`,
    ]);
  }
  if (identity.binary !== undefined)
    facts.push(fileFact("Program", identity.binary));
  for (const file of identity.files ?? []) facts.push(fileFact("Script", file));
  if (identity.cwd !== undefined) facts.push(["Folder", identity.cwd]);
  if ((identity.env ?? []).length > 0)
    facts.push([
      "Environment",
      (identity.env ?? [])
        .map((entry) => `${entry.name}=${word(entry.value)}`)
        .join(" "),
    ]);
  return facts;
}

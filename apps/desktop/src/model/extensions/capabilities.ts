/**
 * What an extension's part may do (`docs/extensions.md`, "Permissions"): the
 * capabilities, the ones a part has in effect, where a part runs, the
 * `[extensions."o/r".hosts]` grants, and the rule that decides a call
 * (`accessOf`). The whole access rule is here; the broker asks it.
 */

import { Place } from "../place.js";
import { isOneOf } from "../oneOf.js";
import { WORKSPACE_SIDES } from "../workspaceFile.js";
import type {
  Capability,
  PartRole,
  WorkspaceInfo,
} from "../../../../../packages/extension-api/devhub.js";
import type { PartManifest, ExtensionManifest } from "./manifest.js";
import {
  byName,
  Findings,
  type ManifestProblem,
  type Shape,
  texts,
  textOf,
  where,
} from "./shape.js";

/**
 * Every capability, in the order of the design's table, and whose it is,
 * which is what a part away from this Mac needs for it:
 *
 * - `workspace`: given at approval, wherever the part runs;
 * - `machine`: the Mac's rather than the Workspace's, so a remote part has
 *   it only by a per-host grant in settings (`[extensions."o/r".hosts]`);
 * - `ui`: a `ui` part's alone, which draws the page, and no other may
 *   declare it.
 */
const WHOSE: Readonly<Record<Capability, "workspace" | "machine" | "ui">> = {
  "ui.read": "workspace",
  "ui.notify": "workspace",
  "ui.ask": "workspace",
  page: "ui",
  "editor.read": "workspace",
  "editor.write": "workspace",
  terminal: "workspace",
  layout: "workspace",
  languages: "workspace",
  "clipboard.write": "workspace",
  "browser.open": "workspace",
  links: "workspace",
  "settings.read": "workspace",
  "settings.write": "workspace",
  workspaces: "machine",
  "workspaces.attach": "machine",
  "agents.send": "machine",
  "links.open": "machine",
  "browser.pick": "machine",
  "clipboard.read": "machine",
  secrets: "machine",
  "host.fs": "machine",
  "host.exec": "machine",
  "host.net": "machine",
};

export const CAPABILITIES = Object.keys(WHOSE) as readonly Capability[];

const whoseIs = (whose: "machine" | "ui"): ReadonlySet<Capability> =>
  new Set(CAPABILITIES.filter((one) => WHOSE[one] === whose));

/** The capabilities that are the Mac's (`WHOSE`). */
export const HOST_SENSITIVE = whoseIs("machine");

/** Capabilities only a `ui` part may declare. */
export const UI_ONLY = whoseIs("ui");

/** What the person approved of a version, by part role; a role that is absent has nothing approved. */
export type ApprovedCapabilities = Readonly<
  Partial<Record<PartRole, readonly Capability[]>>
>;

export function isCapability(value: string): value is Capability {
  return isOneOf(CAPABILITIES, value);
}

/** A capability by its name; one that a part of `role` cannot declare is refused. */
export function capabilityOf(role?: PartRole): Shape<Capability> {
  const known = textOf(
    isCapability,
    (name) => `"${name}" という機能はありません`,
  );
  return where(known, (name) =>
    role !== undefined && role !== "ui" && UI_ONLY.has(name)
      ? `"${name}" は ui パートだけが宣言できます`
      : undefined,
  );
}

/**
 * The capabilities a part is approved and checked for: its declared ones,
 * plus `host.exec` for a `ui` part that declares a server (the UI host
 * starts it on this Mac, with the Mac's files and network). The approval
 * shows that one with the server's command.
 */
export function effectiveCapabilities(
  role: PartRole,
  part: PartManifest,
): readonly Capability[] {
  if (
    role === "ui" &&
    part.servers.length > 0 &&
    !part.capabilities.includes("host.exec")
  ) {
    return [...part.capabilities, "host.exec"];
  }
  return part.capabilities;
}

/**
 * Where a part runs, as the broker knows it from the port its call came in
 * on: `local` (a ui part, or a machine part on this Mac's Workspace) or
 * remote (a part on an SSH host, or any toolchain part in a container,
 * this Mac's Docker included).
 */
export type PartPlace =
  | { readonly kind: "local" }
  | {
      readonly kind: "remote";
      readonly hostKey: string;
      /** In a container of that machine, not the machine itself. */
      readonly container?: true;
    };

/** What the key of a machine's containers has after the machine's. */
export const CONTAINERS = "/toolchain";

/** Whether `key` is a machine's containers' (`local/toolchain`, `box/toolchain`), not the machine's own. */
export function isContainerKey(key: string): boolean {
  return key.endsWith(CONTAINERS);
}

/** A machine's key, as the person writes it in the settings (`HostGrants`): the host as they call it, not a `MachineId`. */
function machineKey(machine: WorkspaceInfo["machine"]): string {
  return machine.kind === "local" ? "local" : machine.host;
}

/** Whether a part at `place`, no container's, runs on `machine`. */
export function isOnMachine(
  place: PartPlace,
  machine: WorkspaceInfo["machine"],
): boolean {
  if (place.kind === "local") return machine.kind === "local";
  return (
    place.container !== true &&
    machine.kind === "ssh" &&
    machineKey(machine) === place.hostKey
  );
}

/**
 * The place of a part of a Workspace. A toolchain part of a Workspace
 * with no container runs in the machine host, so it is the machine's
 * place; in a container it is `<machine>/toolchain` (`local/toolchain` for
 * this Mac's Docker).
 */
export function partPlace(
  role: PartRole,
  machine: WorkspaceInfo["machine"],
  hasContainer: boolean,
): PartPlace {
  const name = machineKey(machine);
  if (role === "toolchain" && hasContainer)
    return { kind: "remote", hostKey: `${name}${CONTAINERS}`, container: true };
  if (role === "ui" || machine.kind === "local") return { kind: "local" };
  return { kind: "remote", hostKey: name };
}

/** `[extensions."o/r".hosts]`: a host key to the host-sensitive capabilities granted there. */
export type HostGrants = ReadonlyMap<string, readonly Capability[]>;

/**
 * Reads the `hosts` table's shape (`model/configTables/extensions.ts` gives it the table as
 * TOML parsed it): keys are an SSH host's DevHub name, `<name>/toolchain`
 * for its containers, or `local/toolchain` for this Mac's. `local` alone is
 * refused: a part on this Mac has its capabilities at approval.
 */
export function parseHostGrants(value: unknown): {
  readonly grants: HostGrants;
  readonly problems: readonly ManifestProblem[];
} {
  const found = new Findings();
  const read = hostGrants.read(
    value === undefined ? {} : value,
    Place.of("hosts"),
    found,
  );
  return {
    grants: new Map(Object.entries(read ?? {})),
    problems: found.problems,
  };
}

const hostGrants = byName(
  texts(capabilityOf()),
  (key) =>
    key === "local"
      ? `このマシンのパートの機能は許可のときに決まります。コンテナには local${CONTAINERS} を使ってください`
      : /^[^/]+$/u.test(
            isContainerKey(key) ? key.slice(0, -CONTAINERS.length) : key,
          )
        ? undefined
        : `ホスト名にするか、そのコンテナなら <name>${CONTAINERS} にしてください`,
  JSON.stringify,
);

/**
 * The grants checked against the installed manifest: a capability that is
 * not host-sensitive is granted at approval already, and one no part that
 * can run at that key declares grants nothing. Each is a diagnostic.
 */
export function checkHostGrants(
  manifest: ExtensionManifest,
  grants: HostGrants,
): readonly ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  for (const [key, capabilities] of grants) {
    // A container's key: only the toolchain part runs
    // there. A host's own key is its machine host, where the machine
    // part runs, and the toolchain part of a Workspace with no container.
    const roles: readonly PartRole[] = isContainerKey(key)
      ? ["toolchain"]
      : WORKSPACE_SIDES;
    capabilities.forEach((capability, index) => {
      const path = `hosts.${JSON.stringify(key)}[${index}]`;
      if (!HOST_SENSITIVE.has(capability)) {
        problems.push({
          path,
          message: `"${capability}" は許可のときに与えられます。ホストごとに与えるのは、ホストによって変わる機能だけです`,
        });
        return;
      }
      const declared = roles.some((role) => {
        const part = manifest.parts[role];
        return (
          part !== undefined &&
          effectiveCapabilities(role, part).includes(capability)
        );
      });
      if (!declared) {
        problems.push({
          path,
          message: `"${manifest.name}" の ${roles.join(" か ")} パートは "${capability}" を宣言していないため、何も与えません`,
        });
      }
    });
  }
  return problems;
}

/** Whether a part has a capability where it runs, and what it lacks when it has not. */
export type Access =
  | "granted"
  /** Its manifest does not declare it. */
  | "undeclared"
  /** Declared, and not in what the person approved for this version. */
  | "unapproved"
  /** No part away from this machine has it (`page`). */
  | "notThere"
  /** Had only by the line of its host. */
  | { readonly hostsLine: string };

/**
 * The access rule: declared by the part, approved (`approved`: the lock's
 * list for this version), and, for a remote part, granted by its host's line
 * when it is host-sensitive; `page` it never has there.
 */
export function accessOf(
  role: PartRole,
  part: PartManifest | undefined,
  approved: readonly Capability[],
  capability: Capability,
  place: PartPlace,
  grants: HostGrants,
): Access {
  if (
    part === undefined ||
    !effectiveCapabilities(role, part).includes(capability)
  )
    return "undeclared";
  if (!approved.includes(capability)) return "unapproved";
  if (place.kind === "local") return "granted";
  if (UI_ONLY.has(capability)) return "notThere";
  if (!HOST_SENSITIVE.has(capability)) return "granted";
  if (grants.get(place.hostKey)?.includes(capability)) return "granted";
  return {
    hostsLine: `${JSON.stringify(place.hostKey)} = [${JSON.stringify(capability)}]`,
  };
}

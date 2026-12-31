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
import {
  rolesOf,
  type PartManifest,
  type ExtensionManifest,
} from "./manifest.js";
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

export const HOST_SENSITIVE = whoseIs("machine");

export const UI_ONLY = whoseIs("ui");

/** What the person approved of a version; a role that is absent has nothing approved. */
export type ApprovedCapabilities = Readonly<
  Partial<Record<PartRole, readonly Capability[]>>
>;

export function isCapability(value: string): value is Capability {
  return isOneOf(CAPABILITIES, value);
}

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
 * What a part is approved and checked for: its declared ones, plus `host.exec`
 * for a `ui` part that declares a server (the UI host starts it on this Mac,
 * with the Mac's files and network). The approval shows that one with the
 * server's command.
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

/** Each part's effective capabilities: what Settings ▸ Extensions' Allow approves. */
export const capabilitiesAsked = (
  manifest: ExtensionManifest,
): ApprovedCapabilities =>
  Object.fromEntries(
    rolesOf(manifest).map((role) => [
      role,
      effectiveCapabilities(role, manifest.parts[role] as PartManifest),
    ]),
  );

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

/** `local/toolchain`, `box/toolchain`. */
export function isContainerKey(key: string): boolean {
  return key.endsWith(CONTAINERS);
}

/**
 * As the person writes it in the settings: the host as they call it, not a
 * `MachineId`.
 */
function machineKey(machine: WorkspaceInfo["machine"]): string {
  return machine.kind === "local" ? "local" : machine.host;
}

/** A part in a container is not on the machine. */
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
 * A toolchain part of a Workspace with no container runs in the machine host,
 * so it is the machine's place.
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

export type HostGrants = ReadonlyMap<string, readonly Capability[]>;

/**
 * Of `[extensions."o/r".hosts]`, as TOML parsed it
 * (`model/configTables/extensions.ts` hands it over): a host's key to the
 * host-sensitive capabilities granted there. `docs/extensions.md` says the
 * keys; `local` alone is refused, as a part on this Mac has its capabilities at
 * approval.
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
 * Against the installed manifest: a capability that is not host-sensitive is
 * granted at approval already, and one no part that can run at that key
 * declares grants nothing.
 */
export function checkHostGrants(
  manifest: ExtensionManifest,
  grants: HostGrants,
): readonly ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  for (const [key, capabilities] of grants) {
    // A container's key: only the toolchain part runs there. A host's own key:
    // the machine part, and the toolchain part of a Workspace with no
    // container.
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

/** Whether a part has a capability where it runs, else what it lacks. */
export type Access =
  | { readonly kind: "granted" }
  | { readonly kind: "undeclared" }
  | { readonly kind: "unapproved" }
  /** No part away from this machine has it (`page`). */
  | { readonly kind: "notThere" }
  /** Had only by the line of its host. */
  | { readonly kind: "byHostsLine"; readonly line: string };

/** `approved`: the lock's list for this version. */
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
    return { kind: "undeclared" };
  if (!approved.includes(capability)) return { kind: "unapproved" };
  if (place.kind === "local") return { kind: "granted" };
  if (UI_ONLY.has(capability)) return { kind: "notThere" };
  if (!HOST_SENSITIVE.has(capability)) return { kind: "granted" };
  if (grants.get(place.hostKey)?.includes(capability))
    return { kind: "granted" };
  return {
    kind: "byHostsLine",
    line: `${JSON.stringify(place.hostKey)} = [${JSON.stringify(capability)}]`,
  };
}

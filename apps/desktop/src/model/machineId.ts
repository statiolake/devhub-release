/**
 * Which machine, as a key: `local`, or `ssh:<host>`. It is what a per-host
 * cache is filed under, what a metrics reading is named by, and what a
 * terminal target carries — so it is a string rather than an object: two
 * places with the same id are on the same machine, and that is a comparison.
 *
 * How it is spelled, and how the machine is read back off it, is known here
 * alone. A container is none: what runs in one is a toolchain of its machine
 * (`ToolchainId`, `main/runtime/runtime.ts`).
 *
 * Pure.
 */

import type { Brand } from "./brand.js";
import type { AgentId } from "./ids.js";
import type { MachineNames } from "./machineName.js";

export type MachineId = Brand<string, "MachineId">;

/** The machine DevHub runs on. */
export const THIS_MACHINE = "local" as MachineId;

const SSH = "ssh:";

/** Whether it is the one DevHub runs on, not a host, nor (of a `ToolchainId`) a container on either. */
export function isThisMachine(id: MachineId | `container:${string}`): boolean {
  return id === THIS_MACHINE;
}

/** A folder of a machine. */
export interface MachineFolder {
  readonly machine: MachineId;
  readonly root: string;
}

/** An Agent, and the machine it runs on. */
export interface AgentOnMachine {
  readonly agentId: AgentId;
  readonly machine: MachineId;
}

/** The folder of a Workspace on this machine; undefined for a host's, and for none. */
export function rootHere(
  workspace: MachineFolder | undefined,
): string | undefined {
  return workspace !== undefined && isThisMachine(workspace.machine)
    ? workspace.root
    : undefined;
}

/** The machine `ssh` reaches as `host`. */
export function machineOfHost(host: string): MachineId {
  return `${SSH}${host}` as MachineId;
}

/** What of a place says which machine it is on. */
export type OnMachine =
  | { readonly kind: "local" }
  | { readonly kind: "ssh"; readonly host: string };

/** The machine a place is on. */
export function machineIdOf(place: OnMachine): MachineId {
  return place.kind === "local" ? THIS_MACHINE : machineOfHost(place.host);
}

/**
 * Whether `raw`, from outside, names a machine: the spelling of an id, no more.
 * What `ssh` may be given is checked where a place is made of it (`sshHost`),
 * so an id kept by a file of before that check is read, and refused there.
 */
export function isMachineId(raw: unknown): raw is MachineId {
  return (
    raw === THIS_MACHINE || (typeof raw === "string" && /^ssh:\S+$/u.test(raw))
  );
}

/**
 * The machine a name from outside is meant as: a `devhub` on a host carries
 * one, written into its shim there. One that is neither shape is a request
 * DevHub cannot answer, and it says so rather than falling back to this
 * machine.
 */
export function machineId(raw: string): MachineId {
  if (!isMachineId(raw))
    throw new Error(`${raw} does not name a machine DevHub knows`);
  return raw;
}

/** The host a machine is, as DevHub reaches it; undefined: this machine. */
export function sshHostOf(id: MachineId): string | undefined {
  return isThisMachine(id) ? undefined : id.slice(SSH.length);
}

/** The machine, as a place says it. */
export function machinePlace(id: MachineId): OnMachine {
  const host = sshHostOf(id);
  return host === undefined ? { kind: "local" } : { kind: "ssh", host };
}

/** What the machine is called in a sentence, whether or not it was reached. */
export function namesOfMachine(id: MachineId): MachineNames {
  const host = sshHostOf(id);
  return host === undefined ? {} : { host };
}

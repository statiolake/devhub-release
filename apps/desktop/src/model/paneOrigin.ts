/**
 * Which pane of DevHub asks: the value of a pane's `DEVHUB_ORIGIN`, written
 * and read here and nowhere else.
 *
 * `<machine>\t<workspaceId>\t<agentId | "none">`. A tab, because the three
 * parts must stay unambiguous and none can contain one: a machine's id is
 * `local` or `ssh:<host>`, and a Workspace's or an Agent's is a UUID. It is one
 * variable saying one thing, and the Agent is the rest of that answer rather
 * than a second fact: an Agent's pane belongs to its Workspace's window and to
 * the Agent. The Agent's field is always there: a variable whose shape depends
 * on what wrote it is one every reader has to branch on.
 */
import {
  agentIdWritten,
  type AgentId,
  type WorkspaceId,
  workspaceIdWritten,
} from "./ids.js";

import { isMachineId, type MachineId } from "./machineId.js";

export interface PaneOrigin {
  readonly machine: MachineId;
  readonly workspaceId: WorkspaceId;
  /** Undefined: a pane that is not an Agent's. */
  readonly agentId: AgentId | undefined;
}

/** The last field of a pane that is not an Agent's. */
const NO_AGENT = "none";

export function originValue(
  origin: Omit<PaneOrigin, "agentId"> & {
    readonly agentId: AgentId | undefined;
  },
): string {
  return [origin.machine, origin.workspaceId, origin.agentId ?? NO_AGENT].join(
    "\t",
  );
}

/**
 * What a request's origin says; undefined for anything but the three fields
 * DevHub writes. Not a silent repair: a value of another shape came from
 * somewhere else (a person's own export, a stale shell), and says nothing
 * about DevHub.
 */
export function parsePaneOrigin(
  value: string | undefined,
): PaneOrigin | undefined {
  const [machine, workspace, written, ...more] = value?.split("	") ?? [];
  const workspaceId = workspaceIdWritten(workspace);
  if (!isMachineId(machine) || workspaceId === undefined || more.length > 0)
    return undefined;
  if (written === NO_AGENT) return { machine, workspaceId, agentId: undefined };
  const agentId = agentIdWritten(written);
  return agentId === undefined ? undefined : { machine, workspaceId, agentId };
}

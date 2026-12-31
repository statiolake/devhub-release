/**
 * Where a part may start a program (`docs/extensions.md`, "Capabilities"): the
 * one rule of every member that starts one.
 */

import { type WorkspaceId, readId } from "../../model/ids.js";
import { refused } from "../../ipc/extensionHost.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  isOnMachine,
  type PartPlace,
} from "../../model/extensions/capabilities.js";
import {
  isWorkspaceSide,
  type WorkspaceSide,
} from "../../model/workspaceFile.js";
import type { TerminalRunArgs } from "../../ipc/extensionBroker.js";
import { capabilityRefusal, type Caller } from "../../ipc/extensionAccess.js";
import { read } from "./access.js";
import type { ServicesBroker } from "./services.js";

type ProgramsBroker = Pick<
  ServicesBroker,
  "authorize" | "workspace" | "paneLine"
>;

interface StartIn {
  /** By its id, or as a pane line names it. */
  readonly workspace: string;
  readonly in: WorkspaceSide;
}

const inContainer = (place: PartPlace): boolean =>
  place.kind === "remote" && place.container === true;

async function inOwnPlace(
  broker: ProgramsBroker,
  caller: Caller,
  start: StartIn,
): Promise<boolean> {
  const { place } = caller;
  if (place.kind === "local") return true;
  // A container's part: its own container, and no other Workspace's.
  if (inContainer(place))
    return start.workspace === caller.workspaceId && start.in === "toolchain";
  // An ssh host's: that host, whichever of its Workspaces names it, and its own
  // Workspace's container. Another Workspace's `toolchain` may be a container.
  if (start.workspace === caller.workspaceId) return true;
  if (start.in === "toolchain") return false;
  const workspaceId = readId<WorkspaceId>(start.workspace);
  if (workspaceId === undefined) return false;
  const { machine } = await broker.workspace(workspaceId);
  return isOnMachine(place, machine);
}

/** `program` is `undefined` for an Agent, which no manifest declares. */
async function mayStart(
  broker: ProgramsBroker,
  caller: Caller,
  member: string,
  start: StartIn,
  program: string | undefined,
): Promise<void> {
  if (await inOwnPlace(broker, caller, start)) return;
  const whose = start.workspace === caller.workspaceId ? "its own" : "another";
  const own = inContainer(caller.place)
    ? "the container the part runs in"
    : "the host the part runs in and its own Workspace's container";
  const what = `${member} in ${whose} Workspace's ${start.in}, outside ${own},`;
  const refusal = capabilityRefusal(caller, what, "host.exec");
  if (refusal !== undefined) throw refusal;
  const { manifest } = caller.extension;
  const declared = manifest.parts[caller.role]?.host?.exec ?? [];
  if (program !== undefined && declared.includes(program)) return;
  throw refused(
    program === undefined
      ? `${what} starts no Agent: the person does, or a ui part`
      : `${what} runs only the programs ${manifest.name} declares in the ${caller.role} part's host.exec (${declared.join(", ")}), not ${program}`,
  );
}

/**
 * The arguments as main takes them. A container's part's own is `container`
 * rather than `toolchain`: a container detached meanwhile is then a refusal,
 * never the machine.
 */
export async function terminalRunArgs(
  broker: ProgramsBroker,
  caller: Caller,
  workspaceId: WorkspaceId,
  args: readonly JsonValue[],
): Promise<TerminalRunArgs> {
  const argv = read.texts(args[1], "the argv", "an argument");
  const { in: given, title } = read.options(args[2]);
  const where =
    given ?? (caller.role === "toolchain" ? "toolchain" : "machine");
  if (!isWorkspaceSide(where))
    throw refused(
      `${JSON.stringify(where)} is not a place to run in (machine or toolchain)`,
    );
  const program = argv[0];
  if (program === undefined)
    throw refused("terminal.run needs a program to run");
  await mayStart(
    broker,
    caller,
    "workspace.terminal.run",
    { workspace: workspaceId, in: where },
    program,
  );
  const own = workspaceId === caller.workspaceId && inContainer(caller.place);
  return [
    workspaceId,
    argv,
    {
      in: own && where === "toolchain" ? "container" : where,
      ...(title === undefined || title === null
        ? {}
        : { title: read.text(title, "the title") }),
    },
  ];
}

/**
 * Which Workspace the line may be about, main judges as it answers the member;
 * and a line that does not read (`null`), main refuses.
 */
export async function authorizePaneLine(
  broker: ProgramsBroker,
  caller: Caller,
  words: readonly string[],
): Promise<void> {
  const line = await broker.paneLine(words);
  if (line === null || line.starts === null) return;
  const workspace = line.workspace ?? caller.workspaceId;
  broker.authorize(caller, "workspace.terminal.run");
  // A `ui` part's alone names none: it is this Mac's.
  if (workspace === null) return;
  await mayStart(
    broker,
    caller,
    "layout.pane",
    { workspace, in: "machine" },
    line.starts.program ?? undefined,
  );
}

/**
 * Where a part may start a program (`docs/extensions.md`, "Capabilities"):
 * the one rule of every member that starts one (`workspace.terminal.run`,
 * `layout.pane`'s words with a command or an Agent).
 *
 * `terminal` lets a part start a program where the part itself runs. A
 * program anywhere else is `host.exec`'s: a part on this Mac has the run of
 * it, while a remote part (an ssh host's, a container's) needs the per-host
 * grant, and names a program its manifest declares there. Where a part runs
 * is what the broker knows from its port (`Caller.place`), never what it says.
 */

import { workspaceIdWritten, type WorkspaceId } from "../../model/ids.js";
import { refused } from "../../ipc/extensionHost.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  isContainerKey,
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

/** Where a program is started: a Workspace's machine or its toolchain. */
interface StartIn {
  /** By its id, or as a pane line names it. */
  readonly workspace: string;
  readonly in: WorkspaceSide;
}

const inContainer = (place: PartPlace): boolean =>
  place.kind === "remote" && isContainerKey(place.hostKey);

/** Whether `start` is in the place `caller` runs in. */
async function inOwnPlace(
  broker: ProgramsBroker,
  caller: Caller,
  start: StartIn,
): Promise<boolean> {
  const { place } = caller;
  if (place.kind === "local") return true;
  // A container's part: its own container, and no other Workspace's.
  if (inContainer(place))
    return start.workspace === caller.workspace && start.in === "toolchain";
  // An ssh host's: that host, whichever of its Workspaces.
  if (start.workspace === caller.workspace) return true;
  const workspace = workspaceIdWritten(start.workspace);
  if (workspace === undefined) return false;
  const { machine } = await broker.workspace(workspace);
  return machine.kind === "ssh" && machine.host === place.hostKey;
}

/**
 * Throws the refusal when `caller` may not start `program` in `start`;
 * `program` is `undefined` for an Agent, which no manifest declares.
 */
async function mayStart(
  broker: ProgramsBroker,
  caller: Caller,
  member: string,
  start: StartIn,
  program: string | undefined,
): Promise<void> {
  if (await inOwnPlace(broker, caller, start)) return;
  const what = `${member}, outside the ${inContainer(caller.place) ? "container" : "host"} the part runs in,`;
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
 * `workspace.terminal.run`'s arguments as main takes them: `in` is where the
 * part runs unless it says, and `container` for a container's part in its
 * own, so that a container detached meanwhile is a refusal and never the
 * machine.
 */
export async function terminalRunArgs(
  broker: ProgramsBroker,
  caller: Caller,
  workspace: WorkspaceId,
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
    { workspace, in: where },
    program,
  );
  const own = workspace === caller.workspace && inContainer(caller.place);
  return [
    workspace,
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
 * Throws the refusal when `caller` may not start what this `pane` line
 * would: that needs `terminal`, in the place the part may start a program.
 * What the line would do is main's to read (`ext/paneLine`), and which
 * Workspace it may be about main's to judge as it answers the member; one
 * that does not read is main's to refuse.
 */
export async function authorizePaneLine(
  broker: ProgramsBroker,
  caller: Caller,
  words: readonly string[],
): Promise<void> {
  const line = await broker.paneLine(words);
  if (line === null || line.starts === null) return;
  const workspace = line.workspace ?? caller.workspace;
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

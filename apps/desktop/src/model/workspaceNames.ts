/**
 * A Workspace by what a command line calls it: its id (or its first
 * characters), its name, its folder, `scratch`, or `orchestrator`. One spelled
 * as a path (absolute here: `expandWorkspacePath`) is only ever a folder, never
 * a name.
 */

import { severalNamed } from "./severalNamed.js";
import { namesOfMachine } from "./machineId.js";
import { machineCalled } from "./machineName.js";
import type { MachineId } from "./machineId.js";
import type { Sent } from "./sent.js";
import type { Workspace } from "./workspace.js";
import { ID_PREFIX_MIN, named } from "./idNames.js";
import { Refusal } from "./refusal.js";
import { stripSlashes, isAbsolutePath } from "./pathNames.js";
import { isAt } from "./location.js";

export interface NamedWorkspace
  extends Sent<Workspace, Record<"id" | "root", true>> {
  readonly machine: MachineId;
  /** Its label, as its row has it. */
  readonly name: string;
  readonly scratch: boolean;
  readonly orchestrator?: boolean;
}

/** No folder the person works on. */
export function isOwnRow(
  workspace: Pick<NamedWorkspace, "scratch" | "orchestrator">,
): boolean {
  return workspace.scratch || workspace.orchestrator === true;
}

/**
 * The one Workspace `name` names; throws, saying why, when it names none or
 * several. A folder is one on `machine` (the asking command's) when that is
 * known: `/srv/app` typed on a host is not this Mac's.
 */
export function findWorkspace<W extends NamedWorkspace>(
  all: readonly W[],
  name: string,
  machine: MachineId | undefined,
): W {
  if (name === "scratch") {
    const scratch = all.find((workspace) => workspace.scratch);
    if (scratch) return scratch;
  }
  if (name === "orchestrator") {
    const own = all.find((workspace) => workspace.orchestrator === true);
    if (own) return own;
  }
  const trimmed = stripSlashes(name);
  const found = named(
    all,
    name,
    (workspace) => workspace.id,
    (workspace) => isAt(workspace, machine, name) || workspace.name === name,
  );
  if (found.length === 1) return found[0]!;
  if (found.length > 1)
    throw new Refusal(
      severalNamed(
        JSON.stringify(name),
        `${String(found.length)} 個のワークスペース`,
        found.map((workspace) => workspace.id).join(", "),
      ),
    );
  // A folder no Workspace has open. (`agent new`, `session list` and `agent
  // resume` take such a folder as it is and never get here; this is a command
  // that acts on an open one.)
  if (isAbsolutePath(trimmed))
    throw new Refusal(
      `${machine === undefined ? "" : `${machineCalled(namesOfMachine(machine), "で")} `}${trimmed} を開いているワークスペースはありません。これは開いているものに対して働くので、先に開くか (devhub --tell workspace open ${trimmed})、'devhub --tell workspace list' で開いているものを確かめてください。`,
    );
  throw new Refusal(
    `${JSON.stringify(name)} という開いたワークスペースはありません。ワークスペースの id (か、その先頭 ${String(ID_PREFIX_MIN)} 文字以上) でも名前でもなく、scratch でも orchestrator でもありません。'devhub --tell workspace list' で確かめてください。フォルダのパス (絶対パス、./x、../x、~/x) も使えますが、${JSON.stringify(name)} はその書き方になっていません。`,
  );
}

const NO_DEFAULT = {
  outside: "この devhub は DevHub のターミナルやエージェントの中で動いていない",
  unknown:
    "尋ねているエージェントは DevHub で開いているもののどれでもなく、どのワークスペースのものか分からない",
  screen: "画面にワークスペースが出ていない",
} as const;

/**
 * The refusal of a command that names no Workspace, where DevHub knows none for
 * the asker. None is taken in its place, Scratch neither.
 */
export function noDefaultWorkspace(why: keyof typeof NO_DEFAULT): Refusal {
  return new Refusal(
    `--workspace <id|パス|名前|scratch> を付けてください。${NO_DEFAULT[why]}ので、既定のワークスペースがありません。開いているものは 'devhub --tell workspace list' で確かめられます。`,
  );
}

/**
 * `name` as `findWorkspace` is to read it. Every Workspace's root is a
 * realpath, so a folder typed by another spelling of it (a symlink on the way:
 * on a Mac, `/var/…` and `/tmp/…` for `/private/…`) names it once the asking
 * command's machine made it canonical (`canonical`). The machine is asked
 * nothing of an id, a name, or an open root as typed.
 */
export async function workspaceNameAsRead(
  all: readonly NamedWorkspace[],
  name: string,
  canonical: (path: string) => Promise<string>,
): Promise<string> {
  if (!isAbsolutePath(name)) return name;
  const trimmed = stripSlashes(name);
  if (all.some((workspace) => workspace.root === trimmed)) return name;
  return canonical(trimmed);
}

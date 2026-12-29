/**
 * A request's `DEVHUB_ORIGIN`, held against the road it came by
 * (`hostRoads.ts`): a pane DevHub made on a machine, and an Agent running
 * there, are that machine's to name and no other's.
 */

import { DEVHUB_VARIABLES } from "./devhubLine.js";
import { namesOfMachine } from "../../model/machineId.js";
import { machineCalled } from "../../model/machineName.js";
import type { MachineId } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import { Refusal } from "../../model/refusal.js";
import { parsePaneOrigin } from "../../model/paneOrigin.js";

/** Who a command says asks (`DEVHUB_ORIGIN`), and the machine it came from. */
export interface AskedFrom {
	readonly origin: string | undefined;
	readonly machine: MachineId;
}

/**
 * Throws the refusal when `origin`, which came from `machine`, names a pane,
 * a Workspace or an Agent of another machine. One that is not open any more
 * is not refused: a pane outlives its Workspace, and what it may do as one
 * DevHub does not know is each verb's to say.
 */
export function checkOrigin(
	from: AskedFrom,
	model: Pick<AppModel, "workspaces">,
): void {
	const { machine } = from;
	const named = parsePaneOrigin(from.origin);
	if (named === undefined) return;
	const elsewhere =
		named.machine !== machine ||
		model.workspaces.some(
			(workspace) =>
				workspace.machine !== machine &&
				(workspace.id === named.workspaceId ||
					workspace.agents.some((agent) => agent.id === named.agentId)),
		);
	if (!elsewhere) return;
	throw new Refusal(
		`${machineCalled(namesOfMachine(machine), "から来た")}この依頼は、${DEVHUB_VARIABLES.origin} で別のマシンのペーンかエージェントを名乗っています。DevHub は、どのマシンの依頼かを届いた経路で決めるので、受け付けません。${DEVHUB_VARIABLES.origin} は DevHub がペーンごとに入れる値です。書き換えずに DevHub の開いたペーンから実行するか、${DEVHUB_VARIABLES.origin} を消して (env -u ${DEVHUB_VARIABLES.origin} devhub …) 実行してください。`,
	);
}

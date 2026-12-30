import type { EscalationTold, TaskWire } from "../../ipc/orchestratorBoard.js";
import type { TaskId } from "../../model/ids.js";
import type { TaskStore } from "./taskStore.js";
import type { OrchestratorService } from "./orchestratorService.js";

/** Of whatever task, by its number. */
export const escalationsShown = (
	service: Pick<OrchestratorService, "board">,
): readonly EscalationTold[] =>
	service.board
		.taskWires()
		.flatMap((task) => task.escalations)
		.sort((a, b) => a.number - b.number);

export function taskWireOf(
	run: {
		readonly service: Pick<OrchestratorService, "board">;
		readonly store: TaskStore;
	},
	id: TaskId,
): TaskWire {
	const task = run.store.task(id);
	if (task === undefined) throw new Error(`no task ${id} in the store`);
	return run.service.board.taskWire(task);
}

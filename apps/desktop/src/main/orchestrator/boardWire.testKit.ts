/** What tests ask of the board as a whole. */
import type { EscalationTold, TaskWire } from "../../ipc/orchestratorBoard.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import type { TaskStore } from "./taskStore.js";
import type { OrchestratorService } from "./orchestratorService.js";

/** Every escalation the board shows, of whatever task, by its number. */
export const escalationsShown = (
	service: Pick<OrchestratorService, "board">,
): readonly EscalationTold[] =>
	service.board
		.taskWires()
		.flatMap((task) => task.escalations)
		.sort((a, b) => a.id - b.id);

/** Task `id` as the board is sent it now. */
export function taskWireOf(
	run: {
		readonly service: Pick<OrchestratorService, "board">;
		readonly store: TaskStore;
	},
	id: TaskId,
): TaskWire {
	const task = run.store.task(id);
	if (task === undefined)
		throw new Error(`no task %${String(id)} in the store`);
	return run.service.board.taskWire(task);
}

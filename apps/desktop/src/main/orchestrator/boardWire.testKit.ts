/** What tests ask of the board as a whole. */
import type { EscalationTold } from "../../ipc/orchestratorBoard.js";
import type { OrchestratorService } from "./orchestratorService.js";

/** Every escalation the board shows, of whatever task, by its number. */
export const escalationsShown = (
	service: Pick<OrchestratorService, "board">,
): readonly EscalationTold[] =>
	service.board
		.taskWires()
		.flatMap((task) => task.escalations)
		.sort((a, b) => a.id - b.id);

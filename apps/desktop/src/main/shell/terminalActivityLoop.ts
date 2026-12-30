/**
 * The loop that tells the Sidebar what each Workspace's terminals are doing.
 *
 * **Why a poll.** tmux pushes nothing when a PTY's foreground process changes,
 * and "this pane has been quiet for five seconds" is not an event it has
 * (`monitor-silence` is per window, and fires once). Control mode (`tmux -C`)
 * would stream `%output` for every byte every pane prints, a flood of
 * notifications to learn one bit, and shell integration (OSC 133 prompt marks)
 * would need DevHub to edit the person's shell config, and says nothing of
 * output going quiet. What tmux does keep, for every PTY
 * (`terminal/paneActivity.ts`), one PTY listing reads for every PTY on the
 * server at once: one tmux invocation per machine per round.
 *
 * **When a machine cannot answer** the reading is skipped and the rows keep
 * what they last showed: this is decoration on a row, not a reason to raise a
 * notice, and the failure is logged once per distinct reason.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { WorkspaceTerminalObservation } from "../../model/terminalActivity.js";
import type { PaneVerdict } from "../terminal/paneActivity.js";
import type { ReconcileHost } from "./agentReconciler.js";

export const TERMINAL_ACTIVITY_INTERVAL_MS = 1_000;

/**
 * A machine as the terminal loop sees it. A getter, because a remote runtime's
 * cadence moves with its measured round trips.
 */
export function terminalActivityHost(runtime: ReconcileHost): ReconcileHost {
	return {
		id: runtime.id,
		get cadence() {
			const cadence = runtime.cadence;
			return {
				...cadence,
				reconcileIntervalMs: Math.max(
					TERMINAL_ACTIVITY_INTERVAL_MS,
					cadence.reconcileIntervalMs,
				),
			};
		},
	};
}

/**
 * One machine's terminals, by Workspace, with every Workspace on the machine
 * present: an empty list is how a closed terminal's state is cleared. A
 * terminal whose Workspace closed while the round was out is dropped.
 */
export function terminalObservations(
	panes: readonly PaneVerdict[],
	workspacesOnMachine: readonly WorkspaceId[],
): WorkspaceTerminalObservation[] {
	const grouped = new Map<
		WorkspaceId,
		WorkspaceTerminalObservation["panes"][number][]
	>(workspacesOnMachine.map((id) => [id, []]));
	for (const reading of panes) {
		if (reading.workspaceId === undefined) continue;
		grouped.get(reading.workspaceId)?.push({
			ptyId: reading.ptyId,
			running: reading.running,
			...(reading.program === undefined ? {} : { program: reading.program }),
		});
	}
	return [...grouped].map(([workspaceId, observed]) => ({
		workspaceId,
		panes: observed,
	}));
}

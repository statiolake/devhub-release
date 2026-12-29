/**
 * Where the sweep of DevHub's own stray sessions (`sessionSweep.ts`) is put
 * together: over each machine's terminals and Agents' host files, what the
 * state accounts for and the machines it remembers, and the notices that say
 * what is left running. When it sweeps is the start's
 * (`AppController.sweepOnceDrawn`), and each machine's that answers again.
 */

import { namesOfMachine } from "../../model/machineId.js";
import { machineCalled } from "../../model/machineName.js";
import type { AppModel } from "../../model/appModel.js";
import { agentHostFiles } from "../agent/conversation/hostCommand.js";
import { controlSocketPath } from "../cli/protocol.js";
import { runtimeById } from "../runtime/registry.js";
import { remoteProfileTag } from "../runtime/profileTag.js";
import type { TerminalRuntimes } from "../terminal/terminalRuntimes.js";
import type { Notices } from "./notices.js";
import type { StateBesidesModel } from "./savedState.js";
import { SessionSweeper } from "./sessionSweep.js";
import type { SweepAccounting } from "../terminal/sessionAccounting.js";
import { workspaceMachines } from "./workspaceMachines.js";

/** What the sweep is made of. */
export interface SweeperParts {
	readonly userDataPath: string;
	/** Each machine's terminal adapter. */
	readonly terminals: TerminalRuntimes;
	readonly model: () => AppModel;
	/** What the state names: nothing of that is closed. */
	readonly accounted: () => SweepAccounting;
	/** The machines a session may be left on (`session_machines`). */
	readonly saved: StateBesidesModel;
	readonly notices: Notices;
}

export function wireSweeper(parts: SweeperParts): SessionSweeper {
	const { userDataPath, terminals, model, accounted, saved, notices } = parts;
	return new SessionSweeper({
		adapterFor: async (machine) =>
			(await terminals.for(runtimeById(machine))).owned,
		opensQuietly: (machine) => runtimeById(machine).openQuietly(),
		hostFilesFor: (machine) =>
			agentHostFiles(
				runtimeById(machine),
				remoteProfileTag(controlSocketPath(userDataPath)),
			),
		accounted,
		workspaceMachines: () => workspaceMachines(model()),
		remembered: () => saved.current.session_machines,
		forget: (machine) => {
			saved.changeNow("session_machines", (was) =>
				was.filter((remembered) => remembered !== machine),
			);
		},
		// Another DevHub's sessions (a second Mac on the host, another
		// profile) are its own business: said on the log. One from before
		// owners that this model does not name is a leftover nobody will
		// close: said to the person, with how to end it.
		strays: (machine, sessions, personCommand) => {
			if (sessions.length > 0)
				console.info(
					`[devhub] sweep: ${machine}: left running ${String(sessions.length)} session(s) this DevHub did not make and does not name: ${sessions.map((one) => `${one.record.sessionName} (${one.owner === undefined ? "from before owners" : `owner ${one.owner}`})`).join(", ")}`,
				);
			const leftovers = sessions.filter((one) => one.owner === undefined);
			if (leftovers.length === 0) notices.resolve(`strays:${machine}`);
			else {
				// Which sessions, and how to look at one or end it from a
				// terminal, are the technical detail: not a sentence.
				const names = leftovers.map((one) => one.record.sessionName);
				const first = `=${names[0]!}`;
				notices.report({
					key: `strays:${machine}`,
					// A fact to know: nothing failed.
					level: "info",
					summary: `${machineCalled(namesOfMachine(machine), "に、")}どのワークスペースにも属さない以前のセッションが ${String(leftovers.length)} 個残っています。`,
					detail:
						"中で動いているものがあるかもしれないため、DevHub は閉じません。不要なら、そのマシンのターミナルで終了してください。",
					technical: [
						names.join(", "),
						personCommand(["attach-session", "-t", first]),
						personCommand(["kill-session", "-t", first]),
					].join("\n"),
				});
			}
		},
		// One standing notice per machine, gone once a sweep of it
		// finishes: a host that stays away is said once, not per try.
		postponed: (machine, reason) => {
			notices.stands(`sweep:${machine}`, reason, {
				summary: `${machineCalled(namesOfMachine(machine), "に接続")}できないため、不要になったセッションを閉じられませんでした。`,
				detail: `${machineCalled(namesOfMachine(machine), "に次")}に接続できたときに、DevHub が閉じます。`,
			});
		},
	});
}

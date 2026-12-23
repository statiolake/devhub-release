/**
 * The rounds that keep the model true of the machines: over the Agents of each
 * machine that has one, and over the terminals of each with a Workspace on it.
 */

import type { MachineId } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import type { UserIntent } from "../../model/intents.js";
import { failureText, failureStack } from "../../model/failure.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import { runtimeById, runtimeFor } from "../runtime/registry.js";
import { PaneActivityTracker } from "../terminal/paneActivity.js";
import { AgentReconcilers, type ReconcileHost } from "./agentReconciler.js";
import type { AgentWiring } from "./agentWiring.js";
import { runtimesLetGo } from "./lifecycle.js";
import type { PollPace } from "./pollCadence.js";
import {
	terminalActivityHost,
	terminalObservations,
} from "./terminalActivityLoop.js";
import { FailureOnce } from "./failureOnce.js";
import type { TerminalWiring } from "./terminalWiring.js";
import { agentMachines, machineOf } from "./workspaceMachines.js";

/** The machines' loops, which exist once their wiring does (`MachineRounds.start`). */
interface RunningLoops {
	/** One per machine with an Agent on it: the reconcile rounds. */
	readonly agents: AgentReconcilers;
	/** One per machine with a Workspace on it: its terminals' activity. */
	readonly terminals: AgentReconcilers;
}

export interface MachineRoundsPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly pace: PollPace;
	/** How long a terminal says nothing before it is idle, in seconds. */
	readonly idleSeconds: () => number;
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	/** What a round over terminals observed, with nobody waiting on it. */
	readonly apply: (intent: UserIntent) => void;
}

/** The machines' loops, and the round each asks for. */
export class MachineRounds {
	readonly #ports: MachineRoundsPorts;
	/**
	 * The loops that keep the model true of the machines: one Agent loop per
	 * machine with an Agent on it, and one terminal-activity loop per machine
	 * with a Workspace on it (`terminalActivityLoop.ts`).
	 *
	 * They exist only once what their rounds ask through does: the start's step
	 * of the terminals makes them (`start`), once the terminals' server runs,
	 * and nothing before it can start one. A
	 * round is a question to the Agent adapter and the terminal runtimes, so
	 * a loop that could exist before them could only ask too early
	 * (`AgentEffects.reconcile`'s invariant) or skip the question. Until then
	 * there is nothing to follow: `start` follows the model as it is then,
	 * and every projection change after follows it again.
	 */
	#loops: RunningLoops | undefined;
	/** Each machine's output clock, round to round (`PaneActivityTracker`). */
	readonly #paneTrackers = new Map<MachineId, PaneActivityTracker>();
	/**
	 * Each machine's last terminal listing, with what its PTY stream had said
	 * when it was taken (`MachineWatch.heard`): read again by the next rounds
	 * for as long as the stream has said nothing since, once it was taken
	 * twice so (`settled`): a program is started a moment after the line that
	 * starts it is echoed, and may say nothing itself.
	 */
	readonly #terminalListings = new Map<
		MachineId,
		{
			readonly heard: number;
			readonly settled: boolean;
			readonly reading: readonly PtyInfo[];
		}
	>();
	readonly #terminalFailures = new FailureOnce();

	constructor(ports: MachineRoundsPorts) {
		this.#ports = ports;
	}

	/**
	 * The machines' loops, made from the wiring their rounds ask through and
	 * following the model from the moment they exist (`loops`). Called once,
	 * by `AppController.startTerminals`, with both wirings in hand: there is no loop to start
	 * before then, so no round can be asked before what answers it is there.
	 * The Agent wiring is not read by a round itself — `wireAgents` registers
	 * the adapter the round's effect asks (`adapters.ts`) — but it is what
	 * proves that registration has happened.
	 */
	start(terminals: TerminalWiring, _agents: AgentWiring): void {
		this.#loops = {
			agents: new AgentReconcilers({
				pace: this.#ports.pace,
				reconcile: (host) => this.reconcile(host.id),
				onFailure: (error) => {
					// The round already reported itself: an Agent operation that
					// failed is published where every operation failure is
					// published. What is left here is the round's own
					// bookkeeping, and it belongs in the log.
					console.error(failureStack(error));
				},
			}),
			// At most once a second each (`terminalActivityLoop.ts`).
			terminals: new AgentReconcilers({
				pace: this.#ports.pace,
				reconcile: (host) => this.#observeTerminals(host.id, terminals),
				onFailure: (error) => {
					console.error(failureStack(error));
				},
				record: () => {
					activityCounters.record(COUNTER.terminalActivityRound);
				},
			}),
		};
		this.follow();
	}

	/**
	 * Make the running loops the ones the model asks for now: a machine that
	 * has just gained its first Agent (or Workspace) gets its loop, one that
	 * has lost its last has it stopped. Idempotent, and it compares before it
	 * acts. Before `start` there are no loops to make true.
	 */
	follow(): void {
		this.#loops?.agents.follow(this.#agentHosts());
		this.#loops?.terminals.follow(this.#terminalHosts());
	}

	/** The next round over Agents now: on one machine, or on every one. */
	wake(machine?: MachineId): void {
		this.#loops?.agents.wake(machine);
	}

	stop(): void {
		this.#loops?.agents.stop();
		this.#loops?.terminals.stop();
	}

	/**
	 * One round of the reconciler, about one machine.
	 *
	 * The machine is carried by the intent rather than worked out downstream,
	 * because a round *is* one question to one tmux server: the loop that asked
	 * is the loop that knows which one, and the answer is only ever complete
	 * for that machine.
	 */
	async reconcile(machine: MachineId): Promise<void> {
		await this.#ports.dispatch({
			type: "reconcile_agents",
			machine,
		});
	}

	/**
	 * The machines with at least one Agent on them right now.
	 *
	 * One loop each, at each machine's own cadence, each round about that
	 * machine's Agents only — which is what `reconcile_agents` carrying a
	 * machine buys. A host across an ocean does not slow this Mac's Agents
	 * down, and neither of the two loops can report the other's Agents as
	 * ended, because neither is ever shown the other's session list.
	 */
	#agentHosts(): readonly ReconcileHost[] {
		return [...agentMachines(this.#ports.model())].map(runtimeById);
	}

	/**
	 * Every machine with a Workspace on it — the machines whose terminals the
	 * Sidebar reports on — each at no more than one round a second.
	 */
	#terminalHosts(): readonly ReconcileHost[] {
		const hosts = new Map<MachineId, ReconcileHost>();
		for (const workspace of this.#ports.model().workspaces) {
			const runtime = runtimeFor(workspace.location);
			if (!hosts.has(runtime.id)) {
				hosts.set(runtime.id, terminalActivityHost(runtime));
			}
		}
		for (const id of this.#paneTrackers.keys()) {
			if (!hosts.has(id)) this.#paneTrackers.delete(id);
		}
		for (const id of this.#terminalListings.keys()) {
			if (!hosts.has(id)) this.#terminalListings.delete(id);
		}
		return [...hosts.values()];
	}

	/**
	 * One round of the terminal-activity loop, about one machine: its PTY
	 * listing's terminals, made into a reading for every Workspace on it.
	 *
	 * A machine that cannot be asked is skipped — the rows keep what they last
	 * showed — and said once per reason in the log, not raised as a notice:
	 * see `terminalActivityLoop.ts`.
	 */
	async #observeTerminals(
		machine: MachineId,
		wiring: TerminalWiring,
	): Promise<void> {
		let runtime: Awaited<ReturnType<typeof wiring.runtimes.for>>;
		let reading: readonly PtyInfo[];
		try {
			runtime = await wiring.runtimes.for(runtimeById(machine));
			if (!runtime.adapterAvailable) return;
			// Asked only when the machine's stream has said something since the
			// last listing, or is not heard from: a terminal that wrote, started
			// or ended a program, or went, is said by it (`machineStream.ts`);
			// going quiet is the time passing, which the tracker reads.
			const heard = wiring.machines.heard(machine);
			const kept = this.#terminalListings.get(machine);
			if (heard !== undefined && kept?.heard === heard && kept.settled) {
				reading = kept.reading;
			} else {
				const ptys = await new TmuxPtyServer(runtime).list(undefined, true);
				reading = ptys.filter((pty) => pty.kind === "terminal");
				if (heard === undefined) this.#terminalListings.delete(machine);
				else
					this.#terminalListings.set(machine, {
						heard,
						settled: kept?.heard === heard,
						reading,
					});
				wiring.machines.listed(
					machine,
					ptys.map((pty) => pty.id),
				);
			}
		} catch (error) {
			// A round in flight once the shutdown lets go of the runtimes ends on
			// that (`lifecycle.ts`): said, not counted against the machine.
			// Before that the runtimes are there, and a failure is the
			// machine's as ever.
			if (runtimesLetGo()) {
				console.log(
					`[devhub] quit: a terminal activity round on ${machine} ended on: ${failureText(error)}`,
				);
				return;
			}
			if (this.#terminalFailures.failed(machine, failureText(error))) {
				console.error(
					`[devhub] terminal activity on ${machine}: ${failureText(error)}`,
				);
			}
			return;
		}
		this.#terminalFailures.succeeded(machine);
		noteMainActivity(`terminal activity round on ${machine}`);
		let tracker = this.#paneTrackers.get(machine);
		if (tracker === undefined) {
			tracker = new PaneActivityTracker();
			this.#paneTrackers.set(machine, tracker);
		}
		const verdicts = tracker.observe(
			reading,
			Date.now(),
			this.#ports.idleSeconds(),
		);
		// Read the model after the round, as the Agent round does: a Workspace
		// that closed while tmux was being asked is not one to report on.
		const workspaces = this.#ports
			.model()
			.workspaces.filter(
				(workspace) => machineOf(this.#ports.model(), workspace.id) === machine,
			)
			.map((workspace) => workspace.id);
		this.#ports.apply({
			type: "terminal_activity_observed",
			workspaces: terminalObservations(verdicts, workspaces),
		});
	}
}

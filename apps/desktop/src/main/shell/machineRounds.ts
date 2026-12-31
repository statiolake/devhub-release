import type { MachineId } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import { failureText, failureStack } from "../../model/failure.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import { isTerminal, type PtyInfo } from "../pty/ptyServer.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import { runtimeById, runtimeFor } from "../runtime/registry.js";
import { PaneActivityTracker } from "../terminal/paneActivity.js";
import { AgentReconcilers, type ReconcileHost } from "./agentReconciler.js";
import type { AgentWiring } from "./agentWiring.js";
import { saidAsQuit } from "./lifecycle.js";
import type { PollPace } from "./pollCadence.js";
import {
	terminalActivityHost,
	terminalObservations,
} from "./terminalActivityLoop.js";
import { FailureOnce } from "./failureOnce.js";
import type { TerminalWiring } from "./terminalWiring.js";
import { agentMachines, workspacesOn } from "./workspaceMachines.js";
import type { Operations } from "./operations.js";

interface RunningLoops {
	readonly agents: AgentReconcilers;
	readonly terminals: AgentReconcilers;
}

export interface MachineRoundsPorts {
	readonly model: () => AppModel;
	readonly pace: PollPace;
	/** How long a terminal says nothing before it is idle, in seconds. */
	readonly idleSeconds: () => number;
	readonly dispatch: Operations["dispatch"];
	readonly apply: Operations["apply"];
}

/**
 * The rounds that keep the model true of the machines: over the Agents of each
 * machine that has one, and over the terminals of each with a Workspace on it
 * (`terminalActivityLoop.ts`).
 */
export class MachineRounds {
	readonly #ports: MachineRoundsPorts;
	/**
	 * None before `start`: a round asked before the adapters are there could only
	 * fail (`AgentEffects.reconcile`'s invariant).
	 */
	#loops: RunningLoops | undefined;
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
	 * Called once, when the terminals' server runs. No round reads `_agents`: it
	 * is the proof that `wireAgents` has registered the adapter the Agents' round
	 * asks.
	 */
	start(terminals: TerminalWiring, _agents: AgentWiring): void {
		// The Agents' round reported itself, as every failed operation does; what is
		// left is the loop's own, for the log.
		const onFailure = (error: unknown): void => {
			console.error(failureStack(error));
		};
		this.#loops = {
			agents: new AgentReconcilers({
				pace: this.#ports.pace,
				reconcile: (host) => this.reconcile(host.id),
				onFailure,
			}),
			terminals: new AgentReconcilers({
				pace: this.#ports.pace,
				reconcile: (host) => this.#observeTerminals(host.id, terminals),
				onFailure,
				record: () => {
					activityCounters.record(COUNTER.terminalActivityRound);
				},
			}),
		};
		this.follow();
	}

	/**
	 * Make the running loops the ones the model asks for now
	 * (`AgentReconcilers.follow`).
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

	async reconcile(machine: MachineId): Promise<void> {
		await this.#ports.dispatch({
			kind: "reconcile_agents",
			machine,
		});
	}

	#agentHosts(): readonly ReconcileHost[] {
		return [...agentMachines(this.#ports.model())].map(runtimeById);
	}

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

	async #observeTerminals(
		machine: MachineId,
		wiring: TerminalWiring,
	): Promise<void> {
		let runtime: Awaited<ReturnType<typeof wiring.runtimes.for>>;
		let reading: readonly PtyInfo[];
		try {
			runtime = await wiring.runtimes.for(machine);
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
				reading = ptys.filter(isTerminal);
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
			// A round in flight as the shutdown lets go of the runtimes ends on that:
			// not the machine's failure.
			if (
				saidAsQuit(
					`a terminal activity round on ${machine} ended on: ${failureText(error)}`,
				)
			)
				return;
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
		// Read after the round: a Workspace closed while tmux was asked is not
		// reported on.
		const workspaceIds = workspacesOn(this.#ports.model(), machine);
		this.#ports.apply({
			kind: "terminal_activity_observed",
			workspaces: terminalObservations(verdicts, workspaceIds),
		});
	}
}

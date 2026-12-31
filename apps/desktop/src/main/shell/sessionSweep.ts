/**
 * What DevHub keeps running in tmux that nothing in DevHub accounts for any
 * more.
 *
 * A PTY outlives the app on purpose, and the price is a PTY whose row is gone:
 * a state file that never got written, a Workspace closed while its host was
 * unreachable (`sessionsLeftRunning`), an Agent whose launch was compensated
 * for. It holds a process for the life of its tmux server with nothing left
 * that can reach or stop it.
 *
 * **What it may kill.** Only what `markedSessions` returns (anybody's own tmux
 * is never seen), and of that only what `sweepPlan` closes. The kill is the
 * runtime's exact-record rule, which reads the marker, the listing and the
 * owner again immediately before destroying anything.
 *
 * **A GUI Agent's host files** follow the same rule, once its session is gone:
 * only the ones that say they are this DevHub's (`HostDirectory.owner`) are
 * removed, and one that says nothing is made this DevHub's when its model names
 * its Agent.
 *
 * **Which machines, and how each is opened at startup**: `docs/remote-ssh.md`,
 * "Agents and terminals on the host".
 *
 * **In a run that began without the last state saved**
 * (`SweepAccounting.whole`), what the model does not name stays as it is, and
 * the person has been told (`stateUnread.ts`). A session of a task's agent ends
 * there when that agent's conversation is resumed (`AgentStarts`,
 * `TaskAgent.ranAs`).
 *
 * **A machine that does not answer is not a failure.** It stays `pending`, and
 * is swept when a runtime for it next connects. That is so after any failure,
 * not only an unreachable machine's: a retry costs one listing on a machine
 * DevHub is talking to anyway, where a second classification of failures could
 * disagree with `sessionsLeftRunning`.
 */

import { type MachineId, isThisMachine } from "../../model/machineId.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import {
	CancellationToken,
	type MarkedSession,
	type SessionKeeping,
	socketName,
} from "../terminal/ports.js";
import {
	sweepPlan,
	type SweepAccounting,
} from "../terminal/sessionAccounting.js";
import { runtimesLetGo } from "./lifecycle.js";
import {
	failureText,
	failureStack,
	isCancellation,
} from "../../model/failure.js";
import type { AgentId } from "../../model/ids.js";
import type { AgentHostFiles } from "../agent/conversation/hostCommand.js";
import { causesOf } from "../../model/causesOf.js";

export type SweepAdapter = Pick<
	SessionKeeping,
	| "adapterAvailable"
	| "owner"
	| "markedSessions"
	| "closeMarkedSession"
	| "personCommand"
	| "adoptMarkedSession"
	| "beginTransition"
	| "transitionEndOwn"
>;

export interface SessionSweepWorld {
	/** Rejects when the machine cannot be reached. */
	adapterFor(machine: MachineId): Promise<SweepAdapter>;
	/** Rejects like `adapterFor`. */
	hostFilesFor(machine: MachineId): Promise<AgentHostFiles>;
	accounted(): SweepAccounting;
	/**
	 * Why what carries this DevHub's id on another machine is not known to be
	 * its own (`terminal/owner.ts`); no other machine is swept then.
	 */
	readonly doubted?: string | undefined;
	/**
	 * Open a machine no Workspace is on, without asking the person anything
	 * (`Runtime.openQuietly`).
	 */
	opensQuietly(machine: MachineId): Promise<boolean>;
	workspaceMachines(): readonly MachineId[];
	/** The persisted set (`session_machines`). */
	remembered(): readonly MachineId[];
	/** Take it out of the persisted set, and save. */
	forget(machine: MachineId): void;
	leftSockets(machine: MachineId): readonly string[];
	socketEmptied(machine: MachineId, socket: string): void;
	/**
	 * Its sweep could not finish (`reason`), so what it would have closed is still
	 * running: standing until a sweep of it finishes (`reason` undefined).
	 */
	postponed(machine: MachineId, reason: string | undefined): void;
	/**
	 * DevHub's sessions there that this DevHub did not make and its model does not
	 * name (another Mac's DevHub on a shared host, or one from before owners that
	 * nothing here accounts for): left running. Empty when there are none.
	 */
	strays(
		machine: MachineId,
		sessions: readonly MarkedSession[],
		personCommand: (args: readonly string[]) => string,
	): void;
}

export type SweepOutcome =
	| { readonly kind: "swept"; readonly reaped: number }
	| { readonly kind: "postponed"; readonly reason: string };

export class SessionSweeper {
	readonly #world: SessionSweepWorld;
	readonly #pending = new Set<MachineId>();
	/** One sweep per machine at a time: two would race on the same kills. */
	readonly #running = new Map<MachineId, Promise<SweepOutcome>>();
	readonly #cancel = new CancellationToken();

	constructor(world: SessionSweepWorld) {
		this.#world = world;
	}

	get pending(): readonly MachineId[] {
		return [...this.#pending];
	}

	machines(): readonly MachineId[] {
		return [
			...new Set([
				...this.#world.workspaceMachines(),
				...this.#world.remembered(),
			]),
		];
	}

	async sweepAll(): Promise<void> {
		const inUse = new Set(this.#world.workspaceMachines());
		await Promise.all(
			this.machines().map((machine) =>
				inUse.has(machine) ? this.sweep(machine) : this.#sweepQuietly(machine),
			),
		);
	}

	/** Why `machine` is not swept in this run; undefined: it is. */
	#left(machine: MachineId): SweepOutcome | undefined {
		const { doubted } = this.#world;
		if (doubted === undefined || isThisMachine(machine)) return undefined;
		this.#pending.add(machine);
		console.warn(`[devhub] sweep: ${machine} is not swept: ${doubted}`);
		return { kind: "postponed", reason: doubted };
	}

	async #sweepQuietly(machine: MachineId): Promise<SweepOutcome> {
		const left = this.#left(machine);
		if (left !== undefined) return left;
		return whileOnMachine(machine, () => this.#openedAndSwept(machine));
	}

	async #openedAndSwept(machine: MachineId): Promise<SweepOutcome> {
		let open: boolean;
		try {
			open = await this.#world.opensQuietly(machine);
		} catch (error: unknown) {
			open = false;
			console.error(
				`[devhub] sweep: opening ${machine} quietly failed`,
				failureStack(error),
			);
		}
		if (open) return this.sweep(machine);
		this.#pending.add(machine);
		const reason =
			"no Workspace is on it, and it did not open without asking the person";
		console.info(
			`[devhub] sweep: ${machine}: ${reason}; it is swept when it next connects`,
		);
		return { kind: "postponed", reason };
	}

	stop(): void {
		this.#cancel.cancel();
	}

	/**
	 * Every machine but the ones that wait is one DevHub has finished with:
	 * reconnecting to it is not news.
	 */
	machineCameBack(machine: MachineId): void {
		if (!this.#pending.has(machine)) return;
		void this.sweep(machine);
	}

	/** A close left sessions on it: swept now if it answers, else when it does. */
	leftOn(machine: MachineId): void {
		this.#pending.add(machine);
		void this.#sweepQuietly(machine);
	}

	async sweep(machine: MachineId): Promise<SweepOutcome> {
		const left = this.#left(machine);
		if (left !== undefined) return left;
		const running = this.#running.get(machine);
		if (running) return running;
		// One no Workspace is on is held for the sweep alone. One whose
		// Workspaces go while it is swept is let go of with them, the sweep with
		// it: it may be waiting on a sign-in nobody needs any more.
		const sweep = (
			this.#world.workspaceMachines().includes(machine)
				? this.#sweep(machine)
				: whileOnMachine(machine, () => this.#sweep(machine))
		).finally(() => {
			this.#running.delete(machine);
		});
		this.#running.set(machine, sweep);
		return sweep;
	}

	/**
	 * End what is DevHub's on the sockets it left while `machine` was not asked:
	 * no Workspace was on it, so nothing there is anything's. The sockets are read
	 * again under the permit no session is made without: one gone back to
	 * meanwhile is not a left one.
	 */
	async #endLeft(
		machine: MachineId,
		adapter: SweepAdapter,
		cancel: CancellationToken,
	): Promise<void> {
		const { whole } = this.#world.accounted();
		if (!whole || this.#world.leftSockets(machine).length === 0) return;
		const release = await adapter.beginTransition(cancel);
		try {
			for (const socket of this.#world.leftSockets(machine)) {
				await adapter.transitionEndOwn(socketName(socket), cancel);
				this.#world.socketEmptied(machine, socket);
				console.info(
					`[devhub] sweep: ${machine}: ended what was DevHub's on the socket ${socket}, left before`,
				);
			}
		} finally {
			release();
		}
	}

	async #sweep(machine: MachineId): Promise<SweepOutcome> {
		let reaped = 0;
		let removed = 0;
		let left = 0;
		try {
			const adapter = await this.#world.adapterFor(machine);
			// No tmux there is no server, and so no DevHub sessions: a clean answer, not
			// an unreachable machine.
			if (adapter.adapterAvailable) {
				const cancel = this.#cancel.child();
				await this.#endLeft(machine, adapter, cancel);
				// The listing first, as with the directories below.
				const plan = sweepPlan(
					await adapter.markedSessions(cancel),
					this.#world.accounted(),
					adapter.owner,
				);
				for (const session of plan.adopt)
					await adapter.adoptMarkedSession(session, cancel);
				for (const session of plan.close) {
					await adapter.closeMarkedSession(session, cancel);
					reaped += 1;
				}
				left = plan.unsure.length;
				this.#world.strays(machine, plan.strays, (args) =>
					adapter.personCommand(args),
				);
			}
			const files = await this.#world.hostFilesFor(machine);
			const listed = await files.list();
			// After the listing: a launch is accounted for before it makes its
			// directory. Read first, one that began in between would be nobody's, and
			// its directory taken from under the host starting in it.
			const { agentIds: agents, whole } = this.#world.accounted();
			const others: AgentId[] = [];
			for (const { agentId, owner } of listed) {
				if (agents.has(agentId)) {
					if (owner === undefined) await files.adopt(agentId, adapter.owner);
					continue;
				}
				if (owner !== adapter.owner) {
					others.push(agentId);
					continue;
				}
				if (!whole) {
					left += 1;
					continue;
				}
				await files.remove(agentId);
				removed += 1;
			}
			if (others.length > 0)
				console.info(
					`[devhub] sweep: ${machine}: left the host directories of ${String(others.length)} Agent(s) that are not known to be this DevHub's: ${others.join(", ")}`,
				);
		} catch (error: unknown) {
			const reason = failureText(error);
			// Ended by the stop: the cancellation itself, or the runtimes the shutdown
			// lets go of (`lifecycle.ts`). There is no next connection to ask again at.
			// Any other failure after a stop is still the machine's.
			if (
				this.#cancel.isCancelled &&
				(causesOf(error).some(isCancellation) || runtimesLetGo())
			) {
				console.info(
					`[devhub] sweep: ${machine}: stopped as DevHub goes (it ended on: ${reason})`,
				);
				return { kind: "postponed", reason: "DevHub is going" };
			}
			this.#pending.add(machine);
			console.error(
				`[devhub] sweep: ${machine} could not be swept (${reason}); it will ` +
					`be asked again when it next connects`,
				failureStack(error),
			);
			this.#world.postponed(machine, reason);
			return { kind: "postponed", reason };
		}
		this.#pending.delete(machine);
		this.#world.postponed(machine, undefined);
		if (left > 0) {
			console.info(
				`[devhub] sweep: left ${String(left)} session(s) and Agent host ` +
					`directories on ${machine} that nothing in DevHub accounts for: ` +
					`this run did not begin from the last state saved`,
			);
		} else if (reaped > 0 || removed > 0) {
			console.info(
				`[devhub] sweep: closed ${String(reaped)} session(s) and removed ` +
					`${String(removed)} Agent host directories on ${machine} ` +
					`that nothing in DevHub accounts for`,
			);
		} else if (!this.#world.workspaceMachines().includes(machine)) {
			// Asking it again on every launch would keep a host DevHub has finished
			// with; reopening a Workspace on it puts it back in the set.
			this.#world.forget(machine);
		}
		return { kind: "swept", reaped };
	}
}

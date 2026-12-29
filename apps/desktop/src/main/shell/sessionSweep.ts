/**
 * The sessions DevHub owns that nothing in DevHub accounts for any more.
 *
 * A DevHub session outlives the app on purpose: a terminal is a tmux session,
 * an Agent *is* a tmux session, and quitting detaches rather than kills. The
 * price of that is a session whose row is gone — a state file that never got
 * written, a Workspace closed while its host was unreachable (see
 * `sessionsLeftRunning`), an Agent whose launch was compensated for. Such a
 * session holds a process for the life of its tmux server with nothing left
 * that can reach or stop it, which is the opposite of the rule: *as
 * few resources as possible left behind*.
 *
 * So there is one sweep, and it is machine-parameterised, because the sessions
 * are one tmux server's and DevHub owns one socket on each machine. It asks
 * **every machine DevHub has ever owned sessions on** — not only the ones a
 * Workspace is still open on, which was the hole: the machine leaves the model
 * with the last Workspace on it, so the host that most needs asking is exactly
 * the one nothing would ask. That set is persisted (`session_machines`), and a
 * machine leaves it once a sweep found nothing there and no Workspace remains.
 *
 * **What it may kill.** Only what `markedSessions` returns, which is only what
 * carries DevHub's whole marker tuple on DevHub's own socket under DevHub's
 * own server protocol marker — anybody's own tmux (no markers) is never seen
 * — and of that only what carries **this** DevHub's owner id
 * (`terminal/owner.ts`) and its model no longer names (`sweepPlan`). The
 * markers say a session is *a* DevHub's; a host reached by two Macs, or by
 * two profiles of one Mac, has every DevHub's sessions on one server under
 * the same markers, and before owners the sweep of one Mac closed the other
 * Mac's Agents as "nothing accounts for them". Now one another DevHub made is
 * a stray: left running and said (`strays`). One from before owners is this
 * DevHub's once its model names it (adopted, the owner written on it), and a
 * stray otherwise. `scratch` — the bootstrap anchor of a server a build
 * before the PTY server started (`pty/tmux/legacySessions.ts`) — is
 * accounted for by nothing and goes when it is this DevHub's. The kill itself is the
 * runtime's exact-record rule, which re-reads the marker, the listing and the
 * owner immediately before destroying anything.
 *
 * **A GUI Agent's host files** (`~/.devhub/agents-<profile>/<id>`) follow the same
 * rule: its stop or its ending removes them, and one whose Agent went while
 * no DevHub was there to see it is removed here, once its session is gone,
 * when it says it is this DevHub's (`HostDirectory.owner`). One that says
 * nothing is made this DevHub's when its model names its Agent.
 *
 * **Asked at startup: every machine, each on its own.** A machine a
 * Workspace is on is opened as anything there is. A machine only the
 * persisted set names — the case this exists for: its last Workspace closed,
 * its sessions left behind — is opened *quietly*: a host whose master is up
 * is swept; one that would put a Tailscale sign-in in front of the person,
 * for a host they are not using, is let go of unasked and waits, pending,
 * to be swept when something next connects to it. Each machine is swept
 * beside the others, not after them: one host waiting on a sign-in, or not
 * answering, holds up no other.
 *
 * **Not in a run that began without the last state saved.** What the model
 * does not name is then not known to be gone (`SweepAccounting.whole`): its
 * session and host files stay as they are, and the person has been told
 * (`stateUnread.ts`). A session of a task's agent ends there when that
 * agent's conversation is resumed (`AgentStarts`, `TaskAgent.ranAs`).
 *
 * **A machine that does not answer is not a failure.** It stays in the set and
 * in `pending`, is visible in `devhub --metrics` as `pendingSweeps`, and is
 * swept when a runtime for it next connects — which is the transition
 * `onRuntimeConnected` reports. Retrying on *any* failure and not only on an
 * unreachable one is deliberate: a retry costs one listing on a machine DevHub
 * is talking to anyway, and one rule here is worth more than a second
 * classification of failures that could disagree with `sessionsLeftRunning`.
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

/** As much of a machine's tmux adapter as a sweep uses. */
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
	/** One machine's adapter. Rejects when the machine cannot be reached. */
	adapterFor(machine: MachineId): Promise<SweepAdapter>;
	/** One machine's GUI Agent host directories. Rejects like `adapterFor`. */
	hostFilesFor(machine: MachineId): Promise<AgentHostFiles>;
	accounted(): SweepAccounting;
	/**
	 * Why what carries this DevHub's id on another machine is not known to be
	 * its own (`terminal/owner.ts`); no other machine is swept then.
	 */
	readonly doubted?: string | undefined;
	/**
	 * Open a machine no Workspace is on, without asking the person anything:
	 * true once it is open. A host whose master is up is open; one that asks
	 * for a Tailscale sign-in, or does not answer, is false, with nothing put
	 * in front of the person (`Runtime.openQuietly`).
	 */
	opensQuietly(machine: MachineId): Promise<boolean>;
	/** Every machine a Workspace is on right now, this one always among them. */
	workspaceMachines(): readonly MachineId[];
	/** The persisted set: one that names no machine was left out, and said, as the state was read (`model/stateRecord.ts`). */
	remembered(): readonly MachineId[];
	/** Take one machine out of the persisted set, and save. */
	forget(machine: MachineId): void;
	/** The sockets DevHub left while `machine` was not asked (`model/stateRecord.ts` `tmux.left`). */
	leftSockets(machine: MachineId): readonly string[];
	/** Nothing of DevHub's is on `socket` there any more: it is not looked at again. */
	socketEmptied(machine: MachineId, socket: string): void;
	/**
	 * One machine's sweep could not finish (`reason`), so what it would have
	 * closed is still running until that machine next connects: for the
	 * person, not only the log, and standing until a sweep of it finishes
	 * (`reason` undefined).
	 */
	postponed(machine: MachineId, reason: string | undefined): void;
	/**
	 * DevHub's sessions on one machine that this DevHub did not make and its
	 * model does not name (another Mac's DevHub on a shared host, or one from
	 * before owners that nothing here accounts for): left running, and said.
	 * Empty when there are none.
	 */
	strays(
		machine: MachineId,
		sessions: readonly MarkedSession[],
		personCommand: (args: readonly string[]) => string,
	): void;
}

/** How one machine's sweep ended. */
export type SweepOutcome =
	| { readonly kind: "swept"; readonly reaped: number }
	| { readonly kind: "postponed"; readonly reason: string };

export class SessionSweeper {
	readonly #world: SessionSweepWorld;
	readonly #pending = new Set<MachineId>();
	/** One sweep per machine at a time: two would race on the same kills. */
	readonly #running = new Map<MachineId, Promise<SweepOutcome>>();
	/** DevHub is going: what a sweep is still asking is not waited for. */
	readonly #cancel = new CancellationToken();

	constructor(world: SessionSweepWorld) {
		this.#world = world;
	}

	/** The machines a sweep could not finish with, for `devhub --metrics`. */
	get pending(): readonly MachineId[] {
		return [...this.#pending];
	}

	/**
	 * Every machine to ask: the persisted set and the machines in use now.
	 *
	 * The persisted set alone is not enough: a machine in use is asked though
	 * nothing has remembered it yet.
	 */
	machines(): readonly MachineId[] {
		return [
			...new Set([
				...this.#world.workspaceMachines(),
				...this.#world.remembered(),
			]),
		];
	}

	/**
	 * At startup: every machine, side by side — one a Workspace is on as it
	 * is, any other only if it opens quietly, and pending if it does not. One
	 * machine's failure is its own.
	 */
	async sweepAll(): Promise<void> {
		const inUse = new Set(this.#world.workspaceMachines());
		await Promise.all(
			this.machines().map((machine) =>
				inUse.has(machine) ? this.sweep(machine) : this.#sweepQuietly(machine),
			),
		);
	}

	/** `machine` is not swept in this run, and why; undefined: it is. */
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

	/** DevHub is going: sweeps in flight stop asking. */
	stop(): void {
		this.#cancel.cancel();
	}

	/**
	 * A machine started answering again.
	 *
	 * Only the ones a sweep is waiting on: every other machine is one DevHub
	 * has already finished with, and reconnecting to it is not news.
	 */
	machineCameBack(machine: MachineId): void {
		if (!this.#pending.has(machine)) return;
		void this.sweep(machine);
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
	 * End what is DevHub's on the sockets it left while `machine` was not
	 * asked: no Workspace was on it, so nothing there is anything's. Read again
	 * under the permit no session is made without: a socket gone back to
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
			// No tmux on that machine is no server on it, and therefore no
			// DevHub sessions: a clean answer, not an unreachable one.
			if (adapter.adapterAvailable) {
				const cancel = this.#cancel.child();
				await this.#endLeft(machine, adapter, cancel);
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
			// A GUI Agent's host files go with its Agent, by the same rule as its
			// session: kept while the model has the Agent, and only then. Read
			// after the sessions are gone, so no host is still writing into one.
			//
			// What is accounted for is read after the listing, not before: a
			// GUI Agent's launch makes its directory before its session, and is
			// accounted for by its launch from before that, so a directory the
			// listing found is one whose launch the accounting read after it
			// sees. Read first, a launch that began in between was taken for
			// an Agent nobody has, and its directory removed under the host
			// starting in it.
			const files = await this.#world.hostFilesFor(machine);
			const listed = await files.list();
			const { agents, whole } = this.#world.accounted();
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
			// Stopped on purpose (`stop`, DevHub going), and ended by that stop:
			// the cancellation itself, or the runtimes the shutdown lets go of
			// (`lifecycle.ts`). There is no next connection to
			// ask again at. Said, with what it ended on, but not as a machine that
			// failed. Any other failure after a stop is still the machine's.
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
			// Nothing left there and nothing here that uses it. Asking it again
			// on every launch for the rest of time would be DevHub keeping a
			// host it has finished with, and reopening a Workspace on it puts it
			// back in the set before there is anything to sweep.
			this.#world.forget(machine);
		}
		return { kind: "swept", reaped };
	}
}

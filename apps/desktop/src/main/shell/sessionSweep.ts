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
 * **A GUI Agent's host files** (`~/.devhub/agents-<profile>/<id>`, this profile's own) follow the same
 * rule: its stop or its ending removes them, and one whose Agent went while
 * no DevHub was there to see it is removed here, once its session is gone.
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

import { machineId, type MachineId } from "../../model/machineId.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import {
	CancellationToken,
	PortFailure,
	type MarkedSession,
	type OwnedSessionRecord,
	type StateNames,
} from "../terminal/ports.js";
import { runtimesLetGo } from "./lifecycle.js";
import { failureText, failureStack } from "../../model/failure.js";

/** As much of a machine's tmux adapter as a sweep uses. */
export interface SweepAdapter {
	/** False on a machine with no tmux: no server, so no sessions. */
	readonly adapterAvailable: boolean;
	/** This DevHub's owner id: the sessions it made carry it. */
	readonly owner: string;
	markedSessions(cancel?: CancellationToken): Promise<readonly MarkedSession[]>;
	/** Kills it only while it carries `owner`. */
	closeMarkedSession(
		record: OwnedSessionRecord,
		cancel?: CancellationToken,
	): Promise<void>;
	/** What a person types there to run `args` on DevHub's tmux server. */
	personCommand(args: readonly string[]): string;
	/** Gives a session from before owners this DevHub's. */
	adoptMarkedSession(
		record: OwnedSessionRecord,
		cancel?: CancellationToken,
	): Promise<void>;
}

/**
 * One machine's GUI Agent host directories (`hostCommand.ts`), by the id of
 * the Agent each belongs to.
 */
export interface AgentHostFiles {
	list(): Promise<readonly string[]>;
	remove(agentId: string): Promise<void>;
}

/** What the model still accounts for, read fresh for every sweep. */
export interface SweepAccounting extends StateNames {
	/**
	 * This run began from the last state saved. False: one not named here is not
	 * known to be gone, and nothing of it is closed or removed.
	 */
	readonly whole: boolean;
}

export interface SessionSweepWorld {
	/** One machine's adapter. Rejects when the machine cannot be reached. */
	adapterFor(machine: MachineId): Promise<SweepAdapter>;
	/** One machine's GUI Agent host directories. Rejects like `adapterFor`. */
	hostFilesFor(machine: MachineId): Promise<AgentHostFiles>;
	accounted(): SweepAccounting;
	/**
	 * Open a machine no Workspace is on, without asking the person anything:
	 * true once it is open. A host whose master is up is open; one that asks
	 * for a Tailscale sign-in, or does not answer, is false, with nothing put
	 * in front of the person (`Runtime.openQuietly`).
	 */
	opensQuietly(machine: MachineId): Promise<boolean>;
	/** Every machine a Workspace is on right now, this one always among them. */
	workspaceMachines(): readonly MachineId[];
	/** The persisted set, as it was written: strings, not yet machines. */
	remembered(): readonly MachineId[];
	/** Take one machine out of the persisted set, and save. */
	forget(machine: MachineId): void;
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

/**
 * What the sweep accounts for: every Workspace and Agent of the model, and
 * each Agent held out of the model because its snapshot's plain-text key
 * could not be moved into the secret store (`heldAgentIds`): its session and
 * host files are kept as they are.
 */
export function sweepAccounting(
	workspaces: Iterable<{
		readonly id: string;
		readonly agents: Iterable<{ readonly id: string }>;
	}>,
	held: Iterable<string>,
	whole: boolean,
): SweepAccounting {
	const ids = new Set<string>();
	const agents = new Set<string>(held);
	for (const workspace of workspaces) {
		ids.add(workspace.id);
		for (const agent of workspace.agents) agents.add(agent.id);
	}
	return { workspaces: ids, agents, whole };
}

/** How one machine's sweep ended. */
export type SweepOutcome =
	| { readonly kind: "swept"; readonly reaped: number }
	| { readonly kind: "postponed"; readonly reason: string };

/** Whether the model accounts for a session: its Workspace or its Agent. */
export function isAccounted(
	session: OwnedSessionRecord,
	accounted: SweepAccounting,
): boolean {
	switch (session.kind) {
		case "scratch":
			// The bootstrap anchor of a server an older build started
			// (`pty/tmux/legacySessions.ts`): nothing accounts for it.
			return false;
		case "workspace":
			return accounted.workspaces.has(session.workspaceId);
		case "agent":
			return accounted.agents.has(session.agentId);
		case "terminal":
			// A `tm-` session is an older build's: a Workspace's terminals are its
			// tree's (`docs/decisions/layout.md`), so nothing accounts for it.
			return false;
		// The server's, as Scratch is, and holds what is accounted for one
		// window at a time: never a session to close.
		case "pty-session":
			return true;
		case "pty":
			return accounted.agents.has(session.ptyId);
	}
}

/** What one sweep does with one machine's marked sessions. */
export interface SweepPlan {
	/** This DevHub's, and done: nothing in its model names them. */
	readonly close: readonly OwnedSessionRecord[];
	/** This DevHub's, not named, and not known to be done: left running. */
	readonly unsure: readonly OwnedSessionRecord[];
	/** From before owners, and named by this DevHub's model: made its own. */
	readonly adopt: readonly OwnedSessionRecord[];
	/** Not this DevHub's to close: left running, and said. */
	readonly strays: readonly MarkedSession[];
}

/**
 * What may be closed, decided without a tmux: a session is closed only when
 * it carries this DevHub's owner id (it made it) and its model no longer
 * names it (it is done), which it says only when it began whole
 * (`SweepAccounting.whole`). One another DevHub made — a second Mac on the same
 * host, another profile — is never closed whatever this model says; one from
 * before owners is this DevHub's when its model names it (adopted), and a
 * stray otherwise. Every kind is named in `isAccounted`: a new kind of
 * session is a compile error there, not one silently kept or killed.
 */
export function sweepPlan(
	sessions: readonly MarkedSession[],
	accounted: SweepAccounting,
	owner: string,
): SweepPlan {
	const close: OwnedSessionRecord[] = [];
	const unsure: OwnedSessionRecord[] = [];
	const adopt: OwnedSessionRecord[] = [];
	const strays: MarkedSession[] = [];
	for (const session of sessions) {
		const named = isAccounted(session.record, accounted);
		if (session.owner === owner) {
			if (!named) (accounted.whole ? close : unsure).push(session.record);
		} else if (session.owner === undefined && named) {
			adopt.push(session.record);
		} else if (!named) {
			strays.push(session);
		}
		// Another DevHub's session that this model names is an id clash
		// nobody can make (ids are UUIDs): it is left as it is.
	}
	return { close, unsure, adopt, strays };
}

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
		const machines = new Set<MachineId>(this.#world.workspaceMachines());
		for (const raw of this.#world.remembered()) {
			try {
				machines.add(machineId(raw));
			} catch (error: unknown) {
				// A name this build cannot read is not a reason to refuse the
				// state file, and not a machine either: say so once and go on.
				console.error(
					`[devhub] sweep: ${raw} in session_machines names no machine`,
					failureText(error),
				);
			}
		}
		return [...machines];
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

	#sweepQuietly(machine: MachineId): Promise<SweepOutcome> {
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
			for (const agentId of listed) {
				if (agents.has(agentId)) continue;
				if (!whole) {
					left += 1;
					continue;
				}
				await files.remove(agentId);
				removed += 1;
			}
		} catch (error: unknown) {
			const reason = failureText(error);
			// Stopped on purpose (`stop`, DevHub going), and ended by that stop:
			// the cancellation itself, or the runtimes the shutdown lets go of
			// (`lifecycle.ts`). There is no next connection to
			// ask again at. Said, with what it ended on, but not as a machine that
			// failed. Any other failure after a stop is still the machine's.
			if (
				this.#cancel.isCancelled &&
				(isCancellation(error) || runtimesLetGo())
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

/** Whether `failure`, or a cause of it, is a runtime operation cancelled. */
function isCancellation(failure: unknown): boolean {
	for (let at: unknown = failure, depth = 0; depth < 8; depth += 1) {
		if (at instanceof PortFailure && at.code === "cancelled") return true;
		if (!(at instanceof Error)) return false;
		at = at.cause;
	}
	return false;
}

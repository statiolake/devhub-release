/**
 * One call of `pane` or `term`: who asks, from where, and what they are
 * answered.
 */

import type { PageId } from "../../model/pageId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import {
	namesOfMachine,
	type MachineId,
	THIS_MACHINE,
	isThisMachine,
} from "../../model/machineId.js";
import {
	notThePersonsRefusal,
	type PersonGives,
	type PersonProof,
	provesPerson,
} from "../../model/personGives.js";
import type { AgentMeta } from "../../model/agentMeta.js";
import { Refusal } from "../../model/refusal.js";
import { machineName } from "../../model/machineName.js";
import type { AskingCommand } from "../cli/controlServer.js";
import type { PersonsAct } from "../questions/personsAct.js";
import type { TellAnswer } from "../cli/tell/ports.js";

/** Who asks: the person, an Agent, or a program DevHub did not start. */
export type PaneActor =
	| { readonly kind: "person" }
	| { readonly kind: "agent"; readonly agentId: AgentId }
	| { readonly kind: "external"; readonly label: string };

/** How an Agent came to run: new, or a past session gone on with. */
export type StartHow = "started" | "resumed";

export interface PaneCaller {
	readonly actor: PaneActor;
	/** The machine the asking command runs on, when it said. */
	readonly machine?: MachineId;
	/** The Workspace it runs in, when it runs in one. */
	readonly workspaceId?: WorkspaceId;
	/**
	 * The asking command's controlling terminal, on `machine`: the pane
	 * whose PTY's terminal it is, is `self`.
	 */
	readonly selfTty?: string;
	/**
	 * The folder the asking command ran in, on `machine`: a new terminal
	 * starts there unless `--cwd` says, and a relative `--cwd` is read
	 * against it.
	 */
	readonly cwd?: string;
	/** Text piped in, for a `-` in the words. */
	readonly stdin?: string;
	/**
	 * The asking command: what it waits for is withdrawn as it goes away, and
	 * it is told when that is the person's answer (`PanesWait`). Absent: the
	 * window's own, and DevHub's.
	 */
	readonly asker?: AskingCommand;
	/**
	 * What DevHub records on an Agent this caller starts in a new pane; throws
	 * the refusal of one that may start none this way (`cli/tell/starts.ts`).
	 * Absent: the window, whose Agents are the person's.
	 */
	readonly startRecord?: (how: StartHow) => AgentMeta;
	/** Whether a command's process is known to be the person's (`personHand`). */
	readonly proof?: PersonProof;
	/**
	 * The person's own hand in the window (a key, a `:` line, the
	 * Editor's window commands, a press on the tree's UI): a pane asked
	 * for in a locked tab is refused, where one asked for on another's
	 * behalf (an Agent, the CLI, an extension) is made in an ordinary tab;
	 * and a close its kind refuses is the person's intent, so it becomes
	 * the question (close anyway / cancel) where on another's behalf it is
	 * refused unless forced (`PaneService.closePanes`).
	 */
	readonly own?: boolean;
	/**
	 * What a question of the person's is asked of: their act that asked for
	 * this, taken as it came (`PaneService.run`); none for another's.
	 */
	readonly act?: PersonsAct;
}

export interface PaneAnswer extends TellAnswer {
	/**
	 * Whether `message` is what was asked for (`--help`, `pane list`, `pane
	 * asks`, `term capture`, what a `term wait` waited for, `term run`'s
	 * output or its tab), which a person's `:` line or key shows; else it
	 * only says that the change was made, which the person sees on screen,
	 * so it is said to a caller that cannot see (the CLI, an Agent) and to
	 * nobody else.
	 */
	readonly output: boolean;
	/**
	 * The person was asked and chose nothing (Escape, a click outside, the
	 * row that keeps things as they are): nothing was done, and that is
	 * their answer, not a failure. No caller reports it as one; one that
	 * cannot see the window (the CLI) says `message` to whoever ran it.
	 */
	readonly declined?: true;
}

/**
 * `caller` in a Workspace on `machine`: the person's terminal on an ssh host
 * is theirs on that host. In a Workspace of another machine what it asks is a
 * program's, which is asked about as any other's is: that it is them is the
 * host's word (`cli/tell/beyondHost.ts`). An Agent is asked about already.
 */
export function onMachine(caller: PaneCaller, machine: MachineId): PaneCaller {
	const from = caller.machine ?? THIS_MACHINE;
	if (caller.actor.kind !== "person" || isThisMachine(from) || machine === from)
		return caller;
	const { act: _act, selfTty: _selfTty, ...rest } = caller;
	return {
		...rest,
		// No `--as` label has a space, so none is this one.
		actor: {
			kind: "external",
			label: `${machineName(namesOfMachine(from))} のプログラム`,
		},
	};
}

/**
 * Whether this is the person themself, known rather than said: their hand in
 * the window, or a command in a terminal that only they have used. It is
 * what `PANE_GIVES` needs, and what leaves a terminal theirs alone
 * (`PaneOwners.usedByOthers`).
 */
export function personHand(caller: PaneCaller): boolean {
	return caller.own === true || provesPerson(caller.proof);
}

export function done(message: string, pane?: PageId): PaneAnswer {
	return {
		message,
		data: pane === undefined ? { ok: true } : { ok: true, pane },
		output: false,
	};
}

/** Throws unless the caller is known to be the person (`personHand`). */
export function refuseUnproven(gives: PersonGives, caller: PaneCaller): void {
	if (!personHand(caller))
		throw new Refusal(notThePersonsRefusal(gives, caller.proof));
}

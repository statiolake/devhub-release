/**
 * One call of `pane` or `term`: who asks, from where, and what they are
 * answered.
 */

import {
	type AgentId,
	type PaneId,
	type WorkspaceId,
} from "../../model/ids.js";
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

/** `external`: a program DevHub did not start. */
export type PaneActor =
	| { readonly kind: "person" }
	| { readonly kind: "agent"; readonly agentId: AgentId }
	| { readonly kind: "external"; readonly label: string };

/** New, or a past session gone on with. */
export type StartHow = "started" | "resumed";

export interface PaneCaller {
	readonly actor: PaneActor;
	/** When it said. */
	readonly machine?: MachineId;
	/** When it runs in one. */
	readonly workspaceId?: WorkspaceId;
	/** On `machine` (`main/cli/protocol.ts`). */
	readonly selfTty?: string;
	/**
	 * On `machine`: a new terminal starts there unless `--cwd` says, and a
	 * relative `--cwd` is read against it.
	 */
	readonly cwd?: string;
	/** For a `-` in the words. */
	readonly stdin?: string;
	/**
	 * What it waits for is withdrawn as it goes away, and it is told when that is
	 * the person's answer (`PanesWait`). Absent: the window's own, and DevHub's.
	 */
	readonly asker?: AskingCommand;
	/**
	 * What DevHub records on an Agent this caller starts in a new pane; throws
	 * the refusal of one that may start none this way (`cli/tell/starts.ts`).
	 * Absent: the window, whose Agents are the person's.
	 */
	readonly startRecord?: (how: StartHow) => AgentMeta;
	readonly proof?: PersonProof;
	/**
	 * The person's own hand in the window: a key, a `:` line, the Editor's window
	 * commands, a press on the tree's UI. What it asks for in a locked tab is
	 * refused, where another's lands in an ordinary one
	 * (`docs/panes.md`, "A locked tab, bound panes"), and a close
	 * its kind refuses becomes the question (`PaneService.closePanes`).
	 */
	readonly own?: boolean;
	/**
	 * Their act that asked for this, taken as it came (`PaneService.run`), which
	 * their question is asked of.
	 */
	readonly act?: PersonsAct;
}

/** One that did not say where it ran did. */
export const askedOn = (
	{ machine: from }: Pick<PaneCaller, "machine">,
	machine: MachineId,
): boolean => from === undefined || from === machine;

export interface PaneAnswer extends TellAnswer {
	/**
	 * Whether `message` is what was asked for, which a person's `:` line or key
	 * shows; else it only says that the change was made, which the person sees on
	 * screen, so it is said only to a caller that cannot see (the CLI, an Agent).
	 */
	readonly output: boolean;
	/**
	 * The person was asked and chose nothing (Escape, a click outside, the row
	 * that keeps things as they are): their answer, not a failure. One that
	 * cannot see the window (the CLI) says `message`.
	 */
	readonly declined?: true;
}

/**
 * The person's terminal on an ssh host is theirs on that host. In a Workspace
 * of another machine what it asks is a program's, which is asked about as any
 * other's is: that it is them is the host's word (`cli/tell/beyondHost.ts`).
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
 * The person themself, known rather than said: their hand in the window, or a
 * command in a terminal that only they have used (`PaneOwners.usedByOthers`).
 * What `PANE_GIVES` needs.
 */
export function personHand(caller: PaneCaller): boolean {
	return caller.own === true || provesPerson(caller.proof);
}

export function done(message: string, paneId?: PaneId): PaneAnswer {
	return {
		message,
		data: paneId === undefined ? { ok: true } : { ok: true, pane: paneId },
		output: false,
	};
}

/** Throws unless `personHand`. */
export function refuseUnproven(gives: PersonGives, caller: PaneCaller): void {
	if (!personHand(caller))
		throw new Refusal(notThePersonsRefusal(gives, caller.proof));
}

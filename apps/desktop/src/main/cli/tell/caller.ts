/**
 * Who asks: read from what a request carries, and named in an answer.
 */

import type { AskedFrom } from "../originOnRoad.js";
import type { AgentId, WorkspaceId } from "../../../model/ids.js";
import type { MachineId } from "../../../model/machineId.js";
import { type PersonProof, provesPerson } from "../../../model/personGives.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import { Refusal } from "../../../model/refusal.js";
import type { AskingCommand } from "../controlServer.js";

/** Where a caller asks from. */
type CallerPlace =
	| {
			/** The Agent it is; undefined: a terminal, or DevHub's own ssh. */
			readonly agentId: AgentId | undefined;
			/**
			 * The id of the Workspace it runs in, Scratch's like any other's.
			 * Undefined: an Agent DevHub no longer has, or DevHub's own ssh.
			 */
			readonly workspaceId: WorkspaceId | undefined;
			readonly paneless?: never;
	  }
	| {
			/**
			 * Not a DevHub pane: a process DevHub did not start (Claude Desktop, a
			 * script, a login shell), known only by the machine it asks from. It has
			 * no workspace and no agent, and is known by its `--as` label.
			 */
			readonly paneless: true;
			readonly agentId: undefined;
			readonly workspaceId: undefined;
	  };

/** Which Agent is asking, from its pane's `DEVHUB_ORIGIN`. */
export type TellCaller = CallerPlace & {
	readonly machine: MachineId;
	/** `--as NAME`: what an outside caller is called. */
	readonly label?: string;
	/**
	 * It names no Agent: whether its process is known to be the person's, in
	 * a terminal of DevHub's here that only they have used
	 * (`whoConnected.ts`). Read only where it matters (`callerDecides`).
	 */
	readonly proof?: PersonProof;
	/**
	 * It is DevHub's own ssh to this host that asks, as its process shows
	 * (`whoConnected.ts`): what the askpass answers without the person.
	 */
	readonly ownSsh?: string;
	/**
	 * It is `agentId` because that Agent opened the terminal it was typed
	 * in: a refusal says so, since the person may be the one typing.
	 */
	readonly opened?: true;
	/**
	 * The asking command. Its `gone` aborts when it goes away before its
	 * answer (interrupted, killed, its connection closed): what waits for it
	 * — a `browser ask` — is withdrawn. It is told what it waits for (`held`).
	 */
	readonly asker?: AskingCommand;
};

/** What an outside caller with no `--as` is called. */
export const OUTSIDE_LABEL = "external";

/**
 * Who is asking: the pane its `DEVHUB_ORIGIN` names (workspace, agent), on
 * `machine`, the one the request came from (`cli/hostRoads.ts`), which is
 * where the paths in the command are. Whether that machine may name that
 * pane is `cli/originOnRoad.ts`'s.
 */
export function tellCaller(from: AskedFrom, label?: string): TellCaller {
	const fromOrigin = parsePaneOrigin(from.origin);
	if (fromOrigin !== undefined) {
		// A DevHub pane is already somebody: its agent, or its terminal.
		if (label !== undefined)
			throw new Refusal(
				`--as は DevHub が起動していない呼び出し元のためのものです。ここは DevHub の中 (${fromOrigin.agentId === undefined ? "ターミナル" : `エージェント ${fromOrigin.agentId}`}) なので、--as を外して実行してください。`,
			);
		return { ...fromOrigin, machine: from.machine };
	}
	// Everybody else: a process DevHub did not start.
	return {
		machine: from.machine,
		agentId: undefined,
		workspaceId: undefined,
		paneless: true,
		...(label === undefined ? {} : { label }),
	};
}

/** Whether the caller is a pane of DevHub's or DevHub's own ssh, and not a process from outside. */
export function isOfDevhub(
	caller: TellCaller | undefined,
): caller is Exclude<TellCaller, { readonly paneless: true }> {
	return caller !== undefined && caller.paneless !== true;
}

/** Who `TellMemory` keeps a caller's reading under: its Agent, or its terminal. */
export function callerKey(caller: TellCaller | undefined): string {
	if (!isOfDevhub(caller))
		// One reader per label, wherever it runs: `--as reviewer-bot` twice is
		// the same reader, and every unlabelled outside caller shares one.
		return `outside:${caller?.label ?? OUTSIDE_LABEL}`;
	if (caller.agentId !== undefined) return `agent:${caller.agentId}`;
	return `pane:${caller.machine}:${caller.workspaceId ?? "none"}`;
}

/** What a refusal adds for the person typing in a terminal an Agent opened. */
export function openedTerminalNote(caller: TellCaller): string {
	return caller.opened === true
		? "このターミナルはエージェントが開いたものなので、ここで実行したものはそのエージェントの操作として扱います。マスターは、自分で開いたターミナルか DevHub のウインドウで行ってください。"
		: "";
}

/** What a caller is called that is a terminal and no Agent. */
export const NO_AGENT = "エージェントでないターミナル";

/** What a question about a secret calls an asker that is no Agent. */
export function noAgentName(caller: TellCaller | undefined): string {
	const name =
		caller === undefined || provesPerson(caller.proof)
			? NO_AGENT
			: "エージェントのものか確かめられない呼び出し元";
	return caller?.label === undefined ? name : `${name} (${caller.label})`;
}

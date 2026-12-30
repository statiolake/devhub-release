import type { AskedFrom } from "../originOnRoad.js";
import type { AgentId, WorkspaceId } from "../../../model/ids.js";
import type { MachineId } from "../../../model/machineId.js";
import { type PersonProof, provesPerson } from "../../../model/personGives.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import { Refusal } from "../../../model/refusal.js";
import type { AskingCommand } from "../controlServer.js";

/** Whom `--as` is for. */
export const NOT_STARTED_BY_DEVHUB = "DevHub が起動していない呼び出し元";

type CallerPlace =
	| {
			/** The Agent it is; undefined: a terminal, or DevHub's own ssh. */
			readonly agentId: AgentId | undefined;
			/** Undefined: an Agent DevHub no longer has, or DevHub's own ssh. */
			readonly workspaceId: WorkspaceId | undefined;
			readonly paneless?: never;
	  }
	| {
			/**
			 * Not a DevHub pane: a process DevHub did not start (Claude Desktop, a
			 * script, a login shell), known only by the machine it asks from and its
			 * `--as` label.
			 */
			readonly paneless: true;
			readonly agentId: undefined;
			readonly workspaceId: undefined;
	  };

/** Who asks. What it says of itself is its pane's `DEVHUB_ORIGIN`. */
export type TellCaller = CallerPlace & {
	readonly machine: MachineId;
	readonly label?: string;
	/**
	 * It names no Agent: whether its process is known to be the person's, in a
	 * terminal of DevHub's here that only they have used (`whoConnected.ts`). Read
	 * only where it matters (`callerDecides`).
	 */
	readonly proof?: PersonProof;
	/**
	 * It is DevHub's own ssh to this host that asks, as its process shows
	 * (`whoConnected.ts`): what the askpass answers without the person.
	 */
	readonly ownSsh?: string;
	/**
	 * It is `agentId` because that Agent opened the terminal it was typed in: a
	 * refusal says so, since the person may be the one typing.
	 */
	readonly opened?: true;
	readonly asker?: AskingCommand;
};

export const OUTSIDE_LABEL = "external";

/**
 * From what the request says of itself. Whether that machine may name that pane
 * is `cli/originOnRoad.ts`'s.
 */
export function tellCaller(from: AskedFrom, label?: string): TellCaller {
	const fromOrigin = parsePaneOrigin(from.origin);
	if (fromOrigin !== undefined) {
		// A DevHub pane is already somebody: its agent, or its terminal.
		if (label !== undefined)
			throw new Refusal(
				`--as は ${NOT_STARTED_BY_DEVHUB}のためのものです。ここは DevHub の中 (${fromOrigin.agentId === undefined ? "ターミナル" : `エージェント ${fromOrigin.agentId}`}) なので、--as を外して実行してください。`,
			);
		return { ...fromOrigin, machine: from.machine };
	}
	return {
		machine: from.machine,
		agentId: undefined,
		workspaceId: undefined,
		paneless: true,
		...(label === undefined ? {} : { label }),
	};
}

/** A pane of DevHub's or DevHub's own ssh, and not a process from outside. */
export function isOfDevhub(
	caller: TellCaller | undefined,
): caller is Exclude<TellCaller, { readonly paneless: true }> {
	return caller !== undefined && caller.paneless !== true;
}

/** Who `TellMemory` keeps a caller's reading under. */
export function callerKey(caller: TellCaller | undefined): string {
	if (!isOfDevhub(caller))
		// One reader per label, wherever it runs: every unlabelled outside caller
		// shares one.
		return `outside:${caller?.label ?? OUTSIDE_LABEL}`;
	if (caller.agentId !== undefined) return `agent:${caller.agentId}`;
	return `pane:${caller.machine}:${caller.workspaceId ?? "none"}`;
}

export function openedTerminalNote(caller: TellCaller): string {
	return caller.opened === true
		? "このターミナルはエージェントが開いたものなので、ここで実行したものはそのエージェントの操作として扱います。マスターは、自分で開いたターミナルか DevHub のウインドウで行ってください。"
		: "";
}

/** What a caller known to be the person's terminal is called. */
export const NO_AGENT = "エージェントでないターミナル";

/** What a question about a secret calls an asker that names no Agent. */
export function noAgentName(caller: TellCaller | undefined): string {
	const name =
		caller === undefined || provesPerson(caller.proof)
			? NO_AGENT
			: "エージェントのものか確かめられない呼び出し元";
	return caller?.label === undefined ? name : `${name} (${caller.label})`;
}

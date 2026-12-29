/**
 * Who runs the `devhub` that connected to the control socket, as this
 * machine tells it, and who a `devhub --tell` is taken for
 * (`docs/decisions/secrets.md`, records 17 and 19).
 *
 * `DEVHUB_ORIGIN` names the caller, and any process can drop or change it.
 * What an Agent may do is the person's grants, so where that is decided
 * (`callerDecides`, `tell/mayRun.ts`) the caller is read from the kernel as
 * well: the process that connected (`readPeer`, as for a socket of DevHub's
 * SSH agent), looked for among the processes of this machine's PTYs. A
 * process started in an Agent's PTY, or in a terminal an Agent opened, is
 * that Agent's, whatever its environment says and whatever session it is in.
 * One that DevHub's own ssh started is that ssh's, for the host it goes to
 * (record 26): ssh's askpass, which is answered as such and as nobody else.
 *
 * A process found in none of those PTYs, and one on a host, whose `devhub`
 * comes by that host's own road (`hostRoads.ts`), is who it says it is, of
 * that machine. One that names no Agent is not known to be
 * the person either (`TellCaller.proof`): what gives a permission or answers
 * for them (`model/personGives.ts`) is not taken from it.
 */

import {
	agentIdWritten,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { Socket } from "node:net";

import { readPeer } from "../secrets/ssh/sshPeer.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import type { TellCaller } from "./tell/caller.js";
import { Refusal } from "../../model/refusal.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { OwnSshProcesses } from "../terminal/ownSsh.js";
import { isTerminal } from "../pty/ptyServer.js";
import type { PaneRights } from "../pane/paneRights.js";

/** Where on this machine the process that connected was started. */
export type Connected =
	/** In the Agent's PTY, or (`opened`) in a terminal it opened. */
	| {
			readonly kind: "agent";
			readonly agentId: AgentId;
			readonly opened?: true;
	  }
	/** In a terminal of DevHub's that no Agent opened; `others`: another than the person used it. */
	| { readonly kind: "terminal"; readonly others?: true }
	/** By DevHub's own ssh to `host` (its askpass, or what the person's `~/.ssh/config` has it run). */
	| { readonly kind: "own-ssh"; readonly host: string }
	/** In none of DevHub's PTYs here, as far as the process tree shows. */
	| { readonly kind: "elsewhere" }
	/** It could not be read: why, as a sentence. */
	| { readonly kind: "unknown"; readonly reason: string };

export interface ConnectedPorts {
	/** The `devhub` command on this machine. */
	readonly devhub: string;
	/** This machine's PTYs now. */
	ptys(): Promise<readonly Pick<PtyInfo, "id" | "kind" | "pid">[]>;
	/** DevHub's own ssh processes now (`OwnSshProcesses.now`). */
	readonly ownSsh: OwnSshProcesses["now"];
	/** The Agent of DevHub's now that opened terminal `pty`, if one did. */
	readonly openedBy: PaneRights["openedBy"];
	/** Whether anyone but the person ran a command in terminal `pty` or typed into it. */
	readonly usedByOthers: PaneRights["usedByOthers"];
	/** `readPeer`; tests give their own. */
	readonly peer?: typeof readPeer;
}

/** Where the process at the other end of `socket` was started. */
export async function whoConnected(
	socket: Socket,
	ports: ConnectedPorts,
): Promise<Connected> {
	const places = new Map<number, Connected>();
	const answer = await (ports.peer ?? readPeer)(
		ports.devhub,
		socket,
		async () => {
			for (const pty of await ports.ptys()) {
				const { pid } = pty;
				if (pid !== undefined) places.set(pid, placeOf(pty, ports));
			}
			for (const { pid, host } of ports.ownSsh())
				places.set(pid, { kind: "own-ssh", host });
			return places.size === 0
				? {
						kind: "none",
						reason: "このマシンで動いている PTY も DevHub の ssh もない",
					}
				: { kind: "pids", pids: [...places.keys()] };
		},
	);
	switch (answer.kind) {
		case "within":
			return places.get(answer.root) ?? { kind: "elsewhere" };
		case "outside":
			return { kind: "elsewhere" };
		case "unknown":
			return answer;
	}
}

function placeOf(
	pty: Pick<PtyInfo, "id" | "kind">,
	ports: ConnectedPorts,
): Connected {
	if (!isTerminal(pty)) {
		const own = agentIdWritten(pty.id);
		return own === undefined
			? {
					kind: "unknown",
					reason: `PTY ${JSON.stringify(pty.id)} がどのエージェントのものか読めない`,
				}
			: { kind: "agent", agentId: own };
	}
	const agentId = ports.openedBy(pty.id);
	if (agentId !== undefined) return { kind: "agent", agentId, opened: true };
	return ports.usedByOthers(pty.id)
		? { kind: "terminal", others: true }
		: { kind: "terminal" };
}

/** Why a caller that names no Agent is not known to be the person (`PersonProof`). */
const NOT_KNOWN = {
	others:
		"このターミナルは、マスターのほかにエージェントやほかのプログラムが、コマンドを動かしたか文字を送ったものなので、ここで実行したものがマスターのものだと DevHub は確かめられません",
	elsewhere:
		"この devhub は、DevHub がこのマシンで開いているターミナルの中で動いていません (ほかのターミナルアプリ、切り離したプロセス、ホストやコンテナの中など)",
} as const;

/**
 * Who `claimed` (what the environment says) is taken for, now that
 * `connected` is known: the Agent it was started by, whatever it says; else
 * who it says it is, with whether it is known to be the person. A caller
 * that names no Agent and could not be checked is refused, since it may be
 * one.
 */
export function settledCaller(
	claimed: TellCaller,
	connected: Connected,
	workspaceOf: (agentId: AgentId) => WorkspaceId | undefined,
): TellCaller {
	switch (connected.kind) {
		case "terminal":
			if (claimed.agentId !== undefined) return claimed;
			return {
				...claimed,
				proof:
					connected.others === true
						? { kind: "none", reason: NOT_KNOWN.others }
						: { kind: "terminal" },
			};
		case "own-ssh":
			return {
				machine: THIS_MACHINE,
				agentId: undefined,
				workspaceId: undefined,
				ownSsh: connected.host,
				proof: { kind: "none", reason: NOT_KNOWN.elsewhere },
				...(claimed.asker === undefined ? {} : { asker: claimed.asker }),
			};
		case "elsewhere":
			return claimed.agentId === undefined
				? { ...claimed, proof: { kind: "none", reason: NOT_KNOWN.elsewhere } }
				: claimed;
		case "unknown":
			if (claimed.agentId !== undefined) return claimed;
			throw new Refusal(
				`この devhub を実行したのがエージェントかどうかを DevHub が確かめられなかったので、何もしていません (${connected.reason})。もう一度実行してください。続くなら、マスターは DevHub のウインドウで同じことをしてください。`,
			);
		case "agent": {
			const opened = connected.opened === true ? { opened: true as const } : {};
			if (claimed.agentId === connected.agentId)
				return { ...claimed, ...opened };
			const workspaceId = claimed.workspaceId ?? workspaceOf(connected.agentId);
			// Another's `--as` label is not this Agent's.
			return {
				machine: THIS_MACHINE,
				agentId: connected.agentId,
				workspaceId,
				...(claimed.asker === undefined ? {} : { asker: claimed.asker }),
				...opened,
			};
		}
	}
}

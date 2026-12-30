/**
 * Who runs the `devhub` that connected to the control socket, as this machine
 * tells it, and who a `devhub --tell` is taken for
 * (`docs/decisions/secrets.md`, records 17, 19 and 26).
 *
 * `DEVHUB_ORIGIN` names the caller, and any process can drop or change it.
 * Where who asks decides (`callerDecides`, `tell/mayRun.ts`), the caller is
 * read from the kernel as well: the process that connected (`readPeer`), looked
 * for among the processes of this machine's PTYs and of DevHub's own ssh.
 *
 * A process found in none of them, and one on a host, whose `devhub` comes by
 * that host's own road (`hostRoads.ts`), is who it says it is, of that machine.
 * One that names no Agent is not known to be the person either
 * (`TellCaller.proof`): what gives a permission or answers for them
 * (`model/personGives.ts`) is not taken from it.
 */

import {
	type AgentId,
	type PageId,
	type PtyId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { Socket } from "node:net";

import { readPeer } from "../secrets/ssh/sshPeer.js";
import { agentOfPty, type PtyInfo } from "../pty/ptyServer.js";
import type { TellCaller } from "./tell/caller.js";
import { Refusal } from "../../model/refusal.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { OwnSshProcesses } from "../terminal/ownSsh.js";
import type { PaneRights } from "../pane/paneRights.js";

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
	readonly devhub: string;
	ptys(): Promise<readonly Pick<PtyInfo, "id" | "owner" | "pid">[]>;
	readonly ownSsh: OwnSshProcesses["now"];
	/** Undefined: no page shows it. */
	pageOfPty(ptyId: PtyId): PageId | undefined;
	readonly openedBy: PaneRights["openedBy"];
	readonly usedByOthers: PaneRights["usedByOthers"];
	/** Tests give their own. */
	readonly peer?: typeof readPeer;
}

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
	pty: Pick<PtyInfo, "id" | "owner">,
	ports: ConnectedPorts,
): Connected {
	const own = agentOfPty(pty);
	if (own !== undefined) return { kind: "agent", agentId: own };
	const pageId = ports.pageOfPty(pty.id);
	const agentId = pageId && ports.openedBy(pageId);
	if (agentId !== undefined) return { kind: "agent", agentId, opened: true };
	// Of one no page shows, who has used it is not known.
	return pageId === undefined || ports.usedByOthers(pageId)
		? { kind: "terminal", others: true }
		: { kind: "terminal" };
}

const NOT_KNOWN = {
	others:
		"このターミナルは、マスターのほかにエージェントやほかのプログラムが、コマンドを動かしたか文字を送ったものなので、ここで実行したものがマスターのものだと DevHub は確かめられません",
	elsewhere:
		"この devhub は、DevHub がこのマシンで開いているターミナルの中で動いていません (ほかのターミナルアプリ、切り離したプロセス、ホストやコンテナの中など)",
} as const;

/**
 * `claimed` is what the environment says. The Agent the process was started by,
 * whatever it says; else who it says it is, with whether it is known to be the
 * person. A caller that names no Agent and could not be checked is refused,
 * since it may be one.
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

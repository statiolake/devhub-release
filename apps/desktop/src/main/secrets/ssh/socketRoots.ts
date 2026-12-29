/**
 * Whose a socket of DevHub's SSH agent is to use
 * (`docs/decisions/secrets.md`, records 11 and 26): the processes a peer must
 * be one of, or descend from (`sshPeer.ts`). DevHub's own is for the ssh
 * processes it runs to that host; an Agent's, for what started in its PTY.
 */

import type { PtyId } from "../../../model/ptyId.js";
import type { AgentOwner } from "./sshAgent.js";
import type { PeerRoots } from "./sshPeer.js";
import type { OwnSsh } from "../../terminal/ownSsh.js";
import { programPid } from "../../pty/ptyServer.js";

/** What runs now, of what the answer is read from. */
export interface RunningNow {
	/** DevHub's own ssh processes (`terminal/ownSsh.ts`). */
	readonly ssh?: readonly OwnSsh[];
	/** The PTYs on this machine, each by its Agent's id where it is one's. */
	readonly ptys?: readonly {
		readonly id: PtyId;
		readonly pid: number;
		/** How its program ended, once it has. */
		readonly exited?: unknown;
	}[];
}

export function socketRoots(
	owner: AgentOwner,
	{ ssh = [], ptys = [] }: RunningNow,
): PeerRoots {
	if (owner.kind === "devhub") {
		const pids = ssh
			.filter(({ host }) => host === owner.host)
			.map(({ pid }) => pid);
		return pids.length > 0
			? { kind: "pids", pids }
			: {
					kind: "none",
					reason: "DevHub が始めた、そのホストへの ssh が動いていない",
				};
	}
	const pty = ptys.find((one) => one.id === owner.agentId);
	if (pty === undefined)
		return { kind: "none", reason: "そのエージェントの PTY が動いていない" };
	const pid = programPid(pty);
	return pid !== undefined
		? { kind: "pids", pids: [pid] }
		: {
				kind: "none",
				reason: "そのエージェントの PTY のプログラムが終わっている",
			};
}

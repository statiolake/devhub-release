/**
 * The processes a socket of DevHub's SSH agent is for: a peer must be one of
 * them, or descend from one (`docs/decisions/secrets.md`, records 11 and 26).
 */

import type { AgentOwner } from "./sshAgent.js";
import type { PeerRoots } from "./sshPeer.js";
import type { OwnSsh } from "../../terminal/ownSsh.js";
import { agentOfPty, type PtyInfo } from "../../pty/ptyServer.js";

export interface RunningNow {
	readonly ssh?: readonly OwnSsh[];
	readonly ptys?: readonly Pick<PtyInfo, "owner" | "pid">[];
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
	const pty = ptys.find((one) => agentOfPty(one) === owner.agentId);
	if (pty === undefined)
		return { kind: "none", reason: "そのエージェントの PTY が動いていない" };
	const { pid } = pty;
	return pid !== undefined
		? { kind: "pids", pids: [pid] }
		: {
				kind: "none",
				reason: "そのエージェントの PTY のプログラムが終わっている",
			};
}

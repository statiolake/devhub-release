/**
 * How a turn the router carries itself stands, read off its sends' receipts
 * and the router as it is listed: at it, done, its session gone, its words
 * lost on the way, or silent on them. What is done about it is the pool's
 * (`forks.ts`).
 */

import type { Reason } from "../../model/refusal.js";
import { silentTooLong, type NetworkRead } from "../../model/memberState.js";
import { agentAtTurn } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import { beingClosed } from "../../model/close.js";

/**
 * One send of a turn the router carries: on its way, taken by its CLI at a
 * receipt (`written`; none for a terminal's), or never (`why`).
 */
export interface RouterReceipt {
	/** When it was handed to the router. */
	readonly at: number;
	taken?: boolean;
	written?: number;
	reason?: Reason;
}

/** How a turn the router carries stands (`routerTurnNow`); undefined: it is at it, or not known yet. */
export type RouterTurnNow =
	/** Its router is not the router now, or went; `taken`: every word was taken first. */
	| { readonly how: "gone"; readonly taken: boolean }
	| { readonly how: "done" }
	/** Words of it were never taken. */
	| { readonly how: "lost"; readonly reason: Reason | undefined }
	/** The router has been silent on its words for `ms`. */
	| { readonly how: "silent"; readonly ms: number };

/**
 * A turn the router carries, read off the router as it stands (`agent`,
 * undefined: not listed): over when the router it went to is not the router
 * now (`replaced`), or went (listed during it, and not now, or stopping);
 * when words of it were never taken; when every send was taken, the router's
 * facts reached the last receipt and it is neither at a turn nor still
 * sending; when DevHub's words have waited for it too long (`silentTooLong`) —
 * or, never listed, since the turn began. The two failures are watched
 * whatever the mode, while the network is there.
 */
export function routerTurnNow(
	{
		sends,
		listed,
		startedAt,
	}: {
		readonly sends: readonly RouterReceipt[];
		/** The router was listed during the turn. */
		readonly listed: boolean;
		readonly startedAt: number;
	},
	agent: Agent | undefined,
	replaced: boolean,
	network: NetworkRead,
	now: number,
): RouterTurnNow | undefined {
	const lost = sends.find((one) => one.taken === false);
	// Not listed: gone once it was during the turn, or its words came
	// back untaken — not while it is still launching.
	const gone =
		replaced ||
		(agent === undefined && (listed || lost !== undefined)) ||
		(agent !== undefined && beingClosed(agent));
	if (gone)
		return { how: "gone", taken: sends.every((one) => one.taken === true) };
	const receipt = Math.max(0, ...sends.map((one) => one.written ?? 0));
	if (
		agent !== undefined &&
		sends.every((one) => one.taken === true) &&
		(agent.reading.injection.written ?? 0) >= receipt &&
		!agentAtTurn(agent.workStatus) &&
		!agent.sending
	)
		return { how: "done" };
	if (network.away) return undefined;
	if (lost !== undefined) return { how: "lost", reason: lost.reason };
	// Words not taken (their receipt not back, or the router's facts not
	// at it) too long after they were handed over, whatever the
	// router's status (`error` and `unknown` included: its silence is not
	// read then); or a router listed and silent on them as long. Each turn
	// has that long of its own: a router silent since before it began (on
	// the turn before, told again in this one) is waited for afresh.
	const untaken = sends
		.filter(
			(one) =>
				one.taken !== true ||
				(agent?.reading.injection.written ?? 0) < (one.written ?? 0),
		)
		.map((one) => one.at);
	const silent =
		agent === undefined ? startedAt : agent.reading.injection.silentSince;
	const waits = [...untaken, ...(silent === undefined ? [] : [silent])];
	const since = silentTooLong(
		waits.length === 0 ? undefined : Math.max(startedAt, Math.min(...waits)),
		network,
		now,
	);
	return since === undefined ? undefined : { how: "silent", ms: now - since };
}

/**
 * How a turn the router carries itself stands, read off its sends' receipts
 * and the router as it is listed: at it, done, its session gone, its words
 * lost on the way, or silent on them. What is done about it is the pool's
 * (`forks.ts`).
 */

import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { Reason } from "../../model/refusal.js";
import { silentTooLong, type NetworkRead } from "../../model/memberState.js";
import { readBack } from "../../model/agentReading.js";
import { agentAtTurn } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import { beingClosed } from "../../model/close.js";

/** One send of a turn the router carries: on its way until its `outcome` is known. */
export interface RouterReceipt {
	/** When it was handed to the router. */
	readonly at: number;
	outcome?: WordsOutcome;
	/** Why, of one that failed. */
	reason?: Reason;
}

/** Nothing of it is waited for to go out: written, or taken back by the person. */
const arrived = ({ outcome }: RouterReceipt): boolean =>
	outcome !== undefined && outcome.kind !== "failed";

/** What was written of it is in what the router (`agent`) is read as. */
const isRead = (
	{ outcome }: RouterReceipt,
	agent: Agent | undefined,
): boolean =>
	outcome?.kind !== "written" ||
	readBack(agent?.reading.injection.written, outcome.written);

/** How a turn the router carries stands (`routerTurnNow`); undefined: it is at it, or not known yet. */
export type RouterTurnNow =
	/** Its router is not the router now, or went; `taken`: every word was taken first. */
	| { readonly how: "gone"; readonly taken: boolean }
	| { readonly how: "done" }
	/** Words of it were never taken. */
	| { readonly how: "lost"; readonly reason: Reason | undefined }
	/** The router has been silent on its words for `ms`. */
	| { readonly how: "silent"; readonly ms: number };

/** What a turn of the router's is read by, while it runs. */
export interface RouterTurnFacts {
	readonly sends: readonly RouterReceipt[];
	/** The router was listed during the turn. */
	readonly listed: boolean;
	readonly startedAt: number;
}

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
	{ sends, listed, startedAt }: RouterTurnFacts,
	agent: Agent | undefined,
	replaced: boolean,
	network: NetworkRead,
	now: number,
): RouterTurnNow | undefined {
	const lost = sends.find((one) => one.outcome?.kind === "failed");
	// Not listed: gone once it was during the turn, or its words came
	// back untaken — not while it is still launching.
	const gone =
		replaced ||
		(agent === undefined && (listed || lost !== undefined)) ||
		(agent !== undefined && beingClosed(agent));
	if (gone) return { how: "gone", taken: sends.every(arrived) };
	if (
		agent !== undefined &&
		sends.every((one) => arrived(one) && isRead(one, agent)) &&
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
		.filter((one) => !arrived(one) || !isRead(one, agent))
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

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { type SyncTrouble, conditionOn } from "../../model/condition.js";
import { controllingIssue } from "../../model/cardTree.js";
import { taskMark } from "../../model/orchestrationIds.js";
import {
	type GitHubItemId,
	type KnownItem,
	itemId,
	itemOfId,
} from "../../model/github.js";
import { reasonOf } from "../../model/failure.js";
import {
	pairKey,
	planDependencySync,
	type IssuePair,
} from "../../model/issueDependencies.js";
import { refWords, taskRef, type PlanEdge } from "../../model/plan.js";
import {
	conditionOf,
	type NotRead,
	type Finding,
	type Row,
} from "../../model/row.js";
import { NetworkWatch } from "./networkWatch.js";
import { DEVHUB_SUBJECT } from "../../model/subject.js";
import type { TaskStore } from "./taskStore.js";
import { OrchestratorModeControl } from "./mode.js";
import { injected } from "../../model/injectedTexts.js";
import type { Reason } from "../../model/refusal.js";
import { because } from "../../model/notice.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import type { TaskCards } from "./taskCards.js";
import type { OwnFailures } from "./ownFailures.js";
import type { Ledger } from "./ledger.js";
import type { LeaderLines } from "./leaderLines.js";
import type { ModeSwitch } from "./modeSwitch.js";
import { HOUR_MS } from "../../model/clock.js";
import type { BlockedByWrite } from "./githubWrites.js";

/** The marks of the `dependency_sync` row of GitHub refusing the blockers' field. */

/** The most "blocked by" changes one sync writes to GitHub; the rest wait. */
export const SYNC_WRITES = 10;

/** A change GitHub refused is tried again after this. */
export const SYNC_RETRY_MS = HOUR_MS;

/** The longest the readings of an Issue we wrote are set aside, waiting for the write to show. */
export const WRITE_SETTLE_MS = 30 * 60_000;

/** A "blocked by" the sync writes to GitHub, or takes off there. */
interface SyncWrite extends Pick<BlockedByWrite, "kind"> {
	readonly pair: IssuePair;
}

export interface DependencySyncPorts extends Pick<OrchestratorLoop, "now"> {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"blockedByProblem" | "writeBlockedBy" | "log" | "invariant"
	>;
	readonly store: Pick<
		TaskStore,
		| "editEdges"
		| "edges"
		| "issueDependencies"
		| "plan"
		| "setIssueDependencies"
		| "tasks"
		| "transaction"
	>;
	readonly network: NetworkWatch;
	readonly mode: OrchestratorModeControl;
	readonly modes: Pick<ModeSwitch, "holds">;
	readonly cards: Pick<TaskCards, "ready">;
	readonly ownFailures: OwnFailures;
	readonly ledger: Pick<Ledger, "reconcile">;
	readonly lines: Pick<LeaderLines, "say">;
}

/** The plan's task dependencies and GitHub's "blocked by" kept as one graph. */
export class DependencySync {
	constructor(private readonly ports: DependencySyncPorts) {}

	/**
	 * Blocked Issues we wrote, not judged until a reading of theirs shows
	 * the write (each blocker present after an add, absent after a removal),
	 * for at most `WRITE_SETTLE_MS`: an answer read before the write landed must
	 * not read as GitHub having changed it back.
	 */
	readonly #settling = new Map<
		GitHubItemId,
		{ readonly expect: Map<GitHubItemId, boolean>; until: number }
	>();

	/** A write to GitHub is out: no second one meanwhile. */
	#syncWriting = false;

	/** The refused writes said and standing, by `refusedKey`. */
	readonly #refusedSaid = new Map<string, IssuePair>();

	/** A pair GitHub refused, not tried again before then (epoch ms). */
	readonly #syncRefused = new Map<string, number>();

	/**
	 * The plan's task dependencies and GitHub's "blocked by" kept as one
	 * graph (`model/issueDependencies.ts`): what GitHub has that DevHub does
	 * not is put in the plan between explicitly linked tasks. Untracked
	 * blockers are reported to the leader. Plan dependencies are written
	 * to GitHub; a removal crosses only
	 * a pair once on both sides. The plan's side is one store transaction
	 * (one telling, as `task deps set`); GitHub's one request, at most
	 * `SYNC_WRITES` changes. A pair that would close a cycle, or that GitHub
	 * refused, is told to the main leader once and left (a refused one tried
	 * again after `SYNC_RETRY_MS`); never an escalation. What it tells is
	 * the ledger's: a `dependency_sync` row about the blocked Issue per thing
	 * it could not take in, while it still cannot (read at each sync); a
	 * `sync_refused` row about the blocked Issue per pair GitHub refused,
	 * while the pair still waits to be written.
	 */
	sync(items: readonly KnownItem[] | undefined): void {
		const refused = this.ports.host.blockedByProblem();
		const said: Finding[] =
			refused === undefined
				? []
				: [syncCondition({ kind: "refused" }, refused)];
		// Not read: only the field's problem is known.
		if (items === undefined) {
			this.#sayOfSync(
				said,
				(one) => one.kind === "dependency_sync" && one.marks.kind !== "refused",
			);
			return;
		}
		const store = this.ports.store;
		const open = store.tasks();
		const facts = new Map<GitHubItemId, KnownItem>();
		for (const one of items) {
			facts.set(itemId(one), one);
		}
		const github = new Map<GitHubItemId, NonNullable<KnownItem["blockedBy"]>>();
		for (const [key, one] of facts)
			if (one.kind === "issue" && one.blockedBy !== undefined)
				github.set(key, one.blockedBy);
		const settling = new Set<GitHubItemId>();
		for (const [key, one] of this.#settling) {
			const blockers = github.get(key);
			if (blockers === undefined) {
				settling.add(key);
				continue;
			}
			const shown = [...one.expect].every(
				([blocker, present]) =>
					blockers.some((each) => itemId(each) === blocker) === present,
			);
			if (shown || one.until <= this.ports.now()) this.#settling.delete(key);
			else settling.add(key);
		}
		const plan = planDependencySync({
			tasks: open,
			edges: store.edges(),
			github,
			synced: store.issueDependencies(),
			settling,
		});
		// An open task's Issue given without its blockers in full, or waiting for
		// a write of ours to show, was not judged: what stands of it stays. One
		// not given at all is blocked by nothing.
		const linked = new Set(open.flatMap((one) => controllingIssue(one) ?? []));
		const unjudged = (blocked: GitHubItemId) =>
			linked.has(blocked) &&
			(settling.has(blocked) ||
				(facts.get(blocked)?.kind === "issue" && !github.has(blocked)));
		const now = this.ports.now();
		// Off: a write to GitHub is something DevHub does, held but for a
		// pinned task's pairs (it goes as in full). The pair stays to write,
		// level: the first sync after the turn-on writes it.
		const acting = (pair: IssuePair) =>
			this.ports.mode.mode !== "off" ||
			open.some(
				(one) =>
					(controllingIssue(one) === pair.blocked ||
						controllingIssue(one) === pair.blocker) &&
					!this.ports.modes.holds(one),
			);
		const writes = [
			...plan.writeAdd.map((pair) => ({ kind: "add" as const, pair })),
			...plan.writeRemove.map((pair) => ({ kind: "remove" as const, pair })),
		].filter(
			({ pair }) =>
				acting(pair) && (this.#syncRefused.get(pairKey(pair)) ?? 0) <= now,
		);
		const sendable =
			this.#syncWriting || this.ports.network.away
				? []
				: writes
						.flatMap(({ kind, pair }) => {
							const blocked = itemOfId(pair.blocked);
							const blocker = itemOfId(pair.blocker);
							return blocked === undefined || blocker === undefined
								? []
								: [{ kind, pair, write: { kind, blocked, blocker } }];
						})
						.slice(0, SYNC_WRITES);
		// The provenance as it stands until GitHub says a write went: an add
		// not written is not on both sides; a removal not written still is.
		const unwrittenAdds = new Set(plan.writeAdd.map(pairKey));
		const unwrittenRemoves = plan.writeRemove;
		const synced: IssuePair[] = [
			...plan.synced.filter((one) => !unwrittenAdds.has(pairKey(one))),
			...unwrittenRemoves,
		];
		const issueOf = (ref: PlanEdge["to"]) => {
			const task = open.find((one) => taskRef(one.id) === ref);
			return task === undefined ? undefined : controllingIssue(task);
		};
		const dropped = new Set<string>();
		for (const untracked of plan.untrackedBlockers) {
			const { blocker, before } = untracked;
			const after = String(before);
			said.push(
				syncCondition(
					untracked,
					`未追跡の Issue ${blocker} が ${taskMark(before)} をブロックしています。task new --title "<題>" --before ${after} --issue ${blocker} で追跡してください`,
					issueOf(taskRef(before)),
				),
			);
		}
		const pairOf = (edge: PlanEdge): IssuePair | undefined => {
			const a = issueOf(edge.to);
			const b = issueOf(edge.from);
			return a === undefined || b === undefined
				? undefined
				: { blocked: a, blocker: b };
		};
		const changes = plan.addEdges.length + plan.removeEdges.length;
		if (changes > 0)
			store.transaction(() => {
				if (plan.removeEdges.length > 0)
					store.editEdges({ add: [], remove: plan.removeEdges }, now);
				for (const edge of plan.addEdges) {
					const cycle = store.plan().cycleIf(edge.from, edge.to);
					if (cycle !== undefined) {
						const pair = pairOf(edge);
						if (pair !== undefined) dropped.add(pairKey(pair));
						const line = `GitHub の blocked-by (${refWords(edge.from)} が ${refWords(edge.to)} をブロック) は計画で循環になる (${cycle.join(" → ")}) ので取り込んでいない`;
						said.push(
							syncCondition({ kind: "cycle", line }, line, pair?.blocked),
						);
						continue;
					}
					store.editEdges({ add: [edge], remove: [] }, now);
				}
				store.setIssueDependencies(
					synced.filter((one) => !dropped.has(pairKey(one))),
				);
			});
		else store.setIssueDependencies(synced);
		this.#sayOfSync(said, (one) => {
			const { subject } = one;
			return subject.kind === "item" && unjudged(subject.key);
		});
		// A refused write stands while the pair still waits to be written, or
		// its Issue was not judged: DevHub's own failure, not an event.
		const waiting = new Set([
			...plan.writeAdd.map((pair) => refusedKey("add", pair)),
			...plan.writeRemove.map((pair) => refusedKey("remove", pair)),
		]);
		for (const [key, pair] of this.#refusedSaid)
			if (!waiting.has(key) && !unjudged(pair.blocked)) {
				this.#refusedSaid.delete(key);
				this.ports.ownFailures.failureOver(key);
			}
		if (sendable.length === 0) return;
		this.#syncWriting = true;
		for (const { kind, pair } of sendable) {
			const one = this.#settling.get(pair.blocked) ?? {
				expect: new Map<GitHubItemId, boolean>(),
				until: now + WRITE_SETTLE_MS,
			};
			one.expect.set(pair.blocker, kind === "add");
			this.#settling.set(pair.blocked, one);
		}
		void this.ports.host
			.writeBlockedBy(sendable.map((one) => one.write))
			.then(
				(refused) => {
					const failed = new Map(refused.map((one) => [one.at, one.reason]));
					const all = refused.find((one) => one.at < 0);
					const went = sendable.filter(
						(_, at) => !failed.has(at) && all === undefined,
					);
					this.#afterSyncWrites(
						went,
						sendable.flatMap((one, at) => {
							const reason = failed.get(at) ?? all?.reason;
							return reason === undefined ? [] : [{ ...one, reason }];
						}),
					);
				},
				(error: unknown) => {
					this.#afterSyncWrites(
						[],
						sendable.map((one) => ({ ...one, reason: reasonOf(error) })),
					);
				},
			)
			.finally(() => {
				this.#syncWriting = false;
			});
	}

	/** The provenance after GitHub answered the sync's writes. */
	#afterSyncWrites(
		went: readonly SyncWrite[],
		failed: readonly (SyncWrite & { readonly reason: Reason })[],
	): void {
		const store = this.ports.store;
		const now = this.ports.now();
		const keys = new Map(
			store.issueDependencies().map((one) => [pairKey(one), one]),
		);
		for (const { kind, pair } of went)
			if (kind === "add") keys.set(pairKey(pair), pair);
			else keys.delete(pairKey(pair));
		store.setIssueDependencies([...keys.values()]);
		const excused = this.ports.network.excuses();
		for (const { kind, pair, reason } of failed) {
			this.#syncRefused.set(
				pairKey(pair),
				now + (excused ? SWEEP_INTERVAL_MS : SYNC_RETRY_MS),
			);
			const settling = this.#settling.get(pair.blocked);
			settling?.expect.delete(pair.blocker);
			if (settling?.expect.size === 0) this.#settling.delete(pair.blocked);
			const what = `${pair.blocker} が ${pair.blocked} をブロック`;
			this.ports.host.log(
				`[devhub] orchestrator: GitHub blocked-by ${kind} refused (${what}): ${reason.message}`,
			);
			// The network's doing: written again by the passes, nothing to say.
			if (excused) continue;
			const key = refusedKey(kind, pair);
			this.#refusedSaid.set(key, pair);
			this.ports.ownFailures.failure(
				key,
				because(
					`GitHub の blocked-by に${kind === "add" ? "書けませんでした" : "消せませんでした"}（${what}）`,
					reason,
				),
				() => {
					// Written again now, on the cards as last read.
					this.#syncRefused.delete(pairKey(pair));
					if (this.ports.cards.ready())
						this.sync(this.ports.host.invariant().items);
				},
			);
		}
	}

	/**
	 * What the sync could not take in, found holding where it read (rows
	 * `notRead` it did not look at): each new one said once.
	 */
	#sayOfSync(holding: readonly Finding[], notRead: NotRead): void {
		for (const one of this.ports.ledger.reconcile(
			"dependency_sync",
			holding,
			notRead,
		))
			this.#tellOfSync(one);
	}

	/** One row about the sync, to the leader as a turn of its own (not while off: its row stays due). */
	#tellOfSync(row: Row): void {
		this.ports.lines.say([row], () => ({
			type: "devhub.dependency_sync",
			text: injected("dependency_sync", { WHAT: row.text }),
			conditions: [conditionOf(row)],
		}));
		this.ports.host.log(`[devhub] orchestrator: dependency sync: ${row.text}`);
	}

	/** A pair GitHub refused is let go once its time has come. */
	forgetRefused(now: number): void {
		for (const [key, until] of [...this.#syncRefused])
			if (until <= now) this.#syncRefused.delete(key);
	}

	/** What it holds by card and pair (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return {
			settling: this.#settling.size,
			syncRefused: this.#syncRefused.size,
		};
	}
}

/**
 * A thing the dependency sync could not take in, about the Issue whose
 * blockers say it (`blocked`); without one, about DevHub.
 */
function syncCondition(
	marks: SyncTrouble,
	text: string,
	blocked?: GitHubItemId,
): Finding {
	return {
		...conditionOn(
			blocked === undefined ? DEVHUB_SUBJECT : { kind: "item", key: blocked },
			"dependency_sync",
			marks,
		),
		text,
	};
}

/** A pair GitHub refused to write: its failure's key (`OwnFailures.failure`). */
function refusedKey(kind: BlockedByWrite["kind"], pair: IssuePair): string {
	return `sync_refused:${pair.blocked} ${kind} ${pair.blocker}`;
}

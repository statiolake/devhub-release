/**
 * What GitHub says of the branches the open Workspaces are on: read, kept,
 * and read again.
 *
 * What is kept here of a branch is which pull request and Issue it is about.
 * How those stand is each item's own (`githubItemKeeper.ts`): the
 * Orchestrator's source reads the same ones, and what it learned of one is on
 * the branch's row at once.
 *
 * One of these for every machine, because the question is about a branch on
 * GitHub and is asked from here whichever machine the checkout is on.
 *
 * **Each branch has an age of its own.** Whoever needs one says how old its
 * answer may be (`ReadingTrust`), and all that are older are read, together and in as
 * few requests as GitHub takes (`readBranchStatuses`). How many that is, is
 * nobody's business but this module's: no branch is left out of a round.
 *
 * **One look at a branch at a time.** Somebody who asks for a branch that is
 * being read waits for that look, and asks again only if it began too early or
 * trusted what is too old for them — so no answer is ever replaced by an
 * older one.
 *
 * **A failed look never blanks what is known.** The last answer stays and the
 * failure stands beside it, until a later look succeeds.
 */

import type { Mutable } from "../../model/mutable.js";
import { itemId, repositoryName } from "../../model/github.js";
import {
	branchStatusOf,
	GRAPHQL_FLOOR_MS,
	readBranchStatuses,
	type BranchAbout,
	type BranchAnswer,
	type BranchReference,
	type BranchStatus,
} from "./github.js";
import { credentialsMissing } from "./ghCli.js";
import type { GitHubUnavailable } from "./githubHttp.js";
import {
	type DatedPart,
	type GitHubItemKeeper,
	type ItemAsker,
} from "./githubItemKeeper.js";
import { REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS } from "../runtime/cadence.js";
import { HOUR_MS } from "../../model/clock.js";
import type { GitHubSourcePorts } from "../orchestrator/githubItems.js";

/** How old an answer may be for whoever needs it, and whether somebody does. */
export interface ReadingTrust {
	/** How long ago the branch may have been looked at. */
	readonly lookedMs: number;
	/** How old what only GraphQL says may be while REST sees nothing move. */
	readonly saidMs: number;
	/**
	 * A person or an Agent is asking about these branches now: where nothing is
	 * known, an earlier failure is not repeated to them while it is asked again.
	 */
	readonly asked: boolean;
}

/** A round's: every branch is looked at, which costs nothing where nothing moved. */
export const ROUND: ReadingTrust = {
	lookedMs: 0,
	saidMs: GRAPHQL_FLOOR_MS,
	asked: false,
};

/** Somebody opened, points at or acts on it: what they would call current. */
export const LOOKED: ReadingTrust = {
	lookedMs: REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
	saidMs: REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
	asked: true,
};

/** Somebody asked for a refresh. */
export const NEWEST: ReadingTrust = { lookedMs: 0, saidMs: 0, asked: true };

/** A branch nobody is on is kept this long, for whoever switches back to it. */
const KEPT_MS = HOUR_MS;

/** What is known of one branch. */
export interface BranchKnown {
	/** The last answer, which a failed look leaves standing. */
	readonly status?: BranchStatus;
	/** Why the last look was incomplete; gone when one succeeds. */
	readonly failure?: GitHubUnavailable;
	/** Somebody asked and it is being read: `failure` is about to be replaced. */
	readonly asking: boolean;
	/** When the oldest part of `status` was asked (ms since the epoch). */
	readonly asOf?: number;
}

interface HeadReading extends Mutable<Pick<BranchKnown, "failure" | "asking">> {
	readonly reference: BranchReference;
	/** What it is about, by the last look that could say, and when that was. */
	about?: DatedPart<BranchAbout>;
	/** The last look that ended: when it began (ms since the epoch), and which it was. */
	looked?: { readonly at: number; readonly look: number };
	/** The look under way; settles when it ends, and never rejects. */
	underWay?: Promise<void>;
}

/** When somebody asked, and how many looks had begun by then. */
interface Asked {
	readonly at: number;
	readonly looks: number;
}

export interface BranchReadingsPorts {
	readonly token: GitHubSourcePorts["token"];
	/** Where what is known of an item is kept. */
	readonly items: GitHubItemKeeper;
	/** What is known of some branch changed. */
	readonly changed: () => void;
}

/**
 * What identifies one remote question.
 *
 * Keyed by the name on the remote, because that is the question being asked:
 * two workspaces whose local branches are called different things but push to
 * the same remote branch are asking about the same pull request, and one
 * whose local name matches another's but pushes elsewhere is not.
 *
 * The Issue is in the key too, because it is in the answer: two branches that
 * push to one remote name but name different Issues — `feature/130-…` still
 * tracking `feature/128-…` — are two questions.
 */
export function branchKey(reference: BranchReference): string {
	const { issue } = reference;
	const issueIn = issue?.in === undefined ? "" : `${repositoryName(issue.in)}#`;
	return `${repositoryName(reference)}@${reference.headOwner}:${reference.remoteBranch}#${issueIn}${String(issue?.number ?? "")}`;
}

export class BranchReadings {
	readonly #ports: BranchReadingsPorts;
	readonly #items: ItemAsker;
	readonly #branches = new Map<string, HeadReading>();
	/** How many looks have begun. */
	#looks = 0;

	constructor(ports: BranchReadingsPorts) {
		this.#ports = ports;
		this.#items = ports.items.asker((keys) => {
			const about = [...this.#branches.values()].flatMap((branch) => [
				branch.about?.said.issue,
				branch.about?.said.pullRequest,
			]);
			if (about.some((one) => one !== undefined && keys.has(itemId(one))))
				ports.changed();
		});
	}

	/** What is known of it now; nothing is asked. */
	of(reference: BranchReference): BranchKnown {
		const branch = this.#branches.get(branchKey(reference));
		return {
			...(branch === undefined ? {} : this.#standing(branch)),
			failure: branch?.failure,
			asking: branch?.asking === true,
		};
	}

	/** How it stands, by what is known of its items now. */
	#standing({ about }: HeadReading): Pick<BranchKnown, "status" | "asOf"> {
		const known =
			about === undefined ? undefined : branchStatusOf(about.said, this.#items);
		return about === undefined || known === undefined
			? {}
			: { status: known.status, asOf: Math.min(about.at, known.asOf) };
	}

	/**
	 * Have `references` read, those whose answer is older than `trust` allows,
	 * and wait until they are. `changed` is called as the answers come.
	 */
	async read(
		references: readonly BranchReference[],
		trust: ReadingTrust,
	): Promise<void> {
		const branches = new Set(
			references.map((reference) => this.#branch(reference)),
		);
		await this.#readFor([...branches], trust, {
			at: Date.now(),
			looks: this.#looks,
		});
	}

	/**
	 * These are the branches Workspaces are on. The failures of others are over,
	 * and what they said is let go once nobody has been on them for a while.
	 */
	keepOnly(references: readonly BranchReference[]): void {
		const live = new Set(references.map(branchKey));
		for (const [key, branch] of this.#branches) {
			if (live.has(key)) continue;
			branch.failure = undefined;
			if (Date.now() - (branch.looked?.at ?? 0) >= KEPT_MS)
				this.#branches.delete(key);
		}
	}

	#branch(reference: BranchReference): HeadReading {
		const key = branchKey(reference);
		const known = this.#branches.get(key);
		if (known !== undefined) return known;
		const branch: HeadReading = { reference, asking: false };
		this.#branches.set(key, branch);
		return branch;
	}

	/** `read`, for somebody who asked then. */
	async #readFor(
		branches: readonly HeadReading[],
		trust: ReadingTrust,
		asked: Asked,
	): Promise<void> {
		const due = branches.filter((branch) => this.#isDue(branch, trust, asked));
		if (trust.asked) this.#sayAsking(due);
		const waited = due.filter((branch) => branch.underWay !== undefined);
		await Promise.all([
			this.#look(
				due.filter((branch) => branch.underWay === undefined),
				trust,
			),
			...waited.map((branch) => branch.underWay),
		]);
		// A look that was under way may have begun before they asked.
		if (waited.length > 0) await this.#readFor(waited, trust, asked);
	}

	/** A reason somebody would have been shown gives way to the asking. */
	#sayAsking(branches: readonly HeadReading[]): void {
		const shown = branches.some(
			(branch) =>
				!branch.asking &&
				branch.failure !== undefined &&
				this.#standing(branch).status === undefined,
		);
		for (const branch of branches) branch.asking = true;
		if (shown) this.#ports.changed();
	}

	/** One look at each of `branches`, the one longest without first. */
	async #look(
		branches: readonly HeadReading[],
		trust: ReadingTrust,
	): Promise<void> {
		if (branches.length === 0) return;
		this.#looks += 1;
		const looked = { at: Date.now(), look: this.#looks };
		const ordered = [...branches].sort(
			(a, b) => (a.looked?.at ?? 0) - (b.looked?.at ?? 0),
		);
		const look = this.#ask(ordered, trust).finally(() => {
			for (const branch of ordered) {
				branch.looked = looked;
				branch.asking = false;
				branch.underWay = undefined;
			}
		});
		const underWay = look.catch(() => undefined);
		for (const branch of ordered) branch.underWay = underWay;
		await look;
	}

	async #ask(
		branches: readonly HeadReading[],
		trust: ReadingTrust,
	): Promise<void> {
		const byKey = new Map(
			branches.map((branch) => [branchKey(branch.reference), branch]),
		);
		const references = branches.map((branch) => branch.reference);
		const at = Date.now();
		const credentials = await this.#ports.token();
		if (credentials.kind !== "token") {
			// Not one branch's problem: none of them were asked about.
			const failure = credentialsMissing(credentials);
			this.#take(
				references.map((reference) => ({ reference, failure })),
				byKey,
				at,
			);
			return;
		}
		for await (const answers of readBranchStatuses(
			references,
			credentials.token,
			{ items: this.#items, trustedMs: trust.saidMs },
		))
			this.#take(answers, byKey, at);
	}

	#take(
		answers: readonly BranchAnswer[],
		byKey: ReadonlyMap<string, HeadReading>,
		at: number,
	): void {
		for (const { reference, about, failure } of answers) {
			const branch = byKey.get(branchKey(reference))!;
			if (about !== undefined) branch.about = { said: about, at };
			branch.failure = failure;
			branch.asking = false;
		}
		this.#ports.changed();
	}

	/** Whether what is known of `branch` is too old for somebody who asked then. */
	#isDue(branch: HeadReading, trust: ReadingTrust, asked: Asked): boolean {
		const { looked } = branch;
		if (looked === undefined) return true;
		if (looked.look <= asked.looks && asked.at - looked.at >= trust.lookedMs)
			return true;
		// A look that failed was made and is answered: it is not made again for
		// what it could not get.
		return (
			branch.failure === undefined &&
			(this.#standing(branch).asOf ?? 0) < asked.at - trust.saidMs
		);
	}
}

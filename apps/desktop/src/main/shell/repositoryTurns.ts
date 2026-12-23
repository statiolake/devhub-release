/**
 * One at a time per repository: the gits DevHub runs that write what every
 * checkout of a clone shares.
 *
 * Several `agent new` in one clone at once each fetch `origin` and make a
 * worktree, and git does not make two of those wait for each other. It
 * refuses one, or leaves it half made (seen with git 2.43 and 2.51):
 *
 * - **Two fetches**, `origin` having moved: both read `origin/main` as it
 *   was, one updates it, the other is refused ("cannot lock ref …: is at X
 *   but expected Y"; "incorrect old value provided").
 * - **A fetch and a `worktree add`**: the new worktree's record is there
 *   before its HEAD names a commit, and the fetch stops on it ("bad object
 *   worktrees/<name>/HEAD").
 * - **Two branches started from a remote's**: each writes its upstream in
 *   `.git/config`, and one is refused after its branch was made ("could not
 *   lock config file").
 * - **Two worktrees for one branch**: neither sees the other's when it looks,
 *   and one is refused ("a branch named … already exists").
 *
 * So looking and acting are one turn, and a repository gives one turn at a
 * time, in the order asked. What does not collide takes none: reading, and
 * removing a worktree (`disposeWorktreeFolder`), which must not wait out
 * somebody's slow fetch.
 *
 * The order is this process's, which runs every git DevHub runs. A git
 * somebody else runs in the same clone takes no turn: `gitContention.ts`.
 */

import {
	portFailure,
	PortFailure,
	type CancellationToken,
} from "../terminal/ports.js";

/** An answer of the network's, and the moment it began to be asked for. */
interface Answer {
	readonly began: number;
	readonly text: Promise<string>;
}

interface Repository {
	/** Settles, never rejecting, when the last turn asked for is over. */
	last: Promise<void>;
	/** How many turns are asked for and not over. */
	turns: number;
	/** The last answer to each question (`RepositoryTurn.shared`). */
	readonly answers: Map<string, Answer>;
}

/** By `commonDirectory` (`git.ts`); one small record a clone, kept. */
const repositories = new Map<string, Repository>();

let moments = 0;

/**
 * The moment something is asked for, or begins: each later than every one
 * before it. Taken by a caller first of all, before it reads anything.
 */
export function thisMoment(): number {
	moments += 1;
	return moments;
}

/** Whether a turn asked for in `repository` now would wait for another's. */
export function repositoryBusy(repository: string): boolean {
	return (repositories.get(repository)?.turns ?? 0) > 0;
}

/** One caller's turn, for as long as its `run` takes. */
export class RepositoryTurn {
	constructor(
		private readonly answers: Map<string, Answer>,
		private readonly asked: number,
	) {}

	/**
	 * Ask the network, or take the answer another turn got to the same
	 * question, its failure included.
	 *
	 * Taken only when it began to be asked for after this caller came: what it
	 * says is then at least as new as what this caller would have been told
	 * first. One already on its way when the caller came is not: a branch
	 * pushed in between is missing from it, and a caller told that would start
	 * a second, empty branch under the same name. So callers that come together
	 * share one fetch, and one that comes during it gets the next.
	 */
	async shared(question: string, ask: () => Promise<string>): Promise<string> {
		const known = this.answers.get(question);
		if (known !== undefined && known.began > this.asked) return known.text;
		const answer: Answer = { began: thisMoment(), text: ask() };
		this.answers.set(question, answer);
		try {
			return await answer.text;
		} catch (failure: unknown) {
			// Its caller stopped it: nobody else's answer.
			if (failure instanceof PortFailure && failure.code === "cancelled")
				this.answers.delete(question);
			throw failure;
		}
	}
}

/**
 * Run `run` when it is this caller's turn in `repository`.
 *
 * `asked` is the moment the caller came (`thisMoment`). A turn is never taken
 * inside another of the same repository: it would wait for itself. A caller
 * that is cancelled stops waiting at once, and its turn passes on; one
 * cancelled during its turn keeps it until the git it started is gone.
 */
export function inRepositoryTurn<T>(
	repository: string,
	asked: number,
	run: (turn: RepositoryTurn) => Promise<T>,
	cancel?: CancellationToken,
): Promise<T> {
	const known = repositories.get(repository) ?? {
		last: Promise.resolve(),
		turns: 0,
		answers: new Map<string, Answer>(),
	};
	repositories.set(repository, known);
	const turn = known.last.then(() => {
		cancel?.check();
		return run(new RepositoryTurn(known.answers, asked));
	});
	known.turns += 1;
	const over = () => {
		known.turns -= 1;
	};
	known.last = turn.then(over, over);
	if (cancel === undefined) return turn;
	return new Promise<T>((resolve, reject) => {
		cancel.onCancelled(() => {
			reject(portFailure("cancelled"));
		});
		turn.then(resolve, reject);
	});
}

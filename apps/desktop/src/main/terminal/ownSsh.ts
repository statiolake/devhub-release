/**
 * The ssh processes DevHub started for its own connections to a host, while
 * they run. This is what "DevHub's own ssh" means to whoever is asked by one
 * (`docs/decisions/secrets.md`, record 26): a process that connects is one of
 * these, or was started by one (ssh's askpass, a `ProxyJump` hop's ssh), as the
 * kernel and `ps` say (`secrets/ssh/sshPeer.ts`). Nothing the process carries
 * or says of itself counts.
 *
 * An ssh is started in main, in the process host or in the pty host
 * (`CommandSpec.ownSsh`). Whoever starts it says so here at once
 * (`ownSshRuns`), before the process can have connected to anything, and the
 * two hosts pass it on to main (`tellOwnSshTo`), whose list is the one asked.
 */

/** One of DevHub's own ssh processes started, or ended. */
export interface OwnSshNews {
	readonly type: "own-ssh";
	readonly pid: number;
	/** The host it goes to, as its Workspaces name it. */
	readonly host: string;
	readonly running: boolean;
}

/** What one process of DevHub's says of the ssh processes it started. */
export interface OwnSshTeller {
	heard(news: OwnSshNews): void;
	/** It is gone, and nobody says any more when those end. */
	gone(): void;
}

/** One of DevHub's own ssh processes, and the host it goes to. */
export interface OwnSsh {
	readonly pid: number;
	readonly host: string;
}

export class OwnSshProcesses {
	readonly #running = new Map<
		number,
		{ readonly host: string; readonly by: OwnSshTeller }
	>();

	/** A process of DevHub's that starts them. */
	teller(): OwnSshTeller {
		const teller: OwnSshTeller = {
			heard: ({ pid, host, running }) => {
				if (running) this.#running.set(pid, { host, by: teller });
				else if (this.#running.get(pid)?.by === teller)
					this.#running.delete(pid);
			},
			gone: () => {
				for (const [pid, { by }] of this.#running)
					if (by === teller) this.#running.delete(pid);
			},
		};
		return teller;
	}

	/** Those that run now: each one's pid, and the host it goes to. */
	now(): readonly OwnSsh[] {
		return [...this.#running].map(([pid, { host }]) => ({ pid, host }));
	}
}

/** Main's list. */
export const OWN_SSH = new OwnSshProcesses();

let tell: (news: OwnSshNews) => void = OWN_SSH.teller().heard;

/** In a process that is not main: what it starts is said to main with `post`. */
export function tellOwnSshTo(post: (news: OwnSshNews) => void): void {
	tell = post;
}

/**
 * A program was started here from a spec whose `ownSsh` is `host`: nothing,
 * when it is no ssh of DevHub's or did not start. `onExit` hears its end.
 */
export function ownSshRuns(
	host: string | undefined,
	pid: number | undefined,
	onExit: (ended: () => void) => void,
): void {
	if (host === undefined || pid === undefined) return;
	tell({ type: "own-ssh", pid, host, running: true });
	onExit(() => {
		tell({ type: "own-ssh", pid, host, running: false });
	});
}

/** The same of a child process. */
export const ownSshChild = (
	host: string | undefined,
	child: {
		readonly pid?: number | undefined;
		once(event: "exit", heard: () => void): unknown;
	},
): void =>
	ownSshRuns(host, child.pid, (ended) => {
		child.once("exit", ended);
	});

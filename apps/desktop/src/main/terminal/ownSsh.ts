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

export interface OwnSshNews extends OwnSsh {
	readonly type: "own-ssh";
	readonly running: boolean;
}

export interface OwnSshTeller {
	heard(news: OwnSshNews): void;
	/** It is gone, and nobody says any more when those end. */
	gone(): void;
}

export interface OwnSsh {
	readonly pid: number;
	/** As its Workspaces name it. */
	readonly host: string;
}

export class OwnSshProcesses {
	readonly #running = new Map<
		number,
		{ readonly host: string; readonly by: OwnSshTeller }
	>();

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

	now(): readonly OwnSsh[] {
		return [...this.#running].map(([pid, { host }]) => ({ pid, host }));
	}
}

export const OWN_SSH = new OwnSshProcesses();

let tell: (news: OwnSshNews) => void = OWN_SSH.teller().heard;

export function tellOwnSshTo(post: (news: OwnSshNews) => void): void {
	tell = post;
}

/**
 * A program was started here from a spec whose `ownSsh` is `host`: no news when
 * it is no ssh of DevHub's, or did not start.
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

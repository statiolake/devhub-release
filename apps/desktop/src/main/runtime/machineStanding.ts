/**
 * How an ssh host stands (`docs/remote-ssh.md`, "A machine that does not
 * answer"): one value (`Standing`), with one writer, which is each of the
 * things that can happen to it, by name. What anybody asks of it (whether it
 * is connected, its silence, its sign-in, what refuses whoever goes there) is
 * read from that value, and what is said of it is said from there as it moves.
 *
 * What DevHub has under way there is `SshRuntime`'s: this asks it to ask the
 * machine again, for as long as it does not answer.
 */

import { sameJson } from "../../model/jsonValue.js";
import { isTimedOut } from "../terminal/ports.js";
import type { MachineId } from "../../model/machineId.js";
import type { NamedFailure } from "../../model/failure.js";
import {
	silenceWaitsOnPerson,
	type MachineSilence,
} from "../../model/machineSilence.js";
import { machineSilenceChanged, runtimeConnected } from "./connectivity.js";
import { signInFailure } from "./sshFailures.js";
import {
	tailscaleSignInChanged,
	type TailscaleSignIn,
} from "./tailscaleCheck.js";

/**
 * How long an answer may be on its way before the machine is shown as not
 * answering: more than a round trip to the far side of the world, and less
 * than a person types into nothing.
 */
export const SILENT_AFTER_MS = 1_000;

/**
 * How soon a machine that does not answer is asked again, twice as long each
 * time, and how long at the most: soon while a short trouble is likely, and
 * once a minute for one that is off.
 */
export const MACHINE_ASK_AGAIN_MS = 5_000;
const ASK_AGAIN_AT_MOST_MS = 60_000;

/** Why DevHub lets go of a machine, for good (`SshRuntime#letGo`). */
export type LetGoReason =
	/** No Workspace is on it any more. */
	| "unused"
	/** DevHub is quitting. */
	| "quitting";

/** What is done about a machine that is down: asking it over a connection that stands, or connecting. */
type Reaching = Extract<MachineSilence["doing"], "asking" | "connecting">;

type Standing =
	/** The last thing asked of it was answered. */
	| { readonly at: "up" }
	/**
	 * Whatever is asked of it goes by an opening first. `silent`: it does not
	 * answer. Until then only that is not known: it was never asked, or it is
	 * being asked and may answer in a moment.
	 */
	| {
			readonly at: "down";
			readonly silent: boolean;
			readonly reaching: Reaching;
	  }
	/** Tailscale wants the person to sign in, or that did not finish. */
	| { readonly at: "sign_in"; readonly signIn: TailscaleSignIn }
	/** Opening it wants what only the person can give: nothing is opened until they ask for it. */
	| { readonly at: "person"; readonly failure: NamedFailure }
	/** DevHub let go of it, for good: nothing that happens after moves it. */
	| { readonly at: "ended"; readonly why: LetGoReason };

/** What is read of the host, and how it is asked. */
interface MachineStandingPorts {
	readonly id: MachineId;
	readonly host: string;
	/** How soon a machine that does not answer is asked again. */
	readonly askAgainMs: number;
	online(): boolean;
	/** Its master is being opened, which says its own silence. */
	opening(): boolean;
	/** One command with nothing for it to do, through the same way as any. */
	ask(): Promise<unknown>;
}

export class MachineStanding {
	readonly #ports: MachineStandingPorts;
	#standing: Standing = { at: "down", silent: false, reaching: "connecting" };
	/** When the machine last answered a command. */
	#heardAt: number | undefined;
	/**
	 * Moves each time the machine answers: what tells an answer after a moment
	 * from one before it, which a clock does not within a millisecond, or
	 * across a wake that sets it.
	 */
	#answers = 0;
	/**
	 * This computer slept, and the machine has not been asked since: the next
	 * opening asks it before anything goes over a master that stands.
	 */
	#slept = false;
	/**
	 * Whether an opening is the person's: they opened a Workspace there, or
	 * asked for the machine (`personAsks`). Once it has answered an opening is
	 * DevHub's own and asks them nothing, whoever waits on it: the rounds and
	 * polls join one within a second, and none of them is a person.
	 */
	#attended = true;
	/** The next asking of a machine that does not answer (`#keepAsking`). */
	#askAgain: ReturnType<typeof setTimeout> | undefined;
	/** How often it was asked in this silence. */
	#askedAgain = 0;
	/** It is being asked now (`#ask`). */
	#asking = false;
	/** The silence as last told (`tell`), so only a change is told. */
	#toldSilence: string | undefined;

	constructor(ports: MachineStandingPorts) {
		this.#ports = ports;
	}

	/** Whether what is asked of it may go over the connection there is. */
	get up(): boolean {
		return this.#standing.at === "up";
	}

	/** Why it was let go of, once it is. */
	get ended(): LetGoReason | undefined {
		return this.#standing.at === "ended" ? this.#standing.why : undefined;
	}

	/** Where its Tailscale sign-in stands, while there is one. */
	get signIn(): TailscaleSignIn | undefined {
		return signInAt(this.#standing);
	}

	/** What refuses whoever goes there, until the person does something about it. */
	get refusal(): NamedFailure | undefined {
		const standing = this.#standing;
		if (standing.at === "person") return standing.failure;
		return standing.at === "sign_in" && standing.signIn.kind === "failed"
			? signInFailure(this.#ports.host, standing.signIn.reason)
			: undefined;
	}

	/** How often it has answered: `unanswered`'s, and a wake's. */
	get answers(): number {
		return this.#answers;
	}

	/** It has answered before, so what is drawn from it may be old. */
	get known(): boolean {
		return this.#heardAt !== undefined;
	}

	get slept(): boolean {
		return this.#slept;
	}

	get attended(): boolean {
		return this.#attended;
	}

	/** That it does not answer, since when, and what is done about it. */
	silence(): MachineSilence | undefined {
		const standing = this.#standing;
		switch (standing.at) {
			case "up":
			case "ended":
				return undefined;
			case "sign_in":
			case "person":
				return { since: this.#heardAt, doing: standing.at };
			case "down":
				return standing.silent
					? {
							since: this.#heardAt,
							doing: this.#ports.online() ? standing.reaching : "network",
						}
					: undefined;
		}
	}

	/** It answered. */
	answered(): void {
		if (this.#standing.at === "ended") return;
		this.#heardAt = Date.now();
		this.#answers += 1;
		this.#attended = false;
		this.#became({ at: "up" });
	}

	/** Its connection may be gone: it is asked before anything else goes there. */
	inDoubt(): void {
		if (this.#standing.at === "up")
			this.#became({ at: "down", silent: false, reaching: "connecting" });
	}

	/**
	 * A command had no answer. That may be the command: one that takes longer
	 * than it was given says nothing about a machine that answers the others.
	 * So when nothing else was heard from it meanwhile (`answers`: how many
	 * there were when the command began), it is asked.
	 */
	unanswered(failure: unknown, answers: number): void {
		this.inDoubt();
		if (isTimedOut(failure) && this.#answers === answers) this.#ask();
	}

	/**
	 * It does not answer, from now until it does. One that waits on the person
	 * goes on waiting on them: that is why it does not.
	 */
	silent(reaching: Reaching): void {
		if (this.#standing.at === "up" || this.#standing.at === "down")
			this.#became({ at: "down", silent: true, reaching });
	}

	/** What its opening is at now: a machine that answers meanwhile is up. */
	reaches(reaching: Reaching): void {
		if (this.#standing.at === "down")
			this.#became({ ...this.#standing, reaching });
	}

	/** Its opening takes longer than an answer does. */
	late(): void {
		if (this.#standing.at === "down")
			this.#became({ ...this.#standing, silent: true });
	}

	/** This computer woke: whether there was a connection for it to have slept on. */
	woke(): boolean {
		const was = this.up;
		this.#slept = true;
		this.inDoubt();
		return was;
	}

	/** The connection it slept on was asked, or is gone. */
	wakeOver(): void {
		this.#slept = false;
	}

	/** Tailscale holds its opening for the person. */
	signInWaits(signIn: Extract<TailscaleSignIn, { kind: "waiting" }>): void {
		this.#became({ at: "sign_in", signIn });
	}

	/** That did not finish: nothing is opened until the person begins it again. */
	signInFailed(reason: string): void {
		this.#became({
			at: "sign_in",
			signIn: { kind: "failed", host: this.#ports.host, reason },
		});
	}

	/** Nothing waits on a sign-in any more: it went through, or its opening ended. One that did not finish stays. */
	signInOver(): void {
		if (this.signIn?.kind === "waiting") this.#connects();
	}

	/** The person begins one that did not finish again: whether there was one. */
	signInAgain(): boolean {
		if (this.signIn?.kind !== "failed") return false;
		this.#connects();
		return true;
	}

	/** Opening it wants what only the person can give. A sign-in that did not finish is why, when there is one. */
	needsPerson(failure: NamedFailure): void {
		if (this.#standing.at !== "sign_in")
			this.#became({ at: "person", failure });
	}

	/** The person asks for it: the next opening may ask them. */
	personAsks(): void {
		this.#attended = true;
		if (this.#standing.at === "person") this.#connects();
	}

	/** DevHub lets go of it: the first reason is the reason. */
	letGo(why: LetGoReason): void {
		this.#became({ at: "ended", why });
	}

	/** What only the person could give is no longer waited for, and it does not answer yet. */
	#connects(): void {
		this.#became({ at: "down", silent: true, reaching: "connecting" });
	}

	/** The one place it moves, and is told from. */
	#became(next: Standing): void {
		const was = this.#standing;
		if (was.at === "ended") return;
		this.#standing = next;
		if (!sameJson(signInAt(was), signInAt(next)))
			tailscaleSignInChanged(this.#ports.id);
		this.tell();
		if (was.at !== "up" && next.at === "up") runtimeConnected(this.#ports.id);
	}

	/**
	 * Tell of the silence, when it is not what was last told, and have it asked
	 * again while it lasts. Also when what it is read with moved: an opening
	 * ended, or this computer's network.
	 */
	tell(): void {
		const silence = this.silence();
		this.#keepAsking(silence);
		const now = silence === undefined ? undefined : JSON.stringify(silence);
		if (now === this.#toldSilence) return;
		this.#toldSilence = now;
		machineSilenceChanged(this.#ports.id);
	}

	/**
	 * Ask the machine whether it answers, with nothing for it to do. Any
	 * answer ends its silence; one that is on its way for longer than
	 * `SILENT_AFTER_MS` begins it. A connection that is gone is opened by it,
	 * as by any command. Nothing is dropped for want of an answer: outside a
	 * wake that is ssh's own keepalive to judge.
	 */
	#ask(): void {
		if (this.#asking || this.#standing.at === "ended") return;
		this.#asking = true;
		// An opening says so itself (`SshRuntime#startOpening`), and one that
		// answered something else meanwhile is not silent.
		const late = setTimeout(() => {
			if (!this.#ports.opening() && !this.up) this.silent("asking");
		}, SILENT_AFTER_MS);
		void this.#ports
			.ask()
			.catch(() => {
				// What it says is the silence, which stands (`lastFailure`: why).
			})
			.finally(() => {
				clearTimeout(late);
				this.#asking = false;
				this.tell();
			});
	}

	/**
	 * A machine that does not answer is asked again by DevHub itself. What is
	 * drawn from it waits on that, a terminal's keys among it, and no round may
	 * be due there for minutes. One that waits on the person is not asked: only
	 * they can go on. While this computer has no network there is nothing to
	 * ask over, and it is asked as soon as there is.
	 */
	#keepAsking(silence: MachineSilence | undefined): void {
		if (silence === undefined || silenceWaitsOnPerson(silence)) {
			clearTimeout(this.#askAgain);
			this.#askAgain = undefined;
			this.#askedAgain = 0;
			return;
		}
		if (this.#askAgain !== undefined || this.#asking || this.#ports.opening())
			return;
		if (silence.doing === "network") this.#askedAgain = 0;
		const wait = Math.min(
			this.#ports.askAgainMs * 2 ** this.#askedAgain,
			ASK_AGAIN_AT_MOST_MS,
		);
		this.#askedAgain += 1;
		this.#askAgain = setTimeout(() => {
			this.#askAgain = undefined;
			if (this.#ports.online()) this.#ask();
			else this.tell();
		}, wait);
		// Nothing of DevHub's ends later for it.
		this.#askAgain.unref();
	}
}

function signInAt(standing: Standing): TailscaleSignIn | undefined {
	return standing.at === "sign_in" ? standing.signIn : undefined;
}

/**
 * Tailscale SSH's check mode, as an ssh client sees it: what is read as a
 * check, and why so strictly, is `docs/remote-ssh.md`, "Opening a host, and
 * Tailscale SSH's check mode".
 *
 * The banner is an SSH auth banner (`SSH_MSG_USERAUTH_BANNER`), which
 * tailscaled sends before it long-polls the action's `HoldAndDelegate` URL
 * (`ssh/tailssh/tailssh.go`, `clientAuth`) and OpenSSH prints to its stderr
 * (`sshconnect2.c`, `input_userauth_banner`).
 *
 * Too loose a reading kills an ssh that was about to connect and offers a link
 * to the wrong page: a host's own sshd `Banner` may say "Managed via Tailscale.
 * Unauthorized login prohibited, visit https://corp…", and a `ProxyCommand
 * tailscale nc` that is logged out says so on its own stderr, without the `#`.
 */

import type { AgentSignIn } from "../../model/agentFailure.js";
import { programSaid } from "../../model/programSaid.js";
import type { MachineId } from "../../model/machineId.js";
import { signInUnfinished } from "./sshFailures.js";
import { Listeners } from "../../model/listeners.js";
import { failureStack } from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import {
	LINK,
	linkOf,
	TAILSCALE_DOMAIN,
	withoutLinks,
} from "../../model/withoutLinks.js";
import { headOf, tailOf, saidLines } from "../../model/cutText.js";
import { succeeded } from "../../model/endedWords.js";

const ENDED_SILENTLY = "the connection ended without a word";

export interface TailscaleCheck {
	/** `AgentSignIn`'s. */
	readonly url?: string;
	/** As ssh printed it. */
	readonly said: string;
}

/**
 * `waiting`: a connection is held until the person signs in. `failed`: it was
 * not completed, and nothing asks again until the person says to.
 */
export type TailscaleSignIn =
	| (Extract<AgentSignIn, { kind: "waiting" }> & {
			readonly said: string;
			/** Absent: for as long as Tailscale does. */
			readonly withinSeconds?: number;
	  })
	| (Extract<AgentSignIn, { kind: "failed" }> & { readonly reason: string });

export function signInReason(
	signIn: Extract<TailscaleSignIn, { kind: "failed" }>,
): Reason {
	return {
		message: `The Tailscale sign-in for ${signIn.host} did not finish (${withoutLinks(signIn.reason)}).`,
		shown: signInUnfinished(signIn.host),
	};
}

/** In characters, of a banner's words: what a person reads, not a log. */
const SAID_LIMIT = 2_000;

const ASKS =
	/\b(requires?|required|needs?)\b.*\b(check|authenticat|sign[ -]?in|log[ -]?in)|\bto authenticate\b|\b(sign|log)[ -]?in again\b|\bre-?authenticat/iu;

/** Enough only beside the control server's own link. */
const ASKS_AT_ALL = /\bvisit\b|\b(sign|log)[ -]?in\b/iu;

/** ssh adds it, and no person needs it in a prompt. */
const KNOWN_HOSTS_NOTE = /^Warning: Permanently added /u;

/**
 * Of several checks in ssh's stderr so far, the last that carries a link: a
 * check sent again on one connection carries a new one, and the old one is
 * spent.
 */
export function readTailscaleCheck(text: string): TailscaleCheck | undefined {
	const checks = bannerBlocks(text).filter(isCheck);
	const check = [...checks].reverse().find(hasLink) ?? checks.at(-1);
	if (check === undefined) return undefined;
	const said = headOf(check.join("\n"), SAID_LIMIT);
	const words = check.join("\n");
	// The last sign-in link in the banner; else one on Tailscale's domain; else
	// the first (a self-hosted server's).
	const url =
		httpsUrls(words).filter(isSignInUrl).at(-1) ??
		tailscaleUrl(words) ??
		firstHttpsUrl(words);
	return url === undefined ? { said } : { url, said };
}

/**
 * `now`, when it is news beside `before`.
 *
 * The same banner, grown, is news while it has no link yet (its words, then its
 * link, arriving in pieces), and not once it has one: the `#` lines after a
 * link are why the connection ended (a rule's reject message) or headscale's
 * done-line. A banner of its own after it replaces it only as a check sent
 * again.
 */
export function newCheck(
	before: TailscaleCheck | undefined,
	now: TailscaleCheck | undefined,
): TailscaleCheck | undefined {
	if (now === undefined) return undefined;
	if (before === undefined) return now;
	if (now.said === before.said && now.url === before.url) return undefined;
	if (now.said.startsWith(before.said)) {
		// The rest of a piece cut mid-line: a host name, a port, a word.
		if (now.said[before.said.length] !== "\n") return now;
		if (before.url !== undefined) return undefined;
		// More of the check's words, unless they bring a link that is not a
		// sign-in's: a rule's reject that says where to read about it.
		return now.url === undefined || isSignInPath(now.url) ? now : undefined;
	}
	if (now.url === undefined || now.url === before.url) return undefined;
	if (isSignInPath(now.url)) return now;
	if (
		before.url !== undefined &&
		!isTailscaleHost(before.url) &&
		sameOrigin(now.url, before.url)
	)
		return now;
	return undefined;
}

function isSignInPath(url: string): boolean {
	return isTailscaleHost(url) && new URL(url).pathname.startsWith("/a/");
}

function sameOrigin(one: string, other: string): boolean {
	return new URL(one).origin === new URL(other).origin;
}

/**
 * Of stderr, in characters: banners are short, and ssh's last words are at the
 * end.
 */
export const KEPT_CHARS = 16 * 1024;

const ACCEPTED =
	/^#.*(authentication checked|time since last authentication)/iu;

/**
 * A held connection's stderr, read as it comes. Only the end of it is kept, and
 * read again at each piece.
 *
 * An accept is a whole line saying so, finished after the check was heard.
 * Lines are put together across pieces, so one cut by ssh's reads is still
 * read, and read once. Only a check whose link is Tailscale's own can be
 * accepted by words (`docs/remote-ssh.md`, "Opening a host, and Tailscale SSH's
 * check mode"): ssh may hand headscale's over in a piece of their own.
 */
export class TailscaleBanners {
	#text = "";
	/** Not finished yet. */
	#line = "";
	#check: TailscaleCheck | undefined;
	#accepted = false;

	/** The latest check was. */
	get accepted(): boolean {
		return this.#accepted;
	}

	get check(): TailscaleCheck | undefined {
		return this.#check;
	}

	get text(): string {
		return this.#text;
	}

	/** What the piece changed. */
	heard(chunk: string): "check" | "accepted" | undefined {
		const all = `${this.#text}${chunk}`;
		this.#text =
			all.length <= KEPT_CHARS ? all : fromWholeLine(all.slice(-KEPT_CHARS));
		const lines = `${this.#line}${chunk}`.split("\n");
		this.#line = (lines.pop() ?? "").slice(-KEPT_CHARS);
		const fresh = newCheck(this.#check, readTailscaleCheck(this.#text));
		let after = lines;
		if (fresh !== undefined) {
			this.#check = fresh;
			this.#accepted = false;
			// An accept in the same piece as its check counts from the
			// check's link on: what came before it was about the last one.
			const url = fresh.url;
			const at =
				url === undefined
					? -1
					: lines.reduce(
							(last, line, index) => (line.includes(url) ? index : last),
							-1,
						);
			// The link's line not whole yet: no accept in this piece is the
			// new check's, and none is the last one's either.
			after = url !== undefined && at === -1 ? [] : lines.slice(at + 1);
		}
		const url = this.#check?.url;
		const accepted =
			url !== undefined &&
			isTailscaleHost(url) &&
			after.some((line) => ACCEPTED.test(line));
		if (!accepted) return fresh === undefined ? undefined : "check";
		// Heard at once, it is a check already passed: nothing to put in front of the
		// person, nothing to wait out.
		this.#accepted = true;
		return "accepted";
	}
}

/** `text` from its first whole line: a cut line's tail is no line at all. */
function fromWholeLine(text: string): string {
	const at = text.indexOf("\n");
	return at < 0 ? text : text.slice(at + 1);
}

/**
 * For the log: `#` lines that name Tailscale, with an https link, and are not
 * read as a check.
 */
export function nearTailscaleCheck(text: string): string | undefined {
	const near = bannerBlocks(text).find(
		(block) => !isCheck(block) && namesControlServer(block) && hasLink(block),
	);
	return near === undefined ? undefined : withoutLinks(near.join(" "));
}

/**
 * Runs of `#` lines. One run may hold two messages, a link sent again after the
 * first, so a line that asks plainly, after a link, starts another.
 */
function bannerBlocks(text: string): readonly (readonly string[])[] {
	const blocks: string[][] = [];
	let current: string[] | undefined;
	for (const raw of text.replace(/\r/gu, "").split("\n")) {
		const line = raw.trim();
		if (!line.startsWith("#")) {
			current = undefined;
			continue;
		}
		const again =
			current !== undefined &&
			ASKS.test(line) &&
			firstHttpsUrl(current.join("\n")) !== undefined;
		if (current === undefined || again) {
			current = [line];
			blocks.push(current);
		} else {
			current.push(line);
		}
	}
	return blocks;
}

function hasLink(block: readonly string[]): boolean {
	return firstHttpsUrl(block.join("\n")) !== undefined;
}

function isCheck(block: readonly string[]): boolean {
	if (namesControlServer(block) && block.some((line) => ASKS.test(line))) {
		return true;
	}
	return (
		httpsUrls(block.join("\n")).some(isSignInUrl) &&
		block.some((line) => ASKS_AT_ALL.test(line.replace(LINK, "")))
	);
}

/** Headscale by its words only: a host name is anyone's to pick. */
function namesControlServer(block: readonly string[]): boolean {
	const text = block.join("\n");
	return (
		/tailscale|headscale/iu.test(text.replace(LINK, "")) ||
		tailscaleUrl(text) !== undefined
	);
}

export function isTailscaleHost(url: string): boolean {
	const host = new URL(url).hostname.toLowerCase();
	return host === TAILSCALE_DOMAIN || host.endsWith(`.${TAILSCALE_DOMAIN}`);
}

function isSignInUrl(url: string): boolean {
	return (
		new URL(url).hostname.toLowerCase() === `login.${TAILSCALE_DOMAIN}` ||
		isSignInPath(url)
	);
}

function tailscaleUrl(text: string): string | undefined {
	return httpsUrls(text).find(isTailscaleHost);
}

/** For a reading. */
export function withoutSignInLinks(signIn: TailscaleSignIn): TailscaleSignIn {
	if (signIn.kind === "failed") {
		return { ...signIn, reason: withoutLinks(signIn.reason) };
	}
	const { url, ...rest } = signIn;
	return {
		...rest,
		said: withoutLinks(signIn.said),
		...(url === undefined ? {} : { url: withoutLinks(url) }),
	};
}

/**
 * How a connection that met a check ended, when it was not let through: the one
 * rule for both stages of an opening.
 *
 * `refused`: in authentication, by the server's choice, which includes a server
 * that closed the connection without a word (`errUnexpected`). It is latched.
 * `lost`: the transport went under it, which says nothing about the sign-in.
 */
export function heldConnectionEnd(
	stage: HeldStage,
	stderr: string,
	check: TailscaleCheck | undefined,
):
	| { readonly kind: "refused"; readonly reason: string }
	| { readonly kind: "lost"; readonly reason: string } {
	const own = tailscaleSaid(stderr);
	if (own !== undefined) return { kind: "refused", reason: withoutLinks(own) };
	const last = afterCheck(stderr, check).lines.at(-1);
	// After the hold, a read that timed out is most likely a second check the
	// person did not approve in time. The hold has no read timeout, so there it
	// can only be the network.
	if (
		stage.stage === "after-sign-in" &&
		last !== undefined &&
		READ_TIMED_OUT.test(last)
	) {
		return {
			kind: "refused",
			reason:
				`the rule checks every connection, and the second check was ` +
				`probably not approved within the ${String(stage.readSeconds)} s ` +
				`ssh waits (ssh cannot tell that from a network that went quiet)`,
		};
	}
	if (last !== undefined && TRANSPORT_LOST.test(last)) {
		return { kind: "lost", reason: withoutLinks(programSaid(last)) };
	}
	return {
		kind: "refused",
		reason: withoutLinks(tailscaleRefusal(stderr, check)),
	};
}

/**
 * The person's Cancel stands even when Tailscale let the connection through in
 * the same moment, as the notice told them it would. `letGo`: the machine let
 * the opening go, which is not the person's.
 */
export function holdExit(
	code: number | null,
	personCancelled: boolean,
	letGo: boolean,
): "through" | "cancelled" | "ended" {
	if (!succeeded({ code })) return "ended";
	return personCancelled && !letGo ? "cancelled" : "through";
}

/** `readSeconds`: how long ssh waits on a read there. */
export type HeldStage =
	| { readonly stage: "hold" }
	| { readonly stage: "after-sign-in"; readonly readSeconds: number };

/** OpenSSH giving up on a read. */
const READ_TIMED_OUT = /^connection to \S+ port \d+ timed out/iu;

/**
 * Not "Connection closed by <host>": that is the far end closing it, which
 * during a held sign-in is the server deciding to.
 */
const TRANSPORT_LOST =
	/broken pipe|connection reset|timed out|network is unreachable|no route to host|host is down|could not resolve|connection refused|software caused connection abort|connection lost/iu;

/** A line may end as a terminal's does. */
const sshLines = (stderr: string): string[] =>
	saidLines(stderr.replace(/\r/gu, ""));

/** `tailssh.go` prefixes what it says on the way out: `tailscale: …`. */
export function tailscaleSaid(stderr: string): string | undefined {
	const own = sshLines(stderr).filter((line) => /^tailscale:/iu.test(line));
	return own.length === 0 ? undefined : programSaid(own.join(" "));
}

function firstHttpsUrl(text: string): string | undefined {
	return httpsUrls(text)[0];
}

function httpsUrls(text: string): readonly string[] {
	const urls: string[] = [];
	for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/giu)) {
		const candidate = linkOf(match[0]);
		try {
			const parsed = new URL(candidate);
			// A user name or password in a link is how one dresses up a host
			// as another ("https://login.tailscale.com@evil.example/").
			if (
				parsed.protocol === "https:" &&
				parsed.hostname.length > 0 &&
				parsed.username === "" &&
				parsed.password === ""
			) {
				urls.push(parsed.href);
			}
		} catch {
			// Not a URL after all.
		}
	}
	return urls;
}

/**
 * Why a held sign-in ended without a connection: Tailscale's own words when it
 * gave any (`tailscale: failed to fetch next SSH action`, `tailscale: access
 * denied`), else the last thing said after the check's banner.
 */
export function tailscaleRefusal(
	stderr: string,
	check?: TailscaleCheck,
): string {
	const own = tailscaleSaid(stderr);
	if (own !== undefined) return own;
	// A rule's message is a banner too.
	const unbanner = (line: string) => line.replace(/^#+\s*/u, "");
	const after = afterCheck(stderr, check);
	if (after.found || check === undefined) {
		if (after.lines.length > 0) {
			return programSaid(after.lines.map(unbanner).join(" ")).slice(
				0,
				SAID_LIMIT,
			);
		}
		return ENDED_SILENTLY;
	}
	// The check scrolled out of what was kept.
	const lines = after.lines;
	const lastBanner: string[] = [];
	for (let at = lines.length - 1; at >= 0; at -= 1) {
		const line = lines[at] ?? "";
		if (line.startsWith("#")) lastBanner.unshift(line);
		else if (lastBanner.length > 0) break;
	}
	const last = lines.at(-1);
	const end = [
		...lastBanner,
		...(last !== undefined && !lastBanner.includes(last) ? [last] : []),
	];
	if (end.length === 0) return ENDED_SILENTLY;
	return tailOf(programSaid(end.map(unbanner).join(" ")), SAID_LIMIT);
}

/** Everything, when there was no check. */
function afterCheck(
	stderr: string,
	check?: TailscaleCheck,
): { readonly lines: string[]; readonly found: boolean } {
	const lines = sshLines(stderr).filter((line) => !KNOWN_HOSTS_NOTE.test(line));
	// The whole check, headscale's "Authentication checked" line among it.
	const asking = new Set(saidLines(check?.said ?? ""));
	let from = -1;
	lines.forEach((line, at) => {
		if (asking.has(line)) from = at;
	});
	return { lines: lines.slice(from + 1), found: from >= 0 };
}

type Listener = (machine: MachineId) => void;

const listeners = new Listeners<Listener>();

/** Returns the way to stop. */
export function onTailscaleSignInChanged(listener: Listener): () => void {
	return listeners.add(listener);
}

/** The level is the runtime's; this is only the news that it moved. */
export function tailscaleSignInChanged(machine: MachineId): void {
	listeners.tellAll((error) => {
		console.error(
			`[devhub] ${machine}'s Tailscale sign-in moved and a listener threw`,
			failureStack(error),
		);
	}, machine);
}

export type SignInRace<T> =
	| { readonly kind: "done"; readonly value: T }
	| { readonly kind: "held"; readonly signIn: TailscaleSignIn };

/**
 * `work`, or the machine's Tailscale sign-in, whichever comes first: what the
 * person is looking at never waits on a sign-in in silence. A sign-in that
 * stands already (waiting, or not finished) is `held` at once.
 *
 * `work` itself is not stopped: what to do with it is the caller's.
 */
export function untilSignInStands<T>(
	machine: MachineId,
	signIn: (machine: MachineId) => TailscaleSignIn | undefined,
	work: Promise<T>,
): Promise<SignInRace<T>> {
	/**
	 * Handled here, because the caller is told the race was held and may have let
	 * `work` go.
	 */
	const held = (at: TailscaleSignIn): SignInRace<T> => {
		work.catch(() => undefined);
		return { kind: "held", signIn: at };
	};
	const standing = signIn(machine);
	if (standing !== undefined) {
		return Promise.resolve(held(standing));
	}
	return new Promise<SignInRace<T>>((resolve, reject) => {
		let settled = false;
		const stop = onTailscaleSignInChanged((moved) => {
			if (settled || moved !== machine) return;
			const now = signIn(machine);
			if (now === undefined) return;
			settled = true;
			stop();
			resolve(held(now));
		});
		work.then(
			(value) => {
				if (settled) return;
				settled = true;
				stop();
				resolve({ kind: "done", value });
			},
			(failure: unknown) => {
				if (settled) return;
				settled = true;
				stop();
				reject(failure);
			},
		);
	});
}

/**
 * Tailscale SSH's check mode, as an ssh client sees it.
 *
 * A host reached through Tailscale SSH whose rule says `check` holds a new
 * connection in authentication until the person has signed in again in a
 * browser. What the client is told is an SSH *auth banner*
 * (`SSH_MSG_USERAUTH_BANNER`) — the server's `SendAuthBanner` of the
 * control plane's `SSHAction.Message`, before it long-polls the action's
 * `HoldAndDelegate` URL (`ssh/tailssh/tailssh.go`, `clientAuth`) — and
 * OpenSSH prints an auth banner to its stderr, `BatchMode` or not, as long as
 * `LogLevel` is `INFO` or louder (`sshconnect2.c`, `input_userauth_banner`).
 * The words are the control plane's, not tailscaled's, and as people quote
 * them they read:
 *
 *     # Tailscale SSH requires an additional check.
 *     # To authenticate, visit: https://login.tailscale.com/a/0123456789abc
 *
 * Headscale, a self-hosted control server, says the same three lines in one
 * message — the third, "# Authentication checked with Headscale SSH.", sent
 * before anyone has approved anything (`hscontrol/noise.go`) — so a line
 * saying the check is done does not make a block that asks for one any less
 * a check. If the server gives up — the long poll's thirty minutes, a reject
 * — it may say so in one more banner (`tailscale: …`, or a rule's own reject
 * message, unprefixed) or close the connection without a word
 * (`errUnexpected`); `heldConnectionEnd` tells those from a network that went.
 *
 * Because the words are someone else's and may change, the reading is
 * tolerant inside the banner and strict about what a banner is. Strict: only
 * lines that begin with `#` — the shape of the control plane's message, and
 * headscale's — so a `ProxyCommand tailscale nc` that is logged out (its own
 * stderr, no `#`) is not taken for a check; and only a block that is the
 * control server's: one that names Tailscale (or headscale) in words, or by
 * a `*.tailscale.com` link, and plainly asks for a check — "requires an
 * additional check", "to authenticate", "sign in again" — or one that
 * carries Tailscale's own sign-in link (`login.tailscale.com`, or a
 * `tailscale.com` link to `/a/…`) and asks anything at all: "visit", "sign
 * in", "log in". A headscale server is known by its name in the words only:
 * a host name anyone can pick ("headscale.evil.example") is no evidence. A
 * host's own sshd `Banner` ("Managed via Tailscale. Unauthorized login
 * prohibited, visit https://corp…", or a link to `tailscale.com/kb/…`) is
 * neither, and taking it for a check would kill an ssh that was about to
 * connect and offer a link to the wrong page. A link with a user name or
 * password in it (`https://login.tailscale.com@evil.example/…`) is not a
 * link here at all. A block that
 * comes close — `#` lines, Tailscale named, a link — and is not read as a
 * check is said in the log (`nearTailscaleCheck`), so a wording this did not
 * foresee is a line someone can find rather than a silent time-out. A block
 * that reads as a check but has no URL in it is still a check: the person is
 * shown what was said.
 *
 * Those words have not been seen from a real tailnet by this code's author:
 * the shape is `tailssh.go`'s and headscale's, the wording what people quote.
 * See `docs/remote-ssh.md`.
 *
 * The prompt itself is a level, held by the runtime that is waiting
 * (`SshRuntime`), and this module carries the news that it moved to whoever
 * draws it — the same shape as `connectivity.ts`, for the same reason: there
 * is one machine per id, so one stream of facts about it.
 */

import { programSaid } from "../../model/programSaid.js";
import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import { failureStack } from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import { LINK, withoutLinks } from "../../model/withoutLinks.js";

/** What a held connection's banner said. */
export interface TailscaleCheck {
	/** Where to sign in: an `https:` URL, when one could be read. */
	readonly url?: string;
	/** The banner's own words, as ssh printed them. */
	readonly said: string;
}

/**
 * Where a machine's Tailscale sign-in stands, while there is one to tell.
 *
 * `waiting`: a connection is held until the person signs in. `failed`: it was
 * not completed — Tailscale gave up, refused, or the person cancelled — and
 * DevHub will not ask again until the person says to, because asking again is
 * a new prompt seconds later, every time.
 */
export type TailscaleSignIn =
	| {
			readonly kind: "waiting";
			readonly host: string;
			readonly url?: string;
			readonly said: string;
			/**
			 * How long the connection waits, when not for as long as
			 * Tailscale does: a rule that checks every connection checks
			 * DevHub's own after the hold, and that one keeps OpenSSH's read
			 * timeout in authentication.
			 */
			readonly withinSeconds?: number;
	  }
	| {
			readonly kind: "failed";
			readonly host: string;
			readonly reason: string;
	  };

/** Why a machine's sign-in did not finish, for a row and a page that say it. */
export function signInReason(
	signIn: Extract<TailscaleSignIn, { kind: "failed" }>,
): Reason {
	return {
		message: `The Tailscale sign-in for ${signIn.host} did not finish (${withoutLinks(signIn.reason)}).`,
		shown: `${signIn.host} の Tailscale へのサインインが完了しませんでした。`,
	};
}

/** The longest stretch of a banner kept: what a person reads, not a log. */
const SAID_LIMIT = 2_000;

/** A line that plainly asks the person to check, authenticate or sign in. */
const ASKS =
	/\b(requires?|required|needs?)\b.*\b(check|authenticat|sign[ -]?in|log[ -]?in)|\bto authenticate\b|\b(sign|log)[ -]?in again\b|\bre-?authenticat/iu;

/**
 * A line that asks for anything at all: enough only beside the control
 * server's own link, because a banner forbidding unauthorised logins says
 * "login" and "visit" too.
 */
const ASKS_AT_ALL = /\bvisit\b|\b(sign|log)[ -]?in\b/iu;

/** A line ssh adds about known hosts, which no person needs in a prompt. */
const KNOWN_HOSTS_NOTE = /^Warning: Permanently added /u;

/**
 * Whether `text` — ssh's stderr so far — is Tailscale holding the
 * connection for a check, and if so where to sign in. Of several, the last
 * that carries a link: a check sent again on one connection carries a new
 * link, and the old one is spent.
 */
export function readTailscaleCheck(text: string): TailscaleCheck | undefined {
	const checks = bannerBlocks(text).filter(isCheck);
	const check =
		[...checks]
			.reverse()
			.find((block) => firstHttpsUrl(block.join("\n")) !== undefined) ??
		checks.at(-1);
	if (check === undefined) return undefined;
	const said = check.join("\n").slice(0, SAID_LIMIT);
	const words = check.join("\n");
	// Tailscale's own sign-in link, the last one in the banner; else a link
	// on its domain; else the first link (a self-hosted server's).
	const url =
		httpsUrls(words).filter(isSignInUrl).at(-1) ??
		tailscaleUrl(words) ??
		firstHttpsUrl(words);
	return url === undefined ? { said } : { url, said };
}

/**
 * `now`, when it is news beside `before`.
 *
 * The same banner, grown: news while it has no link yet (its words, then
 * its link, arriving in pieces); not once it has one — the `#` lines after
 * a link are what came next (a rule's reject message, headscale's
 * done-line), the reason a connection ended rather than part of what it
 * asked. A banner of its own after it replaces it only as a check sent
 * again: one with Tailscale's own sign-in link, or a link to the same
 * server as before. A rule's reject that happens to carry a link
 * ("…requires you to log in via https://corp…/help") is the reason, not a
 * new place to sign in.
 */
export function newCheck(
	before: TailscaleCheck | undefined,
	now: TailscaleCheck | undefined,
): TailscaleCheck | undefined {
	if (now === undefined) return undefined;
	if (before === undefined) return now;
	if (now.said === before.said && now.url === before.url) return undefined;
	if (now.said.startsWith(before.said)) {
		// The same line, grown: the rest of a piece cut mid-line — a host
		// name, a port, a word — and the check as it was meant.
		if (now.said[before.said.length] !== "\n") return now;
		// Whole lines after a link: what came next, not the check.
		if (before.url !== undefined) return undefined;
		// Whole lines after a check with no link: more of its words, unless
		// they bring a link that is not a sign-in's — a rule's reject that
		// says where to read about it.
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

/** A link to Tailscale's sign-in itself: `/a/…` on its domain. */
function isSignInPath(url: string): boolean {
	return isTailscaleHost(url) && new URL(url).pathname.startsWith("/a/");
}

function sameOrigin(one: string, other: string): boolean {
	return new URL(one).origin === new URL(other).origin;
}

/**
 * How many characters of stderr are kept and read (16 Ki characters, not
 * bytes): banners are short, and ssh's last words are at the end.
 */
const KEPT_CHARS = 16 * 1024;

/** A banner line that says the check has been passed. */
const ACCEPTED =
	/^#.*(authentication checked|time since last authentication)/iu;

/**
 * A held connection's stderr, read as it comes, and what each piece of it
 * changed: a check (a new one, or a new link — `newCheck`), or the check
 * accepted. The end of it is kept (ssh's own copy is cut to its first
 * 8 KiB, and why a connection ended is in its last lines), and only that
 * end is read again at each piece.
 *
 * An accept is a whole line saying so, finished after the check was
 * heard: Tailscale sends it as a banner of its own once the person has
 * signed in. Lines are put together across pieces, so one cut by ssh's
 * reads is still read, and read once. Only for a check whose link is
 * Tailscale's own (`tailscale.com`): headscale sends the same words inside
 * its check, before anyone has approved (see the module comment), and ssh
 * may hand them over in a piece of their own — so a self-hosted server's
 * check is never taken as accepted by its words; its hold letting go says
 * so instead.
 */
export class TailscaleBanners {
	#text = "";
	/** The line not yet finished, for the accept. */
	#line = "";
	#check: TailscaleCheck | undefined;
	#accepted = false;

	/** The latest check was accepted: the person signed in. */
	get accepted(): boolean {
		return this.#accepted;
	}

	/** The check heard, latest as `newCheck` has it. */
	get check(): TailscaleCheck | undefined {
		return this.#check;
	}

	/** The end of what was said: the last `KEPT_CHARS` of it. */
	get text(): string {
		return this.#text;
	}

	/** A piece of stderr, and what it changed. */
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
		// A check and its accept heard at once is a check already passed:
		// nothing to put in front of the person, nothing to wait out.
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
 * A banner in `text` that comes close to a check and is not read as one —
 * `#` lines naming Tailscale, with an https link — for the log: the words
 * are someone else's, and a wording this did not foresee should be a line
 * someone can find.
 */
export function nearTailscaleCheck(text: string): string | undefined {
	const near = bannerBlocks(text).find(
		(block) =>
			!isCheck(block) &&
			namesControlServer(block) &&
			firstHttpsUrl(block.join("\n")) !== undefined,
	);
	return near === undefined ? undefined : withoutLinks(near.join(" "));
}

/**
 * The banners in `text`: runs of `#` lines. One run may hold two messages —
 * a link sent again after the first — so a line that asks plainly, after a
 * link, starts another.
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

/** See the module comment: what makes a block the control server's check. */
function isCheck(block: readonly string[]): boolean {
	if (namesControlServer(block) && block.some((line) => ASKS.test(line))) {
		return true;
	}
	return (
		httpsUrls(block.join("\n")).some(isSignInUrl) &&
		block.some((line) => ASKS_AT_ALL.test(line.replace(LINK, "")))
	);
}

/** Tailscale or headscale, named in words, or Tailscale by a link's host. */
function namesControlServer(block: readonly string[]): boolean {
	const text = block.join("\n");
	return (
		/tailscale|headscale/iu.test(text.replace(LINK, "")) ||
		tailscaleUrl(text) !== undefined
	);
}

/** Whether `url` is on Tailscale's own domain. */
export function isTailscaleHost(url: string): boolean {
	const host = new URL(url).hostname.toLowerCase();
	return host === "tailscale.com" || host.endsWith(".tailscale.com");
}

/** Tailscale's sign-in link, not any page of its: `login.…`, or `/a/…`. */
function isSignInUrl(url: string): boolean {
	if (!isTailscaleHost(url)) return false;
	const parsed = new URL(url);
	return (
		parsed.hostname.toLowerCase() === "login.tailscale.com" ||
		parsed.pathname.startsWith("/a/")
	);
}

/** The first link in `text` on Tailscale's own domain. */
function tailscaleUrl(text: string): string | undefined {
	return httpsUrls(text).find(isTailscaleHost);
}

/** A sign-in as a reading may show it: its link, and links in its words, cut. */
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
 * How a connection that met a check ended, when it was not let through.
 *
 * `refused`: it ended in authentication, by the server's choice — Tailscale's
 * own `tailscale: …` words, a rule's reject message, a server that closed
 * the connection without a word (`errUnexpected`), a refused key — and that
 * is latched: asking again would be a new link, every round. `lost`: the
 * transport went under it — a pipe broken, a connection reset or timed out,
 * a network unreachable — which says nothing about the sign-in, and is a
 * host DevHub could not reach, tried again on the next command. The one
 * place both stages of an opening (`SshRuntime`) decide which.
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
	// After the hold, DevHub's own connection keeps OpenSSH's read timeout
	// in authentication; a check there that ends in it is most likely a
	// second check the person did not approve in time — ssh cannot tell it
	// from a network gone quiet, and latching asks the person, once, rather
	// than a new prompt every round. The hold has no read timeout, so there
	// it can only be the network.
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
 * How a hold that exited ended, for the opening: let through, or cancelled
 * by the person — whose Cancel stands even when Tailscale let the
 * connection through in the same moment, as the notice told them it would.
 * `letGo`: the machine let the opening go (`SshRuntime#letGo`, `resumed`), which is
 * not the person's, and the hold's exit stands as it is.
 */
export function holdExit(
	code: number | null,
	personCancelled: boolean,
	letGo: boolean,
): "through" | "cancelled" | "ended" {
	if (code !== 0) return "ended";
	return personCancelled && !letGo ? "cancelled" : "through";
}

/** Which connection of an opening ended, and how long ssh reads there. */
export type HeldStage =
	| { readonly stage: "hold" }
	| { readonly stage: "after-sign-in"; readonly readSeconds: number };

/** OpenSSH giving up on a read: "Connection to <host> port 22 timed out". */
const READ_TIMED_OUT = /^connection to \S+ port \d+ timed out/iu;

/**
 * What ssh says when the connection itself went. Not "Connection closed by
 * <host>": that is the far end closing it, which during a held sign-in is the
 * server deciding to.
 */
const TRANSPORT_LOST =
	/broken pipe|connection reset|timed out|network is unreachable|no route to host|host is down|could not resolve|connection refused|software caused connection abort|connection lost/iu;

/**
 * Tailscale's own words about why it ended a connection — `tailscale: …`,
 * which is how `tailssh.go` prefixes what it says on the way out — or
 * nothing, when what ended it was not Tailscale.
 */
export function tailscaleSaid(stderr: string): string | undefined {
	const own = stderr
		.replace(/\r/gu, "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => /^tailscale:/iu.test(line));
	return own.length === 0 ? undefined : programSaid(own.join(" "));
}

function firstHttpsUrl(text: string): string | undefined {
	return httpsUrls(text)[0];
}

function httpsUrls(text: string): readonly string[] {
	const urls: string[] = [];
	for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/giu)) {
		const candidate = match[0].replace(/[.,;:!?)\]]+$/u, "");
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
			// Not a URL after all: the next one might be.
		}
	}
	return urls;
}

/**
 * Why a held sign-in ended without a connection: Tailscale's own words when it
 * gave any (`tailscale: failed to fetch next SSH action`, `tailscale: access
 * denied`), else the last thing said after the check's banner — a rule's own
 * reject message, or ssh's.
 */
export function tailscaleRefusal(
	stderr: string,
	check?: TailscaleCheck,
): string {
	const own = tailscaleSaid(stderr);
	if (own !== undefined) return own;
	// A rule's message is a banner too: its words, without the `#`s.
	const unbanner = (line: string) => line.replace(/^#+\s*/u, "");
	const after = afterCheck(stderr, check);
	if (after.found || check === undefined) {
		if (after.lines.length > 0) {
			return programSaid(after.lines.map(unbanner).join(" ")).slice(
				0,
				SAID_LIMIT,
			);
		}
		return "the connection ended without a word";
	}
	// The check scrolled out of what was kept: the end is what matters —
	// the last banner, and ssh's last line.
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
	if (end.length === 0) return "the connection ended without a word";
	return programSaid(end.map(unbanner).join(" ")).slice(-SAID_LIMIT);
}

/**
 * What ssh printed after the check's own banner, in order: a rule's reject message, ssh's last words. Everything, when
 * there was no check.
 */
function afterCheck(
	stderr: string,
	check?: TailscaleCheck,
): { readonly lines: string[]; readonly found: boolean } {
	const lines = stderr
		.replace(/\r/gu, "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !KNOWN_HOSTS_NOTE.test(line));
	// The whole check, headscale's "Authentication checked" line among it:
	// none of it is why the connection ended.
	const asking = new Set(
		(check?.said ?? "")
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length > 0),
	);
	let from = -1;
	lines.forEach((line, at) => {
		if (asking.has(line)) from = at;
	});
	return { lines: lines.slice(from + 1), found: from >= 0 };
}

type Listener = (machine: MachineId) => void;

const listeners = new Listeners<Listener>();

/** Hear every machine whose Tailscale sign-in moved. Returns the way to stop. */
export function onTailscaleSignInChanged(listener: Listener): () => void {
	return listeners.add(listener);
}

/** Say that a machine's Tailscale sign-in moved; the level is the runtime's. */
export function tailscaleSignInChanged(machine: MachineId): void {
	listeners.each((listener) => {
		try {
			listener(machine);
		} catch (error: unknown) {
			console.error(
				`[devhub] ${machine}'s Tailscale sign-in moved and a listener threw`,
				failureStack(error),
			);
		}
	});
}

/** What `untilSignInStands` came to. */
export type SignInRace<T> =
	| { readonly kind: "done"; readonly value: T }
	| { readonly kind: "held"; readonly signIn: TailscaleSignIn };

/**
 * `work`, or the machine's Tailscale sign-in, whichever comes first: the one
 * rule by which something the person is looking at — an Agent being opened,
 * a round reading the Agents on a machine — never waits on a sign-in in
 * silence. A sign-in that stands already (waiting, or not finished) is
 * `held` at once; one that comes to stand while `work` runs is `held` then.
 * `work` itself is not stopped: what to do with it is the caller's, which is
 * why a held race leaves its rejection to the caller as well — handled,
 * because the caller is told the race was held and may have let it go.
 */
export function untilSignInStands<T>(
	machine: MachineId,
	signIn: (machine: MachineId) => TailscaleSignIn | undefined,
	work: Promise<T>,
): Promise<SignInRace<T>> {
	const standing = signIn(machine);
	if (standing !== undefined) {
		work.catch(() => undefined);
		return Promise.resolve({ kind: "held", signIn: standing });
	}
	return new Promise<SignInRace<T>>((resolve, reject) => {
		let settled = false;
		const stop = onTailscaleSignInChanged((moved) => {
			if (settled || moved !== machine) return;
			const now = signIn(machine);
			if (now === undefined) return;
			settled = true;
			stop();
			work.catch(() => undefined);
			resolve({ kind: "held", signIn: now });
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

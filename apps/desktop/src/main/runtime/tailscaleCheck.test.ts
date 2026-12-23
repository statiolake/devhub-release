/**
 * Reading Tailscale SSH's check prompt out of what ssh printed.
 *
 * The samples are the words as ssh prints them for a host whose rule says
 * `check`: the control plane's `SSHAction.Message`, sent as an auth banner
 * (`tailssh.go`, `clientAuth`) — and, for the first case, as OpenSSH 9.6
 * printed it against a server holding authentication that way, known-hosts
 * note and all.
 */

import { describe, expect, it } from "vitest";
import {
	heldConnectionEnd,
	holdExit,
	nearTailscaleCheck,
	newCheck,
	readTailscaleCheck,
	TailscaleBanners,
	tailscaleRefusal,
	tailscaleSaid,
	tailscaleSignInChanged,
	type TailscaleSignIn,
	untilSignInStands,
} from "./tailscaleCheck.js";
import { withoutLinks } from "../../model/withoutLinks.js";
import { machineOfHost } from "../../model/machineId.js";

const PRINTED = [
	"Warning: Permanently added '[devbox]:22' (ED25519) to the list of known hosts.",
	"# Tailscale SSH requires an additional check.",
	"# To authenticate, visit: https://login.tailscale.com/a/1a2b3c4d5e6f",
	"",
].join("\r\n");

describe("reading a Tailscale check out of ssh's stderr", () => {
	it("finds the URL and keeps the banner's own words", () => {
		expect(readTailscaleCheck(PRINTED)).toEqual({
			url: "https://login.tailscale.com/a/1a2b3c4d5e6f",
			said: [
				"# Tailscale SSH requires an additional check.",
				"# To authenticate, visit: https://login.tailscale.com/a/1a2b3c4d5e6f",
			].join("\n"),
		});
	});

	it("is not fooled by an ssh that only failed", () => {
		expect(
			readTailscaleCheck(
				"ssh: connect to host devbox port 22: Connection refused\n",
			),
		).toBeUndefined();
		expect(
			readTailscaleCheck("dev@devbox: Permission denied (publickey).\n"),
		).toBeUndefined();
	});

	it("is not fooled by the banner of a check already passed", () => {
		// What every connection within the rule's check period is told.
		expect(
			readTailscaleCheck(
				"# Authentication checked with Tailscale SSH.\n# Time since last authentication: 2h13m\n",
			),
		).toBeUndefined();
		expect(readTailscaleCheck("Welcome to Tailscale SSH!\n")).toBeUndefined();
	});

	it("waits for the URL when the banner arrives in pieces", () => {
		const first = "# Tailscale SSH requires an additional check.\n";
		expect(readTailscaleCheck(first)).toEqual({ said: first.trim() });
		expect(
			readTailscaleCheck(
				`${first}# To authenticate, visit: https://login.tailscale.com/a/x9\n`,
			)?.url,
		).toBe("https://login.tailscale.com/a/x9");
	});

	it("goes by the latest banner: a link sent again", () => {
		const first =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/old\n";
		const again =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/new\n";
		expect(readTailscaleCheck(`${first}${again}`)?.url).toBe(
			"https://login.tailscale.com/a/new",
		);
		expect(readTailscaleCheck(`${first}${again}`)?.said).not.toContain("old");
	});

	it("hears a check, a link sent again, and the check accepted, as they come", () => {
		const banners = new TailscaleBanners();
		expect(banners.heard("Warning: Permanently added 'h' to the list.\n")).toBe(
			undefined,
		);
		expect(
			banners.heard(
				"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/one\n",
			),
		).toBe("check");
		expect(
			banners.heard(
				"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/two\n",
			),
		).toBe("check");
		expect(banners.check?.url).toBe("https://login.tailscale.com/a/two");
		expect(
			banners.heard("# Authentication checked with Tailscale SSH.\n"),
		).toBe("accepted");
		expect(banners.heard("debug noise\n")).toBe(undefined);
	});

	it("hears an accept cut across pieces once, when its line is whole", () => {
		const banners = new TailscaleBanners();
		banners.heard(
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/one\n",
		);
		expect(banners.heard("# Authentication che")).toBe(undefined);
		expect(banners.heard("cked with Tailscale SSH.")).toBe(undefined);
		expect(banners.heard("\n")).toBe("accepted");
		expect(banners.heard("more\n")).toBe(undefined);
	});

	it("hears a check and its accept in one piece as a check already passed", () => {
		const banners = new TailscaleBanners();
		expect(
			banners.heard(
				"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/one\n# Authentication checked with Tailscale SSH.\n",
			),
		).toBe("accepted");
		expect(banners.check?.url).toBe("https://login.tailscale.com/a/one");
		expect(banners.accepted).toBe(true);
	});

	it("does not take the last check's accept, in the piece a new check came in, for the new one's", () => {
		const banners = new TailscaleBanners();
		banners.heard(
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/one\n",
		);
		expect(
			banners.heard(
				"# Authentication checked with Tailscale SSH.\n# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/two\n",
			),
		).toBe("check");
		expect(banners.accepted).toBe(false);
	});

	it("does not give a new check, its link's line not yet whole, the last one's accept", () => {
		const banners = new TailscaleBanners();
		banners.heard(
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/one\n",
		);
		expect(
			banners.heard(
				"# Authentication checked with Tailscale SSH.\n# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/two",
			),
		).toBe("check");
		expect(banners.accepted).toBe(false);
	});

	it("takes an accept only for a check whose link is Tailscale's own", () => {
		for (const check of [
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://hs.example.org/register/abc\n",
			"# Tailscale SSH requires an additional check: sign in again.\n",
		]) {
			const banners = new TailscaleBanners();
			expect(banners.heard(check)).toBe("check");
			expect(
				banners.heard("# Authentication checked with Tailscale SSH.\n"),
			).not.toBe("accepted");
		}
	});

	it("does not take headscale's done-line, in the check's own message, for an accept", () => {
		const banners = new TailscaleBanners();
		expect(
			banners.heard(
				"# Headscale SSH requires an additional check.\n# To authenticate, visit: https://headscale.example.org/register/abc\n# Authentication checked with Headscale SSH.\n",
			),
		).toBe("check");
		expect(banners.heard("")).toBe(undefined);
		expect(banners.check?.url).toBe(
			"https://headscale.example.org/register/abc",
		);
	});

	it("reads headscale's message, done-line and all, sent before anyone approved", () => {
		// `hscontrol/noise.go`: the three lines are one message, up front.
		expect(
			readTailscaleCheck(
				"# Headscale SSH requires an additional check.\n# To authenticate, visit: https://headscale.example.org/register/abc\n# Authentication checked with Headscale SSH.\n",
			)?.url,
		).toBe("https://headscale.example.org/register/abc");
	});

	it("knows Tailscale by its link as well as by its name", () => {
		expect(
			readTailscaleCheck(
				"# This node requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/xyz\n",
			)?.url,
		).toBe("https://login.tailscale.com/a/xyz");
		// Beside the control server's own link, any asking at all will do.
		expect(
			readTailscaleCheck("# Please sign in: https://login.tailscale.com/a/q1\n")
				?.url,
		).toBe("https://login.tailscale.com/a/q1");
	});

	it("keeps the link when the line that carries it names Tailscale too", () => {
		expect(
			readTailscaleCheck(
				"# Tailscale SSH requires an additional check.\n# Visit https://login.tailscale.com/a/q2 to sign in to Tailscale.\n",
			)?.url,
		).toBe("https://login.tailscale.com/a/q2");
	});

	it("takes the last check that carries a link: a link sent again", () => {
		const first =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/old\n";
		const again =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/new\n";
		const read = readTailscaleCheck(`${first}${again}`);
		expect(read?.url).toBe("https://login.tailscale.com/a/new");
		expect(read?.said).not.toContain("/a/old");
	});

	it("does not take a link dressed up as another host, or a host that only calls itself headscale", () => {
		// The user-name trick: the host is evil.example.
		expect(
			readTailscaleCheck(
				"# To authenticate, visit: https://login.tailscale.com@evil.example/a/x\n",
			),
		).toBeUndefined();
		// Named Tailscale and asking: still a check, with no link to offer.
		expect(
			readTailscaleCheck(
				"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://user:pw@login.tailscale.com/a/x\n",
			)?.url,
		).toBeUndefined();
		// A host name is anyone's to pick: not evidence of a control server.
		expect(
			readTailscaleCheck(
				"# Please sign in: https://headscale.evil.example/register/x\n",
			),
		).toBeUndefined();
		// Nor is any other host, asked "visit" beside.
		expect(
			readTailscaleCheck("# Please visit https://example.com/a/x to sign in\n"),
		).toBeUndefined();
	});

	it("draws the line at hosts that only look like Tailscale's", () => {
		const read = (link: string) =>
			readTailscaleCheck(`# Please sign in: ${link}\n`)?.url;
		// Upper case is the same host.
		expect(read("HTTPS://LOGIN.TAILSCALE.COM/a/up")).toBe(
			"https://login.tailscale.com/a/up",
		);
		// A port on Tailscale's own host is still its host.
		expect(read("https://login.tailscale.com:8443/a/p")).toBe(
			"https://login.tailscale.com:8443/a/p",
		);
		for (const not of [
			"https://xn--tilscale-c2a.com/a/x",
			"https://login.tailscale.com./a/x",
			"http://login.tailscale.com/a/x",
			"https://login.tailscale.com.evil.example/a/x",
			"https://eviltailscale.com/a/x",
		]) {
			expect(read(not)).toBeUndefined();
		}
	});

	it("takes the last sign-in link in a banner, before a documentation link", () => {
		expect(
			readTailscaleCheck(
				"# Tailscale SSH requires an additional check (https://tailscale.com/kb/1193).\n# To authenticate, visit: https://login.tailscale.com/a/old or https://login.tailscale.com/a/new\n",
			)?.url,
		).toBe("https://login.tailscale.com/a/new");
	});

	it("does not take a link to Tailscale's documentation for a sign-in", () => {
		expect(
			readTailscaleCheck(
				"# This host is on our tailnet. Log in with your work account;\n# see https://tailscale.com/kb/1193/tailscale-ssh for how.\n",
			),
		).toBeUndefined();
	});

	it("prefers the banner that carries a link", () => {
		expect(
			readTailscaleCheck(
				"# Tailscale SSH requires an additional check.\nsome other line\n# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/q3\n",
			)?.url,
		).toBe("https://login.tailscale.com/a/q3");
	});

	it("says a banner that comes close and is not read as a check, without its link", () => {
		const near = nearTailscaleCheck(
			"# Managed via Tailscale. Unauthorized login prohibited,\n# visit https://corp.example/policy for the rules.\n",
		);
		expect(near).toContain("Managed via Tailscale");
		expect(near).not.toContain("/policy");
		expect(nearTailscaleCheck(PRINTED)).toBeUndefined();
	});

	it("takes a self-hosted control server's URL as readily", () => {
		expect(
			readTailscaleCheck(
				"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://headscale.example.org/a/abc.\n",
			)?.url,
		).toBe("https://headscale.example.org/a/abc");
	});

	it("is not fooled by a host's own banner, or by a tailscale that is logged out", () => {
		// An sshd `Banner` that names Tailscale and forbids logins, in `#`
		// lines and out of them.
		expect(
			readTailscaleCheck(
				"# Managed via Tailscale. Unauthorized login prohibited,\n# visit https://corp.example/policy for the rules.\n",
			),
		).toBeUndefined();
		expect(
			readTailscaleCheck(
				"Managed via Tailscale. Unauthorized login prohibited, visit https://corp.example/policy\n",
			),
		).toBeUndefined();
		// `ProxyCommand tailscale nc %h %p` with tailscaled logged out: its
		// own stderr, which is not a banner a server sent.
		expect(
			readTailscaleCheck(
				"Logged out.\nLog in at: https://login.tailscale.com/a/abcdef\nkex_exchange_identification: Connection closed by remote host\n",
			),
		).toBeUndefined();
	});

	it("still surfaces a check with no URL it can read, in its own words", () => {
		const said =
			"# Tailscale: sign in again to continue (see the admin console)";
		expect(readTailscaleCheck(`${said}\n`)).toEqual({ said });
		// Only https is a URL DevHub will hand the browser.
		expect(
			readTailscaleCheck(
				"# Tailscale SSH requires an additional check.\n# To authenticate, visit: http://login.tailscale.com/a/plain\n",
			)?.url,
		).toBeUndefined();
	});
});

describe("a waiting connection's stderr, as it comes", () => {
	it("hears a check that arrives in pieces, and headscale's done-line on its own", () => {
		const banners = new TailscaleBanners();
		expect(banners.heard("# Headscale SSH requires an add")).toBeUndefined();
		expect(banners.heard("itional check.\n# To authenticate, vis")).toBe(
			"check",
		);
		expect(banners.check?.url).toBeUndefined();
		expect(
			banners.heard("it: https://headscale.example.org/register/abc\n"),
		).toBe("check");
		expect(banners.check?.url).toBe(
			"https://headscale.example.org/register/abc",
		);
		// The done-line, in a piece of its own: not a new check, and not part
		// of what the check asked.
		expect(
			banners.heard("# Authentication checked with Headscale SSH.\n"),
		).toBeUndefined();
		expect(banners.check?.said).not.toContain("Authentication checked");
	});

	it("shows more words of a check with no link as they come", () => {
		const banners = new TailscaleBanners();
		expect(banners.heard("# Tailscale: sign in again to continue\n")).toBe(
			"check",
		);
		expect(banners.heard("# (see the admin console)\n")).toBe("check");
		expect(banners.check?.said).toContain("admin console");
	});

	it("does not fix a link cut mid-host, mid-port or mid-line", () => {
		const message =
			"# Headscale SSH requires an additional check.\n# To authenticate, visit: https://hs.example.org:8443/register/abc\n# Authentication checked with Headscale SSH.\n";
		for (const cut of [
			message.indexOf("example.org") + 3,
			message.indexOf("8443") + 2,
			message.indexOf("Authentication checked") + 6,
		]) {
			const banners = new TailscaleBanners();
			banners.heard(message.slice(0, cut));
			banners.heard(message.slice(cut));
			expect(banners.check?.url).toBe(
				"https://hs.example.org:8443/register/abc",
			);
		}
	});

	it("takes the latest link of a check said over and over, past what is kept", () => {
		const banners = new TailscaleBanners();
		for (let i = 0; i < 400; i += 1) {
			banners.heard(
				`# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/n${String(i)}\n`,
			);
		}
		expect(banners.check?.url).toBe("https://login.tailscale.com/a/n399");
	});

	it("does not take a link-carrying reject after a link-less check into its words", () => {
		const before = readTailscaleCheck(
			"# Tailscale: sign in again to continue\n",
		);
		const after = readTailscaleCheck(
			"# Tailscale: sign in again to continue\n# Log in via https://corp.example/help instead.\n",
		);
		expect(newCheck(before, after)).toBeUndefined();
	});

	it("moves to a login.tailscale.com link only when it is a sign-in's", () => {
		const first = readTailscaleCheck(PRINTED);
		const notASignIn = readTailscaleCheck(
			`${PRINTED}# Tailscale SSH requires an additional check.\n# Sign in at https://login.tailscale.com/admin\n`,
		);
		expect(newCheck(first, notASignIn)).toBeUndefined();
	});

	it("keeps the end of what was said, where ssh's own copy keeps the start", () => {
		const banners = new TailscaleBanners();
		banners.heard(PRINTED);
		for (let i = 0; i < 400; i += 1) {
			banners.heard(
				`debug1: chatter line ${String(i)} padded to fill a line\n`,
			);
		}
		banners.heard("Connection to devbox port 22: Broken pipe\n");
		expect(banners.text.length).toBeLessThanOrEqual(16 * 1024);
		expect(banners.text).toMatch(/Broken pipe\n$/u);
		// The check heard stays heard, though its banner scrolled out.
		expect(banners.check?.url).toBe(
			"https://login.tailscale.com/a/1a2b3c4d5e6f",
		);
	});
});

describe("a hold that exited", () => {
	it("is let through, unless the person cancelled in the same moment", () => {
		expect(holdExit(0, false, false)).toBe("through");
		expect(holdExit(0, true, false)).toBe("cancelled");
		// Let go of by the machine: not the person's Cancel.
		expect(holdExit(0, true, true)).toBe("through");
		expect(holdExit(255, true, false)).toBe("ended");
	});
});

describe("why a held sign-in ended", () => {
	const check = readTailscaleCheck(PRINTED);
	const HOLD = { stage: "hold" } as const;
	const AFTER = { stage: "after-sign-in", readSeconds: 45 } as const;

	it("is Tailscale's own words when it gave any", () => {
		expect(
			tailscaleRefusal(
				`${PRINTED}tailscale: failed to fetch next SSH action\n`,
				check,
			),
		).toBe("tailscale: failed to fetch next SSH action");
	});

	it("is what ssh said after the banner otherwise", () => {
		expect(
			tailscaleRefusal(
				`${PRINTED}Connection to devbox port 22 timed out\n`,
				check,
			),
		).toBe("Connection to devbox port 22 timed out");
	});

	it("is Tailscale's only when Tailscale said it", () => {
		expect(
			tailscaleSaid(`${PRINTED}tailscale: failed to fetch next SSH action\n`),
		).toBe("tailscale: failed to fetch next SSH action");
		expect(
			tailscaleSaid(`${PRINTED}Connection to devbox port 22: Broken pipe\n`),
		).toBeUndefined();
	});

	it("is latched when the server ended it, and not when the network did", () => {
		expect(
			heldConnectionEnd(
				HOLD,
				`${PRINTED}tailscale: failed to fetch next SSH action\n`,
				check,
			),
		).toEqual({
			kind: "refused",
			reason: "tailscale: failed to fetch next SSH action",
		});
		// A rule's reject, its own message unprefixed (`errDenied`).
		expect(
			heldConnectionEnd(
				HOLD,
				`${PRINTED}# On-call only.\nConnection closed by 100.64.0.7 port 22\n`,
				check,
			),
		).toEqual({
			kind: "refused",
			reason: "On-call only. Connection closed by 100.64.0.7 port 22",
		});
		// Closed without a word (`errUnexpected`): the server's choice too.
		expect(
			heldConnectionEnd(
				HOLD,
				`${PRINTED}Connection closed by 100.64.0.7 port 22\n`,
				check,
			).kind,
		).toBe("refused");
		for (const lost of [
			"Connection to devbox port 22: Broken pipe",
			"Connection reset by 100.64.0.7 port 22",
			"Connection to devbox port 22 timed out",
			"ssh: connect to host devbox port 22: Network is unreachable",
		]) {
			expect(heldConnectionEnd(HOLD, `${PRINTED}${lost}\n`, check)).toEqual({
				kind: "lost",
				reason: lost,
			});
		}
	});

	it("latches ssh's read time-out after the hold: a second check not approved in time", () => {
		const timedOut = `${PRINTED}Connection to devbox port 22 timed out\n`;
		const after = heldConnectionEnd(AFTER, timedOut, check);
		expect(after.kind).toBe("refused");
		expect(after.kind === "refused" ? after.reason : "").toMatch(
			/checks every connection.*within the 45 s/u,
		);
		// On the hold, with no read timeout, it can only be the network.
		expect(heldConnectionEnd(HOLD, timedOut, check).kind).toBe("lost");
		// And the network going is the network going, after the hold too.
		for (const lost of [
			"Connection to devbox port 22: Broken pipe",
			"Connection reset by 100.64.0.7 port 22",
			"ssh: connect to host devbox port 22: Network is unreachable",
		]) {
			expect(heldConnectionEnd(AFTER, `${PRINTED}${lost}\n`, check).kind).toBe(
				"lost",
			);
		}
	});

	it("says headscale's refusal without its own done-line or the banner's #", () => {
		const headscale =
			"# Headscale SSH requires an additional check.\n# To authenticate, visit: https://headscale.example.org/register/abc\n# Authentication checked with Headscale SSH.\n";
		expect(
			heldConnectionEnd(
				HOLD,
				`${headscale}Connection closed by 100.64.0.9 port 22\n`,
				readTailscaleCheck(headscale),
			),
		).toEqual({
			kind: "refused",
			reason: "Connection closed by 100.64.0.9 port 22",
		});
	});

	it("keeps what came after a check out of the check, so it can be the reason", () => {
		const first = readTailscaleCheck(PRINTED);
		const withReject = readTailscaleCheck(`${PRINTED}# On-call only.\n`);
		expect(newCheck(undefined, first)).toEqual(first);
		// The same link with a rule's message after it: not a new check.
		expect(newCheck(first, withReject)).toBeUndefined();
		// A new link is.
		const again = readTailscaleCheck(
			`${PRINTED}# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/next\n`,
		);
		expect(newCheck(first, again)?.url).toBe(
			"https://login.tailscale.com/a/next",
		);
	});

	it("does not take a rule's reject that carries a link for a check sent again", () => {
		const first = readTailscaleCheck(PRINTED);
		const reject = `${PRINTED}# Tailscale SSH: this host requires you to log in via https://corp.example/help\n`;
		expect(newCheck(first, readTailscaleCheck(reject))).toBeUndefined();
		// And its words are the reason, not the check's.
		expect(
			heldConnectionEnd(
				HOLD,
				`${reject}Connection closed by 100.64.0.7 port 22\n`,
				first,
			),
		).toEqual({
			kind: "refused",
			reason:
				"Tailscale SSH: this host requires you to log in via https://corp.example/… Connection closed by 100.64.0.7 port 22",
		});
		// A check sent again on the same self-hosted server is one.
		const headscale = readTailscaleCheck(
			"# Headscale SSH requires an additional check.\n# To authenticate, visit: https://hs.example.org/register/1\n",
		);
		const again = readTailscaleCheck(
			"# Headscale SSH requires an additional check.\n# To authenticate, visit: https://hs.example.org/register/1\n# Headscale SSH requires an additional check.\n# To authenticate, visit: https://hs.example.org/register/2\n",
		);
		expect(newCheck(headscale, again)?.url).toBe(
			"https://hs.example.org/register/2",
		);
	});

	it("cuts a sign-in link to its host wherever it is said", () => {
		expect(withoutLinks("visit https://login.tailscale.com/a/1a2b3c now")).toBe(
			"visit https://login.tailscale.com/… now",
		);
	});

	it("leaves the sentence's own full stop and bracket after a link", () => {
		expect(withoutLinks("(see https://corp.example/help).")).toBe(
			"(see https://corp.example/…).",
		);
		expect(withoutLinks("at login.tailscale.com/a/x.")).toBe(
			"at login.tailscale.com/….",
		);
	});

	it("says the end when the check scrolled out of what was kept", () => {
		const chatter = Array.from(
			{ length: 50 },
			(_, i) => `debug1: chatter ${String(i)}`,
		).join("\n");
		expect(
			tailscaleRefusal(
				`${chatter}\n# This machine is for the on-call rotation only.\nConnection closed by 100.64.0.7 port 22\n`,
				check,
			),
		).toBe(
			"This machine is for the on-call rotation only. Connection closed by 100.64.0.7 port 22",
		);
	});

	it("cuts a Tailscale link written without its scheme too", () => {
		expect(withoutLinks("go to login.tailscale.com/a/1a2b3c to sign in")).toBe(
			"go to login.tailscale.com/… to sign in",
		);
	});

	it("is the latched rule's words, softened: ssh cannot tell a late approval from a quiet network", () => {
		const after = heldConnectionEnd(
			AFTER,
			`${PRINTED}Connection to devbox port 22 timed out\n`,
			check,
		);
		expect(after.kind === "refused" ? after.reason : "").toContain(
			"probably not approved",
		);
	});

	it("is a rule's own reject message when that is all there is", () => {
		expect(tailscaleRefusal("Go Away!\n", undefined)).toBe("Go Away!");
	});
});

describe("work raced with a machine's sign-in", () => {
	const WAITING: TailscaleSignIn = {
		kind: "waiting",
		host: "box",
		said: "",
	};

	it("is held at once when a sign-in stands, its rejection handled", async () => {
		const work = Promise.reject(new Error("never seen"));
		expect(
			await untilSignInStands(machineOfHost("box"), () => WAITING, work),
		).toEqual({
			kind: "held",
			signIn: WAITING,
		});
	});

	it("is held when the machine comes to wait while it runs", async () => {
		let standing: TailscaleSignIn | undefined = undefined;
		const work = new Promise<string>(() => {});
		const race = untilSignInStands(machineOfHost("box"), () => standing, work);
		// Another machine moving is not this one's.
		tailscaleSignInChanged(machineOfHost("other"));
		standing = WAITING;
		tailscaleSignInChanged(machineOfHost("box"));
		expect(await race).toEqual({ kind: "held", signIn: WAITING });
	});

	it("is the work's answer, or its failure, when nothing stands", async () => {
		expect(
			await untilSignInStands(
				machineOfHost("box"),
				() => undefined,
				Promise.resolve(3),
			),
		).toEqual({ kind: "done", value: 3 });
		await expect(
			untilSignInStands(
				machineOfHost("box"),
				() => undefined,
				Promise.reject(new Error("refused")),
			),
		).rejects.toThrow("refused");
	});
});

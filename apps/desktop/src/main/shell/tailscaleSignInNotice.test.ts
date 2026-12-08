import { describe, expect, it, vi } from "vitest";
import type { AppConditionWire } from "../../ipc/contract.js";
import type { RuntimeId } from "../runtime/runtime.js";
import type { TailscaleSignIn } from "../runtime/tailscaleCheck.js";
import { readTailscaleCheck } from "../runtime/tailscaleCheck.js";
import {
	openSignInPage,
	TailscaleSignInNotices,
	tailscaleSignInCondition,
	tailscaleSignInMachine,
	tailscaleSignInSource,
} from "./tailscaleSignInNotice.js";

const SAID = [
	"# Tailscale SSH requires an additional check.",
	"# To authenticate, visit: https://login.tailscale.com/a/1a2b3c",
].join("\n");

describe("a Tailscale sign-in's notice", () => {
	it("names the host, shows Tailscale's words, and offers the page and a way out", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			url: "https://login.tailscale.com/a/1a2b3c",
			said: SAID,
		});
		expect(condition.source).toBe("tailscale-sign-in-waiting:ssh:devbox");
		expect(condition.summary).toContain(
			"Tailscale のサインイン待ち: DevHub が接続する前に、devbox が再サインインを求めています。",
		);
		expect(condition.summary).toContain("devbox");
		expect(condition.detail).toBe(SAID);
		expect(condition.actions).toEqual([
			{ action: "open", label: "login.tailscale.com を開く" },
			{ action: "cancel", label: "キャンセル" },
		]);
		expect(condition.summary).not.toContain("not tailscale.com");
		// It waits on the person, so the clock does not put it away.
		expect(condition.stays).toBe(true);
	});

	it("says how long a second check on DevHub's own connection waits", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			url: "https://login.tailscale.com/a/again",
			said: SAID,
			withinSeconds: 45,
		});
		expect(condition.summary).toContain(
			"Tailscale のサインイン待ち: devbox が DevHub の接続をもう一度確認しています。45 秒以内に承認してください: それを過ぎると ssh は待ちません。",
		);
		expect(condition.summary).toContain("devbox");
	});

	it("says so when the page it opens is not Tailscale's", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			url: "https://headscale.example.org/register/abc",
			said: "# Headscale SSH requires an additional check.",
		});
		expect(condition.actions?.[0]).toEqual({
			action: "open",
			label: "headscale.example.org を開く",
		});
		expect(condition.summary).toContain(
			"tailscale.com ではなく headscale.example.org にあります",
		);
	});

	it("keeps a long host's end on the button, and names it whole in the warning", () => {
		const host = `login.tailscale.com.${"a".repeat(40)}.evil.example`;
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			url: `https://${host}/a/x`,
			said: "# Tailscale SSH requires an additional check.",
		});
		const label = condition.actions?.[0]?.label ?? "";
		expect(label).toContain("evil.example");
		expect(label.length).toBeLessThanOrEqual(" を開く".length + 40);
		expect(condition.summary).toContain(
			`tailscale.com ではなく ${host} にあります`,
		);
	});

	it("names a port on the button", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			url: "https://hs.example.org:8443/register/1",
			said: "# Headscale SSH requires an additional check.",
		});
		expect(condition.actions?.[0]?.label).toBe("hs.example.org:8443 を開く");
	});

	it("warns of a host that only calls itself Tailscale's, as the check is read", () => {
		const said =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com.evil.example/a/x";
		const check = readTailscaleCheck(said);
		expect(check?.url).toBe("https://login.tailscale.com.evil.example/a/x");
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			said,
			...(check?.url === undefined ? {} : { url: check.url }),
		});
		expect(condition.summary).toContain(
			"Tailscale のサインイン待ち: DevHub が接続する前に、devbox が再サインインを求めています。サインインページは tailscale.com ではなく login.tailscale.com.evil.example にあります: 自分のコントロールサーバーである場合だけ開いてください。",
		);
	});

	it("shows a link-less check's words with links cut, but a bare Tailscale link whole", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			said: "# Tailscale: sign in again at login.tailscale.com/a/abc (see http://intranet.example/help).",
		});
		expect(condition.detail).toContain("login.tailscale.com/a/abc");
		expect(condition.detail).toContain("http://intranet.example/…).");
		expect(condition.detail).not.toContain("/help");
	});

	it("logs a browser that could not open the page with the link cut", async () => {
		const errors: string[] = [];
		const spy = vi
			.spyOn(console, "error")
			.mockImplementation((line: unknown) => errors.push(String(line)));
		try {
			openSignInPage(
				"ssh:devbox",
				{
					tailscaleSignIn: () => ({
						kind: "waiting",
						host: "devbox",
						url: "https://login.tailscale.com/a/secret9",
						said: "",
					}),
				},
				(url) => Promise.reject(new Error(`no browser for ${url}`)),
			);
			await new Promise((resolve) => setTimeout(resolve, 0));
		} finally {
			spy.mockRestore();
		}
		expect(errors.join("\n")).toContain("https://login.tailscale.com/…");
		expect(errors.join("\n")).not.toContain("secret9");
	});

	it("says what Tailscale said when there is no link in it", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "waiting",
			host: "devbox",
			said: "Tailscale: check required",
		});
		expect(condition.detail).toContain("Tailscale: check required");
		expect(condition.detail).toContain(
			"サインインのリンクが見つかりませんでした",
		);
		expect(condition.actions?.map((each) => each.action)).toEqual(["cancel"]);
	});

	it("says a sign-in that did not finish, with its reason, and offers it again", () => {
		const condition = tailscaleSignInCondition("ssh:devbox", {
			kind: "failed",
			host: "devbox",
			reason: "tailscale: failed to fetch next SSH action",
		});
		expect(condition.summary).toContain(
			"devbox への接続を中止しました: Tailscale の サインインが完了しませんでした。",
		);
		expect(condition.detail).toBe("tailscale: failed to fetch next SSH action");
		expect(condition.actions?.map((each) => each.action)).toEqual(["retry"]);
		expect(condition.stays).toBe(true);
		// Its own slot: putting the waiting notice away does not hide this.
		expect(condition.source).toBe("tailscale-sign-in-failed:ssh:devbox");
	});

	it("reads its machine back from its source, and nobody else's", () => {
		expect(
			tailscaleSignInMachine(tailscaleSignInSource("ssh:devbox", "waiting")),
		).toBe("ssh:devbox");
		expect(
			tailscaleSignInMachine(tailscaleSignInSource("ssh:devbox", "failed")),
		).toBe("ssh:devbox");
		expect(tailscaleSignInMachine("machine:ssh:devbox")).toBeUndefined();
	});
});

describe("the Tailscale sign-in notices, from the machines", () => {
	function holder(id: RuntimeId, signIn: TailscaleSignIn | undefined) {
		return {
			id,
			signIn,
			tailscaleSignIn() {
				return this.signIn;
			},
			cancelTailscaleSignIn: vi.fn(),
			retryTailscaleSignIn: vi.fn(() => Promise.resolve()),
		};
	}
	const WAITING: TailscaleSignIn = {
		kind: "waiting",
		host: "devbox",
		url: "https://login.tailscale.com/a/1a2b3c",
		said: SAID,
	};

	function notices(holders: ReturnType<typeof holder>[]) {
		const set: AppConditionWire[] = [];
		const opened: string[] = [];
		const machines = [...holders];
		const stood: RuntimeId[] = [];
		const unreachable: [RuntimeId, unknown][] = [];
		const notices = new TailscaleSignInNotices({
			holders: () => machines,
			set: (condition) => set.push(condition),
			openExternal: (url) => {
				opened.push(url);
				return Promise.resolve();
			},
			standing: (machine) => stood.push(machine),
			unreachable: (machine, failure) => unreachable.push([machine, failure]),
		});
		return { notices, set, opened, machines, stood, unreachable };
	}

	it("moves a notice from waiting to failed, and takes one down with its machine", () => {
		const devbox = holder("ssh:devbox", WAITING);
		const { notices, set, machines } = notices_(devbox);
		notices.reconcile();
		expect(
			set.map((each) => [each.source, each.summary !== undefined]),
		).toEqual([["tailscale-sign-in-waiting:ssh:devbox", true]]);
		devbox.signIn = { kind: "failed", host: "devbox", reason: "cancelled" };
		set.length = 0;
		notices.reconcile();
		// The failure's slot up, the waiting one's down: two slots, so putting
		// one away does not hide the other.
		expect(
			set.map((each) => [each.source, each.summary !== undefined]),
		).toEqual([
			["tailscale-sign-in-failed:ssh:devbox", true],
			["tailscale-sign-in-waiting:ssh:devbox", false],
		]);
		set.length = 0;
		machines.splice(0);
		notices.reconcile();
		expect(set).toEqual([{ source: "tailscale-sign-in-failed:ssh:devbox" }]);
	});

	it("opens the link it holds, and only an https one, and only for its own source", () => {
		const devbox = holder("ssh:devbox", WAITING);
		const { notices, opened } = notices_(devbox);
		notices.action("tailscale-sign-in-waiting:ssh:devbox", "open");
		expect(opened).toEqual(["https://login.tailscale.com/a/1a2b3c"]);
		devbox.signIn = { ...WAITING, url: "http://login.tailscale.com/a/plain" };
		notices.action("tailscale-sign-in-waiting:ssh:devbox", "open");
		devbox.signIn = { kind: "waiting", host: "devbox", said: SAID };
		notices.action("tailscale-sign-in-waiting:ssh:devbox", "open");
		notices.action("machine:ssh:devbox", "open");
		notices.action("tailscale-sign-in-waiting:ssh:elsewhere", "open");
		notices.action("tailscale-sign-in-waiting:ssh:devbox", "format-disk");
		expect(opened).toEqual(["https://login.tailscale.com/a/1a2b3c"]);
		notices.action("tailscale-sign-in-waiting:ssh:devbox", "cancel");
		notices.action("tailscale-sign-in-failed:ssh:devbox", "retry");
		expect(devbox.cancelTailscaleSignIn).toHaveBeenCalledTimes(1);
		expect(devbox.retryTailscaleSignIn).toHaveBeenCalledTimes(1);
	});

	it("answers a Sign In Again that could not reach the machine, once", async () => {
		const failed: TailscaleSignIn = {
			kind: "failed",
			host: "devbox",
			reason: "cancelled",
		};
		const devbox = holder("ssh:devbox", failed);
		const refused = new Error("d に到達できませんevbox: Connection refused。");
		devbox.retryTailscaleSignIn.mockImplementation(() => {
			devbox.signIn = undefined;
			return Promise.reject(refused);
		});
		const made = notices([devbox]);
		made.notices.reconcile();
		made.notices.action("tailscale-sign-in-failed:ssh:devbox", "retry");
		made.notices.reconcile();
		// The notice the press was on is gone and nothing latched in its
		// place: the press's own failure is what answers it.
		expect(made.set.at(-1)?.summary).toBeUndefined();
		await vi.waitFor(() => {
			expect(made.unreachable).toEqual([["ssh:devbox", refused]]);
		});
	});

	it("takes down only the notice whose sign-in ended, with two waiting at once", () => {
		const devbox = holder("ssh:devbox", WAITING);
		const other = holder("ssh:other", { ...WAITING, host: "other" });
		const { notices, set } = notices_(devbox, other);
		notices.reconcile();
		expect(set.map((each) => each.source).sort()).toEqual([
			"tailscale-sign-in-waiting:ssh:devbox",
			"tailscale-sign-in-waiting:ssh:other",
		]);
		set.length = 0;
		other.signIn = undefined;
		notices.reconcile();
		expect(
			set.map((each) => [each.source, each.summary !== undefined]),
		).toEqual([
			["tailscale-sign-in-waiting:ssh:devbox", true],
			["tailscale-sign-in-waiting:ssh:other", false],
		]);
	});

	it("puts a standing notice the person put away up again when they go to its machine", () => {
		const devbox = holder("ssh:devbox", WAITING);
		const quiet = holder("ssh:quiet", undefined);
		const { notices, set } = notices_(devbox, quiet);
		notices.reconcile();
		set.length = 0;
		// On screen: going there leaves it as it is — no blink, no second
		// entry in the center.
		notices.again("ssh:devbox");
		expect(set).toEqual([]);
		// Put away by the person, then the person goes there: down and up,
		// since a notice put away is kept from a repeat and a slot taken
		// down first is news again. Once.
		notices.retired(
			"condition\u0000tailscale-sign-in-waiting:ssh:devbox",
			"person",
		);
		notices.again("ssh:devbox");
		notices.again("ssh:devbox");
		expect(
			set.map((each) => [each.source, each.summary !== undefined]),
		).toEqual([
			["tailscale-sign-in-waiting:ssh:devbox", false],
			["tailscale-sign-in-waiting:ssh:devbox", true],
		]);
		// Not finished, the same; the failure's own slot is what was put away.
		devbox.signIn = { kind: "failed", host: "devbox", reason: "cancelled" };
		notices.reconcile();
		set.length = 0;
		notices.retired(
			"condition\u0000tailscale-sign-in-failed:ssh:devbox",
			"person",
		);
		notices.again("ssh:devbox");
		expect(
			set.map((each) => [each.source, each.summary !== undefined]),
		).toEqual([
			["tailscale-sign-in-failed:ssh:devbox", false],
			["tailscale-sign-in-failed:ssh:devbox", true],
		]);
		// A machine with nothing standing has nothing to put back, and a
		// notice taken down by its source is not one the person put away.
		set.length = 0;
		notices.retired(
			"condition\u0000tailscale-sign-in-failed:ssh:devbox",
			"source",
		);
		notices.again("ssh:devbox");
		notices.again("ssh:quiet");
		notices.again("ssh:nowhere");
		expect(set).toEqual([]);
	});

	it("stands in for the machine's not-answering notice while it stands", () => {
		const devbox = holder("ssh:devbox", WAITING);
		const quiet = holder("ssh:quiet", undefined);
		const { notices, stood } = notices_(devbox, quiet);
		notices.reconcile();
		expect(stood).toEqual(["ssh:devbox"]);
		expect(notices.stands("ssh:devbox")).toBe(true);
		expect(notices.stands("ssh:quiet")).toBe(false);
		devbox.signIn = undefined;
		expect(notices.stands("ssh:devbox")).toBe(false);
	});

	const notices_ = (...holders: ReturnType<typeof holder>[]) =>
		notices(holders);
});

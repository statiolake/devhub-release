import { nextMoment } from "../../model/waiting.testKit.js";
import type { MachineId } from "../../model/machineId.js";
import { describe, expect, it, vi } from "vitest";
import type { TailscaleSignIn } from "../runtime/tailscaleCheck.js";
import { readTailscaleCheck } from "../runtime/tailscaleCheck.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import { NoticeBoard } from "./noticeBoard.js";
import {
	openSignInPage,
	TailscaleSignInNotices,
	tailscaleSignInNotice,
} from "./tailscaleSignInNotice.js";
import { machineOfHost, machineId } from "../../model/machineId.js";

const NO_BUTTONS = {
	open: () => undefined,
	cancel: () => undefined,
	retry: () => undefined,
};

/** The notice, with its buttons as their labels. */
function tailscaleSignInCondition(machine: MachineId, signIn: TailscaleSignIn) {
	const said = tailscaleSignInNotice(machine, signIn, NO_BUTTONS);
	return {
		...said.notice,
		bound: said.bound,
		labels: (said.notice.actions ?? []).map((action) => action.label),
	};
}

const SAID = [
	"# Tailscale SSH requires an additional check.",
	"# To authenticate, visit: https://login.tailscale.com/a/1a2b3c",
].join("\n");

describe("a Tailscale sign-in's notice", () => {
	it("names the host, shows Tailscale's words, and offers the page and a way out", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			url: "https://login.tailscale.com/a/1a2b3c",
			said: SAID,
		});
		expect(condition.key).toBe("tailscale-sign-in-waiting:ssh:devbox");
		expect(condition.summary).toBe(
			"devbox に接続するには、Tailscale への再サインインが必要です。",
		);
		// Tailscale's own words are not the sentence: they are copied.
		expect(condition.detail).toBeUndefined();
		expect(condition.technical).toBe(SAID);
		// The notice's own answer, the page, is the last button.
		expect(condition.labels).toEqual([
			"キャンセル",
			"login.tailscale.com を開く",
		]);
		// Nothing failed: it waits on the person, and is on screen while it
		// does.
		expect(condition.level).toBe("info");
		expect(condition.bound).toBe(true);
	});

	it("says how long a second check on DevHub's own connection waits", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			url: "https://login.tailscale.com/a/again",
			said: SAID,
			withinSeconds: 45,
		});
		expect(condition.summary).toBe(
			"devbox が Tailscale で DevHub の接続を確認しています。",
		);
		expect(condition.detail).toBe(
			"45 秒以内に承認してください。それを過ぎると接続を中止します。",
		);
	});

	it("says so when the page it opens is not Tailscale's", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			url: "https://headscale.example.org/register/abc",
			said: "# Headscale SSH requires an additional check.",
		});
		expect(condition.labels.at(-1)).toBe("headscale.example.org を開く");
		expect(condition.detail).toContain(
			"tailscale.com ではなく headscale.example.org にあります",
		);
	});

	it("keeps a long host's end on the button, and names it whole in the warning", () => {
		const host = `login.tailscale.com.${"a".repeat(40)}.evil.example`;
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			url: `https://${host}/a/x`,
			said: "# Tailscale SSH requires an additional check.",
		});
		const label = condition.labels.at(-1) ?? "";
		expect(label).toContain("evil.example");
		expect(label.length).toBeLessThanOrEqual(" を開く".length + 40);
		expect(condition.detail).toContain(
			`tailscale.com ではなく ${host} にあります`,
		);
	});

	it("names a port on the button", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			url: "https://hs.example.org:8443/register/1",
			said: "# Headscale SSH requires an additional check.",
		});
		expect(condition.labels.at(-1)).toBe("hs.example.org:8443 を開く");
	});

	it("warns of a host that only calls itself Tailscale's, as the check is read", () => {
		const said =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com.evil.example/a/x";
		const check = readTailscaleCheck(said);
		expect(check?.url).toBe("https://login.tailscale.com.evil.example/a/x");
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			said,
			...(check?.url === undefined ? {} : { url: check.url }),
		});
		expect(condition.detail).toBe(
			"サインインページは tailscale.com ではなく login.tailscale.com.evil.example にあります。自分のコントロールサーバーである場合だけ開いてください。",
		);
	});

	it("shows a link-less check's words with links cut, but a bare Tailscale link whole", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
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
				machineId("ssh:devbox"),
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
			await nextMoment();
		} finally {
			spy.mockRestore();
		}
		expect(errors.join("\n")).toContain("https://login.tailscale.com/…");
		expect(errors.join("\n")).not.toContain("secret9");
	});

	it("says what Tailscale said when there is no link in it", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "waiting",
			host: "devbox",
			said: "Tailscale: check required",
		});
		expect(condition.detail).toContain("Tailscale: check required");
		expect(condition.detail).toContain(
			"サインインのリンクを読み込めませんでした",
		);
		expect(condition.labels).toEqual(["キャンセル"]);
	});

	it("says a sign-in that did not finish, with its reason, and offers it again", () => {
		const condition = tailscaleSignInCondition(machineOfHost("devbox"), {
			kind: "failed",
			host: "devbox",
			reason: "tailscale: failed to fetch next SSH action",
		});
		expect(condition.summary).toBe(
			"devbox への接続を中止しました: Tailscale のサインインが完了しませんでした。",
		);
		expect(condition.technical).toBe(
			"tailscale: failed to fetch next SSH action",
		);
		expect(condition.labels).toEqual(["再サインイン"]);
		// Its own key: putting the waiting notice away does not hide this.
		expect(condition.key).toBe("tailscale-sign-in-failed:ssh:devbox");
	});
});

describe("the Tailscale sign-in notices, from the machines", () => {
	function holder(id: MachineId, signIn: TailscaleSignIn | undefined) {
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

	/** The sign-ins onto a notice board, as the controller wires them. */
	function notices(holders: ReturnType<typeof holder>[]) {
		const opened: string[] = [];
		const machines = [...holders];
		const stood: MachineId[] = [];
		const unreachable: [MachineId, unknown][] = [];
		const board = new NoticeBoard({
			changed: () => undefined,
			journal: new NoticeJournal({ write: () => undefined }),
			copy: () => undefined,
		});
		const notices = new TailscaleSignInNotices({
			holders: () => machines,
			failed: (list) => {
				board.standing("tailscale-failed", list);
			},
			waiting: (list) => {
				board.conditions("tailscale", list);
			},
			again: (key) => {
				board.again(key);
			},
			openExternal: (url) => {
				opened.push(url);
				return Promise.resolve();
			},
			standing: (machine) => stood.push(machine),
			unreachable: (machine, failure) => unreachable.push([machine, failure]),
		});
		/** What is on screen: each toast's words, oldest first. */
		const shown = () => board.toasts().map((toast) => toast.summary);
		/** Press the button labelled `label` on the toast that says `about`. */
		const press = (about: string, label: string) => {
			const toast = board.toasts().find((each) => each.summary.includes(about));
			if (toast === undefined) throw new Error(`no toast about ${about}`);
			board.act(
				toast.id,
				toast.actions!.findIndex((one) => one.label === label),
			);
		};
		return {
			notices,
			board,
			shown,
			press,
			opened,
			machines,
			stood,
			unreachable,
		};
	}
	it("moves a notice from waiting to failed, and takes one down with its machine", () => {
		const devbox = holder(machineOfHost("devbox"), WAITING);
		const { notices, board, shown, machines } = notices_(devbox);
		notices.reconcile();
		expect(shown()).toEqual([
			expect.stringContaining("再サインインが必要です"),
		]);
		devbox.signIn = { kind: "failed", host: "devbox", reason: "cancelled" };
		notices.reconcile();
		// The failure's own toast up, the waiting one's down: two keys, so
		// putting one away does not hide the other.
		expect(shown()).toEqual([expect.stringContaining("接続を中止しました")]);
		expect(board.history().map((entry) => entry.summary)).toEqual([
			expect.stringContaining("接続を中止しました"),
		]);
		machines.splice(0);
		notices.reconcile();
		expect(shown()).toEqual([]);
		expect(board.holds("tailscale-sign-in-failed:ssh:devbox")).toBe(false);
	});

	it("is one toast while it stands, however often the machines move", () => {
		const devbox = holder(machineOfHost("devbox"), WAITING);
		const { notices, shown } = notices_(devbox);
		for (let round = 0; round < 5; round += 1) notices.reconcile();
		expect(shown()).toHaveLength(1);
	});

	it("opens the link it holds, and only an https one", () => {
		const devbox = holder(machineOfHost("devbox"), WAITING);
		const { notices, press, opened } = notices_(devbox);
		notices.reconcile();
		press("再サインインが必要です", "login.tailscale.com を開く");
		expect(opened).toEqual(["https://login.tailscale.com/a/1a2b3c"]);
		// Read from the machine when pressed, never kept in the notice.
		devbox.signIn = { ...WAITING, url: "http://login.tailscale.com/a/plain" };
		press("再サインインが必要です", "login.tailscale.com を開く");
		expect(opened).toEqual(["https://login.tailscale.com/a/1a2b3c"]);
		press("再サインインが必要です", "キャンセル");
		expect(devbox.cancelTailscaleSignIn).toHaveBeenCalledTimes(1);
		devbox.signIn = { kind: "failed", host: "devbox", reason: "cancelled" };
		notices.reconcile();
		press("接続を中止しました", "再サインイン");
		expect(devbox.retryTailscaleSignIn).toHaveBeenCalledTimes(1);
	});

	it("answers a Sign In Again that could not reach the machine, once", async () => {
		const failed: TailscaleSignIn = {
			kind: "failed",
			host: "devbox",
			reason: "cancelled",
		};
		const devbox = holder(machineOfHost("devbox"), failed);
		const refused = new Error("d に到達できませんevbox: Connection refused。");
		devbox.retryTailscaleSignIn.mockImplementation(() => {
			devbox.signIn = undefined;
			return Promise.reject(refused);
		});
		const made = notices([devbox]);
		made.notices.reconcile();
		made.press("接続を中止しました", "再サインイン");
		made.notices.reconcile();
		// The notice the press was on is gone and nothing latched in its
		// place: the press's own failure is what answers it.
		expect(made.shown()).toEqual([]);
		await vi.waitFor(() => {
			expect(made.unreachable).toEqual([["ssh:devbox", refused]]);
		});
	});

	it("takes down only the notice whose sign-in ended, with two waiting at once", () => {
		const devbox = holder(machineOfHost("devbox"), WAITING);
		const other = holder(machineOfHost("other"), { ...WAITING, host: "other" });
		const { notices, shown } = notices_(devbox, other);
		notices.reconcile();
		expect(shown()).toEqual([
			expect.stringContaining("devbox"),
			expect.stringContaining("other"),
		]);
		other.signIn = undefined;
		notices.reconcile();
		expect(shown()).toEqual([expect.stringContaining("devbox")]);
	});

	it("keeps a waiting sign-in there while it waits: the person puts it away for as long as it waits, and the history never takes it", () => {
		const devbox = holder(machineOfHost("devbox"), WAITING);
		const { notices, board, shown } = notices_(devbox);
		notices.reconcile();
		const [toast] = board.toasts();
		expect(toast?.bound).toBe(true);
		// The timer never takes it.
		board.hide(toast?.id ?? -1, "timeout");
		expect(shown()).toHaveLength(1);
		// The person does (the close every notice has, noticeBoard rule 9):
		// away while it still waits, and not an entry of the history.
		board.hide(toast?.id ?? -1, "person");
		board.readAll();
		expect(shown()).toEqual([]);
		notices.reconcile();
		expect(shown()).toEqual([]);
		expect(board.history()).toEqual([]);
		devbox.signIn = undefined;
		notices.reconcile();
		expect(shown()).toEqual([]);
		expect(board.history()).toEqual([]);
	});

	it("puts a failed sign-in the person put away up again when they go to its machine", () => {
		const devbox = holder(machineOfHost("devbox"), {
			kind: "failed",
			host: "devbox",
			reason: "cancelled",
		});
		const quiet = holder(machineOfHost("quiet"), undefined);
		const { notices, board, shown } = notices_(devbox, quiet);
		notices.reconcile();
		// On screen: going there leaves it as it is — one toast.
		notices.again(machineOfHost("devbox"));
		expect(shown()).toHaveLength(1);
		// Put away by the person, it stays away while the machines move…
		const [toast] = board.toasts();
		board.hide(toast?.id ?? -1, "person");
		notices.reconcile();
		expect(shown()).toEqual([]);
		// …and comes back, once, when the person goes there.
		notices.again(machineOfHost("devbox"));
		notices.again(machineOfHost("devbox"));
		expect(shown()).toHaveLength(1);
		expect(board.toasts()[0]?.id).toBe(toast?.id);
		// Cleared from the history too, it still did not finish.
		board.hide(toast?.id ?? -1, "person");
		board.clear();
		notices.reconcile();
		expect(shown()).toEqual([]);
		notices.again(machineOfHost("devbox"));
		expect(shown()).toHaveLength(1);
		// A machine with nothing standing has nothing to put back.
		notices.again(machineOfHost("quiet"));
		notices.again(machineOfHost("nowhere"));
		expect(shown()).toHaveLength(1);
	});

	it("stands in for the machine's not-answering notice while it stands", () => {
		const devbox = holder(machineOfHost("devbox"), WAITING);
		const quiet = holder(machineOfHost("quiet"), undefined);
		const { notices, stood } = notices_(devbox, quiet);
		notices.reconcile();
		expect(stood).toEqual(["ssh:devbox"]);
		expect(notices.stands(machineOfHost("devbox"))).toBe(true);
		expect(notices.stands(machineOfHost("quiet"))).toBe(false);
		devbox.signIn = undefined;
		expect(notices.stands(machineOfHost("devbox"))).toBe(false);
	});

	const notices_ = (...holders: ReturnType<typeof holder>[]) =>
		notices(holders);
});

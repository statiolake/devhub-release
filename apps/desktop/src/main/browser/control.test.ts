import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { questionsFor } from "../questions/questions.testKit.js";
import {
	fromHere,
	controlOf,
	fakeBrowser,
	hostFor,
} from "./browserHost.testKit.js";
import { tellHelp } from "../cli/tell/command.js";
import { NotTheAgentsTurn } from "./control.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const NOT_GRANTED = "not granted";

describe("who has the browser", () => {
	/** A browser's control, and Agent a1's view of it while `granted` says. */
	const control = (granted = true) => {
		const state = { granted };
		const shared = controlOf();
		const agent = shared.forAgent(anAgentId("a1"), () =>
			state.granted ? undefined : NOT_GRANTED,
		);
		return { shared, agent, state };
	};

	it("puts DevHub's browser first in --help for a look at a page", () => {
		const help = tellHelp(["browser"]);
		expect(help).toContain(
			"Web ページやローカルの開発サーバーを見る・撮るときは、このブラウザを使う。\n  Playwright や puppeteer を入れたり、ブラウザのスクリプトを書いたりしない。",
		);
		expect(help).toContain("    browser wait-for --load\n");
		expect(help).toContain("自分のブラウザを代わりに使わない");
		// The help's column wraps: read with no spaces.
		expect(help.replace(/\s+/gu, "")).toContain(
			"サイトの中はsnapshotとclickでたどり、URLを推測しない",
		);
	});

	it("refuses an Agent without a grant, by its own view, until it has one", async () => {
		const { agent: off, state } = control(false);
		expect(off.state().off).toBe(true);
		await expect(off.act("click", async () => "done")).rejects.toThrow(
			NOT_GRANTED,
		);
		await expect(
			off.held("Runtime.evaluate", async () => "done"),
		).rejects.toThrow(NOT_GRANTED);
		expect(() => off.ask("2FA")).toThrow(NotTheAgentsTurn);
		state.granted = true;
		await expect(off.act("click", async () => "done")).resolves.toBe("done");
	});

	it("is each Agent's own: one without a grant is refused while another acts", async () => {
		const shared = controlOf();
		const one = shared.forAgent(anAgentId("a1"), () => undefined);
		const two = shared.forAgent(anAgentId("a2"), () => NOT_GRANTED);
		await expect(one.act("click", async () => "ok")).resolves.toBe("ok");
		await expect(two.act("click", async () => "ok")).rejects.toThrow(
			NOT_GRANTED,
		);
	});

	it("is the person's only at the take-over, never by an act under way, and refuses the CLI until handed back", async () => {
		const { shared, agent: browser } = control();
		let release!: () => void;
		const running = browser.act(
			"click",
			() => new Promise<void>((done) => (release = done)),
		);
		expect(browser.state().holder).toBe("agent");
		expect(browser.state().lastAction).toBe("click");
		shared.takeOver();
		release();
		await running;
		expect(browser.state().holder).toBe("person");
		await expect(browser.act("type", async () => undefined)).rejects.toThrow(
			/引き継いで使っている/,
		);
		shared.handBack();
		await expect(browser.act("type", async () => "ok")).resolves.toBe("ok");
	});

	it("tells each Agent whose ask the person has it for", async () => {
		const { shared } = control();
		const one = shared.forAgent(anAgentId("a1"), () => undefined);
		const two = shared.forAgent(anAgentId("a2"), () => undefined);
		const asking = one.ask("サインインして");
		expect(one.refusal()).toMatch(/^あなたの頼みで、/u);
		expect(two.refusal()).toMatch(/^ほかのエージェントの頼みで、/u);
		shared.handBack();
		await asking;
	});

	it("holds a CDP command while the person has it, and runs it when they hand back", async () => {
		const { shared, agent: browser } = control();
		shared.takeOver();
		let ran = false;
		const held = browser.held("Input.dispatchMouseEvent", async () => {
			ran = true;
		});
		await Promise.resolve();
		expect(ran).toBe(false);
		shared.handBack();
		await held;
		expect(ran).toBe(true);
	});

	it("answers an ask with the hand-back, the person's words, or the Agent's grant going", async () => {
		const { shared, agent: browser, state } = control();
		const handed = browser.ask("Enter the code");
		expect(browser.state()).toMatchObject({
			holder: "person",
			ask: { text: "Enter the code", agentId: "a1" },
		});
		shared.handBack();
		await expect(handed).resolves.toEqual({
			kind: "answered",
			word: "handed-back",
		});
		const declined = browser.ask("Solve the captcha");
		shared.decline("it keeps failing");
		await expect(declined).resolves.toEqual({
			kind: "answered",
			word: "declined",
			text: "it keeps failing",
		});
		const cut = browser.ask("Enter the code");
		state.granted = false;
		shared.switchOff(anAgentId("a1"));
		await expect(cut).resolves.toEqual({
			kind: "unanswered",
			why: "withdrawn",
		});
		expect(browser.state()).toMatchObject({ off: true, holder: "agent" });
	});

	it("takes an ask down with the last pane, and gives the browser back; the person's take-over stays", async () => {
		const { shared, agent: browser } = control();
		const asked = browser.ask("Enter the code");
		shared.paneClosed();
		await expect(asked).resolves.toEqual({
			kind: "unanswered",
			why: "withdrawn",
		});
		expect(browser.state().holder).toBe("agent");
		shared.takeOver();
		shared.paneClosed();
		expect(browser.state().holder).toBe("person");
	});

	it("stands in the one list of questions, named by its Agent, and only the pane answers it", () => {
		const { questions } = questionsFor();
		void controlOf(questions).ask("Enter the code", anAgentId("a1"));
		expect(questions.standing()).toMatchObject([
			{
				who: { kind: "named", name: "Agent a1" },
				what: "Enter the code",
				pane: { kind: "ask" },
			},
		]);
		expect(questions.standing()[0]!.cliRefusal).toContain("ブラウザのペーン");
	});

	it("switching one Agent off leaves another's ask and the person's take-over alone", async () => {
		const shared = controlOf();
		const other = shared.forAgent(anAgentId("a2"), () => undefined);
		const asked = other.ask("Enter the code");
		let settled = false;
		void asked.then(() => (settled = true));
		shared.switchOff(anAgentId("a1"));
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(shared.state().holder).toBe("person");
		shared.handBack();
		await expect(asked).resolves.toEqual({
			kind: "answered",
			word: "handed-back",
		});
	});

	it("knows which Agent asks, and declines only that ask by name and time (a browser_handover's answer)", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData, { agents: { a1: "w1", a2: "w1" } });
		host.agents.setGrant(anAgentId("a1"), "private", true);
		const browser = fakeBrowser(host, aWorkspaceId("w1"));
		expect(host.agents.askOf(anAgentId("a1"))).toBeUndefined();
		const asked = browser.ask("Sign in to the console", anAgentId("a1"));
		const ask = host.agents.askOf(anAgentId("a1"));
		expect(ask).toMatchObject({
			text: "Sign in to the console",
			workspaceId: "w1",
			url: "",
		});
		// Another Agent of the Workspace is not the one waiting.
		expect(host.agents.askOf(anAgentId("a2"))).toBeUndefined();
		// An older ask's decline reaches nothing; the one asked is declined.
		expect(host.agents.declineAsk(anAgentId("a1"), ask!.since - 1, "no")).toBe(
			false,
		);
		expect(host.agents.declineAsk(anAgentId("a2"), ask!.since, "no")).toBe(
			false,
		);
		expect(host.agents.declineAsk(anAgentId("a1"), ask!.since, "not now")).toBe(
			true,
		);
		await expect(asked).resolves.toEqual({
			kind: "answered",
			word: "declined",
			text: "not now",
		});
		expect(host.agents.askOf(anAgentId("a1"))).toBeUndefined();
		expect(browser.state().holder).toBe("agent");
	});

	it("withdraws an ask whose asking command went away (interrupted, killed): the question goes, the browser stays the person's", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData);
		host.agents.setGrant(anAgentId("a1"), "private", true);
		const browser = fakeBrowser(host, aWorkspaceId("w1"));
		const gone = new AbortController();
		const asked = host.agents.run(
			anAgentId("a1"),
			{ verb: "ask", text: "Sign in" },
			{ ...fromHere, gone: gone.signal },
		);
		await Promise.resolve();
		expect(host.agents.askOf(anAgentId("a1"))).toMatchObject({
			text: "Sign in",
		});
		gone.abort();
		await expect(asked).rejects.toThrow(/頼みは取り下げた/u);
		expect(host.agents.askOf(anAgentId("a1"))).toBeUndefined();
		expect(browser.state().ask).toBeUndefined();
		// The person may be in the middle of it: they keep the browser.
		expect(browser.state().holder).toBe("person");
		expect(host.chrome(aWorkspaceId("w1")).ask).toBeUndefined();
	});

	it("withdraws an ask whose Agent went (closed, stopped)", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData);
		host.agents.setGrant(anAgentId("a1"), "private", true);
		const browser = fakeBrowser(host, aWorkspaceId("w1"));
		const asked = host.agents.run(
			anAgentId("a1"),
			{ verb: "ask", text: "Solve the captcha" },
			fromHere,
		);
		await Promise.resolve();
		expect(host.agents.askOf(anAgentId("a1"))).toBeDefined();
		host.agents.gone(anAgentId("a1"));
		await expect(asked).rejects.toThrow(/頼みは取り下げた/u);
		expect(host.agents.askOf(anAgentId("a1"))).toBeUndefined();
		expect(browser.state().ask).toBeUndefined();
	});

	it("refuses a held command when its Agent is switched off, rather than running it later", async () => {
		const { shared, agent: browser, state } = control();
		shared.takeOver();
		const held = browser.held("Page.navigate", async () => "ran");
		state.granted = false;
		shared.switchOff(anAgentId("a1"));
		await expect(held).rejects.toThrow(NOT_GRANTED);
	});
});

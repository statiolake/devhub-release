import { anAgentId, aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { AgentId, PageId } from "../../model/ids.js";
import { aKeptTab, keptWith } from "./browserFile.testKit.js";
import type { BrowserGrant } from "../../model/grants.js";
import type { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

vi.mock("../electron.js", () => ({ electron: {} }));

import { FULL_SESSION, ownerOf } from "../../model/browserContainer.js";
import type { BrowserCommandId } from "../../model/browserCommands.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { holding, hostFor } from "./browserHost.testKit.js";
import { AgentBrowser } from "./agentBrowser.js";
import type { PageDialog } from "./pageDialogs.js";
import type { BrowserFileChooser } from "./types.js";
import {
	browser,
	FakeContents,
	fakePage,
	fakePages,
	openOf,
	quietBrowser,
	aSession,
} from "./containers.testKit.js";
import { linkMenuTemplate, WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import { fakeOf } from "../../model/fake.testKit.js";

const PRIVATE: readonly BrowserGrant[] = ["private"];
const BOTH: readonly BrowserGrant[] = ["full_session", "private"];

describe("containers", () => {
	it("opens a tab for an Agent at the web or a blank page only, in every container", async () => {
		const { impl } = browser();
		const opened = vi.spyOn(impl, "openTab");
		const view = new AgentBrowser(impl, () => BOTH, {
			id: anAgentId("a"),
			label: "A",
		});
		for (const url of [
			"file:///etc/hosts",
			"devhub:workspace",
			"devhub-app://shell/index.html",
			"chrome://settings",
			"javascript:alert(1)",
			"data:text/html,x",
			"",
		])
			for (const where of [
				{},
				{ named: "full" },
				{ named: "x" },
				{ incognito: true },
			])
				await expect(view.openTab(url, where), url).rejects.toThrow(
					/http\(s\)/u,
				);
		expect(opened).not.toHaveBeenCalled();
		await view.openTab("about:blank");
		expect(opened).toHaveBeenCalledOnce();
	});

	it("a secret one goes with its last tab, a page or a popup that ended by itself too: released, wiped, its pictures told", async () => {
		const { impl, cleared } = browser();
		const opener = await impl.openTab("about:blank", { incognito: true });
		const { container } = opener;
		const gone = impl.containers.gone(container)!;
		const popup = new FakeContents(opener.contents.session);
		fakePage(opener).emit("did-create-window", {
			webContents: popup,
			isVisible: () => true,
			isDestroyed: () => false,
		});
		const ends = (page: FakeContents) => {
			page.destroyed = true;
			page.emit("destroyed");
		};
		ends(fakePage(opener));
		expect(impl.tabs()).toHaveLength(1);
		expect([gone.aborted, cleared]).toEqual([false, []]);
		ends(popup);
		expect(impl.tabs()).toEqual([]);
		expect([gone.aborted, cleared]).toEqual([true, [container.number]]);
		// Its number is another container's now.
		const next = await impl.openTab("about:blank", { incognito: true });
		expect(next.container.number).toBe(container.number);
		expect(impl.containers.gone(container)!.aborted).toBe(true);
		expect(impl.containers.gone(next.container)!.aborted).toBe(false);
		expect(impl.containers.gone(FULL_SESSION)).toBeUndefined();
	});

	it("says in the log that a secret one was not wiped, and nothing of its pages", async () => {
		const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { impl } = browser();
		const tab = await impl.openTab("https://secret.example/", {
			incognito: true,
		});
		const { session } = impl.containers.profileOf(tab.container);
		vi.spyOn(session, "clearStorageData").mockRejectedValue(new Error("busy"));
		impl.closeTab(tab.id);
		await vi.waitFor(() => expect(said).toHaveBeenCalledOnce());
		expect(said.mock.calls[0]).toEqual([
			expect.stringMatching(/container 1 .* was not wiped.*busy/u),
		]);
		expect(String(said.mock.calls[0])).not.toContain("secret.example");
		said.mockRestore();
	});

	it("the next and previous tab are the strip's, never a popup's window", () => {
		const host = hostFor(makeTempDir("devhub-strip-"));
		const contents = { isDestroyed: () => false, isFocused: () => false };
		const tab = (number: number) => ({
			id: aPageId(`tab${String(number)}`),
			number,
			contents,
		});
		const strip = [1, 3, 4].map(tab);
		const popup = { ...tab(2), popupWindow: {} };
		let front: ReturnType<typeof tab> | undefined;
		const tabs = [strip[0]!, popup, strip[1]!, strip[2]!];
		holding(
			host,
			fakeOf<WorkspaceBrowserImpl>("WorkspaceBrowser", {
				tabs: () => tabs,
				activeTab: () => front,
				activate: (id: PageId) => {
					front = tabs.find((one) => one.id === id);
				},
			}),
		);
		const goes = (from: number, command: BrowserCommandId) => {
			front = tabs.find((one) => one.number === from);
			host.command(aWorkspaceId("w1"), command);
			return front?.number;
		};
		expect([1, 3, 4, 2].map((from) => goes(from, "browser_next_tab"))).toEqual([
			3, 4, 1, 1,
		]);
		expect(
			[1, 3, 4, 2].map((from) => goes(from, "browser_previous_tab")),
		).toEqual([4, 1, 3, 4]);
	});

	it("opens a tab in the full session when nothing else is asked", async () => {
		const { impl } = browser();
		expect((await impl.openTab("about:blank")).container).toEqual(FULL_SESSION);
	});

	it("gives each new secret container the smallest free number", async () => {
		const { impl } = browser();
		const one = await impl.openTab("about:blank", { incognito: true });
		const two = await impl.openTab("about:blank", { incognito: true });
		expect([one.container.number, two.container.number]).toEqual([1, 2]);
		impl.closeTab(one.id);
		const again = await impl.openTab("about:blank", { incognito: true });
		expect(again.container.number).toBe(1);
	});

	it("opens a new tab in the front tab's container, sharing its profile", async () => {
		const { impl, made } = browser();
		await impl.openTab("about:blank", { incognito: true });
		const two = await impl.openTab("about:blank", { incognito: true });
		const front = await impl.openTab("about:blank", {
			container: two.container,
		});
		const beside = await impl.openTab("about:blank");
		expect(beside.container).toBe(two.container);
		expect(beside.contents.session).toBe(front.contents.session);
		expect(made).toEqual([1, 2]);
	});

	it("destroys a secret container with its last tab only", async () => {
		const { impl, cleared } = browser();
		const a = await impl.openTab("about:blank", { incognito: true });
		const b = await impl.openTab("about:blank", { container: a.container });
		impl.closeTab(a.id);
		expect(cleared).toEqual([]);
		impl.closeTab(b.id);
		expect(cleared).toEqual([1]);
	});

	it("lets the person open any container, whatever the Agents' mode", async () => {
		const { impl, state } = browser();
		state.grants = PRIVATE;
		expect(
			(await impl.openTab("about:blank", { container: FULL_SESSION }))
				.container,
		).toBe(FULL_SESSION);
		expect(
			(await impl.openTab("about:blank", { incognito: true })).container,
		).toEqual({ kind: "secret", number: 1 });
	});

	describe("as an Agent sees it", () => {
		const ONE = { id: anAgentId("agent-1"), label: "Claude" };
		const TWO = { id: anAgentId("agent-2"), label: "Codex" };

		it("with プライベート alone: the full session is out of reach, and a new tab goes in a container of its own", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const mine = await impl.openTab("about:blank"); // the person's, full session
			expect(view.tabs()).toEqual([]);
			expect(view.activeTab()).toBeUndefined();
			await expect(
				view.openTab("about:blank", { named: "full" }),
			).rejects.toThrow(/full_session/);
			const opened = await view.openTab("about:blank");
			expect(opened.container).toEqual({
				kind: "secret",
				number: 1,
				of: { agentId: ONE.id, name: "1" },
			});
			expect(view.tabs().map((tab) => tab.id)).toEqual([opened.id]);
			// It cannot select or close what it cannot see.
			view.closeTab(mine.id);
			expect(impl.tabs().some((tab) => tab.id === mine.id)).toBe(true);
			// Nor its cookies: refused by the grant's name, never an empty answer.
			await expect(view.cookies()).rejects.toThrow(/full_session/);
			await expect(view.setCookies([])).rejects.toThrow(/full_session/);
			await expect(view.clearCookies()).rejects.toThrow(/full_session/);
		});

		it("lists the downloads of its own acts, never another's nor the person's", () => {
			const { impl } = browser();
			for (const [name, of] of [
				["mine", ONE.id],
				["another's", anAgentId("someone")],
				["the person's", undefined],
			] as const)
				impl.downloads.track(
					fakeOf<Electron.DownloadItem>("DownloadItem", {
						getState: () => "completed",
						getURL: () => "https://example.com/a",
						getReceivedBytes: () => 1,
						getTotalBytes: () => 1,
						on: () => undefined,
						once: () => undefined,
					}),
					name,
					of,
				);
			const paths = (id: AgentId) =>
				new AgentBrowser(impl, () => BOTH, { id, label: id })
					.downloads()
					.map((one) => one.path);
			expect(paths(ONE.id)).toEqual(["mine"]);
			expect(paths(anAgentId("nobody"))).toEqual([]);
		});

		it("with Full Session too: the full session is in reach, by its name", async () => {
			const { impl, state } = browser();
			state.grants = BOTH;
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const mine = await impl.openTab("about:blank");
			expect(view.tabs().map((tab) => tab.id)).toEqual([mine.id]);
			expect(
				(await view.openTab("about:blank", { named: "full" })).container,
			).toBe(FULL_SESSION);
		});

		it("with Full Session alone: the full session only — no container of its own, and a new tab goes in the full session", async () => {
			const { impl, state } = browser();
			state.grants = ["full_session"];
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const opened = await view.openTab("about:blank");
			expect(opened.container).toBe(FULL_SESSION);
			await expect(
				view.openTab("about:blank", { named: "admin" }),
			).rejects.toThrow(/private/);
			await expect(
				view.openTab("about:blank", { incognito: true }),
			).rejects.toThrow(/private/);
			expect(view.control.isOff()).toBe(false);
		});

		it("with no container grant: nothing in reach, and its control says it may not act", async () => {
			const { impl, state } = browser();
			state.grants = ["send_files"];
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			await impl.openTab("about:blank");
			expect(view.tabs()).toEqual([]);
			expect(view.control.isOff()).toBe(true);
			await expect(view.openTab("about:blank")).rejects.toThrow(/not granted/);
		});

		it("follows the grants as they change", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			await impl.openTab("about:blank");
			state.grants = BOTH;
			expect(view.tabs()).toHaveLength(1);
			state.grants = PRIVATE;
			expect(view.tabs()).toHaveLength(0);
		});

		it("names several containers of its own: one name is one container, `--incognito` a fresh one, and its own name before the colon is the same", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const admin = await view.openTab("about:blank", { named: "admin" });
			const again = await view.openTab("about:blank", {
				named: "Claude:admin",
			});
			const guest = await view.openTab("about:blank", { named: "guest" });
			expect(again.container).toBe(admin.container);
			expect(guest.container).not.toBe(admin.container);
			const fresh = await view.openTab("about:blank", { incognito: true });
			expect(fresh.container).toMatchObject({ of: { name: "1" } });
			expect(
				new Set([admin, guest, fresh].map((tab) => tab.container)).size,
			).toBe(3);
			await expect(
				view.openTab("about:blank", { named: "Codex:admin" }),
			).rejects.toThrow(/はあなたのコンテナではない/);
			await expect(
				view.openTab("about:blank", { named: "a b" }),
			).rejects.toThrow(/コンテナの名前に使えるのは.*始めは英字か数字/);
		});

		it("never sees another Agent's containers nor the person's secret ones, even with Full Session; the person sees every tab, each saying whose it is", async () => {
			const { impl, state } = browser();
			state.grants = BOTH;
			const one = new AgentBrowser(impl, () => state.grants, ONE);
			const two = new AgentBrowser(impl, () => state.grants, TWO);
			const a = await one.openTab("about:blank", { named: "x" });
			const b = await two.openTab("about:blank", { named: "x" });
			const secret = await impl.openTab("about:blank", { incognito: true });
			expect(a.container).not.toBe(b.container);
			expect(one.tabs().map((tab) => tab.id)).toEqual([a.id]);
			expect(two.tabs().map((tab) => tab.id)).toEqual([b.id]);
			two.closeTab(a.id);
			two.activate(a.id);
			expect(impl.activeTab()?.id).toBe(secret.id);
			expect(
				impl.tabs().map((tab) => [tab.id, ownerOf(tab.container)]),
			).toEqual([
				[a.id, ONE.id],
				[b.id, TWO.id],
				[secret.id, undefined],
			]);
			// The person's next secret container is none of theirs.
			expect(new Set([a, b, secret].map((tab) => tab.container)).size).toBe(3);
		});

		it("hears, reads and hands files to nothing of a tab it cannot see", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const heard: string[] = [];
			view.onTabAdded((tab) => heard.push(`added ${String(tab.id)}`));
			view.onTabClosed((tab) => heard.push(`closed ${String(tab.id)}`));
			let opened: Parameters<typeof impl.dialogs.onOpened>[0] | undefined;
			vi.spyOn(impl.dialogs, "onOpened").mockImplementation((listener) => {
				opened = listener;
				return () => undefined;
			});
			view.onDialog((tab) => heard.push(`dialog ${String(tab.id)}`));
			const dialog = fakeOf<PageDialog>("PageDialog", { agentId: ONE.id });
			vi.spyOn(impl.dialogs, "of").mockReturnValue(dialog);
			const answer = vi.spyOn(impl.dialogs, "answer").mockReturnValue(dialog);
			const chooser = fakeOf<BrowserFileChooser>("BrowserFileChooser", {});
			vi.spyOn(impl, "fileChooser").mockReturnValue(chooser);
			const sent = vi.spyOn(impl, "sendFilesAs").mockResolvedValue([]);
			const allowed = vi.spyOn(impl, "allowFilesAs").mockResolvedValue([]);

			const theirs = await impl.openTab("about:blank");
			opened!(theirs, dialog);
			expect(view.dialog(theirs)).toBeUndefined();
			expect(view.fileChooser(theirs)).toBeUndefined();
			expect(() => view.answerDialog(theirs, true, undefined, "cli")).toThrow(
				/あなたのものではない/u,
			);
			await expect(view.sendFiles(theirs, { paths: ["/a"] })).rejects.toThrow(
				/あなたのものではない/u,
			);
			await expect(view.allowFiles(theirs, ["/a"])).rejects.toThrow(
				/あなたのものではない/u,
			);
			impl.closeTab(theirs.id);
			expect(heard).toEqual([]);
			for (const act of [answer, sent, allowed])
				expect(act).not.toHaveBeenCalled();

			const own = await view.openTab("about:blank");
			opened!(own, dialog);
			expect(view.dialog(own)).toBe(dialog);
			expect(view.fileChooser(own)).toBe(chooser);
			expect(view.answerDialog(own, true, undefined, "cli")).toBe(dialog);
			await view.sendFiles(own, { paths: ["/a"] });
			await view.allowFiles(own, ["/a"]);
			view.closeTab(own.id);
			expect(heard).toEqual(
				["added", "dialog", "closed"].map(
					(what) => `${what} ${String(own.id)}`,
				),
			);
			for (const act of [answer, sent, allowed])
				expect(act).toHaveBeenCalledOnce();
		});

		it("answers no dialog of a page in its reach that another drives, the person included", async () => {
			const { impl, state } = browser();
			state.grants = BOTH;
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const shared = await impl.openTab("about:blank");
			const answer = vi.spyOn(impl.dialogs, "answer");
			for (const agentId of [undefined, TWO.id]) {
				vi.spyOn(impl.dialogs, "of").mockReturnValue(
					fakeOf<PageDialog>("PageDialog", { agentId }),
				);
				expect(view.dialog(shared)).toBeDefined();
				expect(() => view.answerDialog(shared, true, undefined, "cli")).toThrow(
					/あなたの操作で開いたものではない/u,
				);
			}
			expect(answer).not.toHaveBeenCalled();
		});

		it("an Agent ended: its containers' tabs close and what they held is wiped; the others stay", async () => {
			const { impl, state, cleared } = browser();
			const one = new AgentBrowser(impl, () => state.grants, ONE);
			const two = new AgentBrowser(impl, () => state.grants, TWO);
			const a = await one.openTab("about:blank", { named: "x" });
			await one.openTab("about:blank", { named: "y" });
			const b = await two.openTab("about:blank");
			impl.closeOwned(anAgentId("agent-1"));
			expect(impl.tabs().map((tab) => tab.id)).toEqual([b.id]);
			expect(cleared).toContain(a.container.number);
			// The name is free again, and a new container.
			expect(impl.containers.ofAgent(anAgentId("agent-1"))).toEqual([]);
		});
	});
});

describe("a right click on a link", () => {
	it("offers Open in System Browser for an http or https link, and opens exactly it", () => {
		const opened: string[] = [];
		const items = linkMenuTemplate("https://example.com/a?b=1", (url) =>
			opened.push(url),
		);
		expect(items).toHaveLength(1);
		(items[0]!.click as () => void)();
		expect(opened).toEqual(["https://example.com/a?b=1"]);
		expect(
			linkMenuTemplate("http://example.com", () => undefined),
		).toHaveLength(1);
	});

	it("offers nothing for any other scheme, or no link", () => {
		for (const url of [
			"",
			"mailto:a@b.c",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"not a url",
		])
			expect(linkMenuTemplate(url, () => undefined)).toEqual([]);
	});
});

describe("a tab's first page", () => {
	/**
	 * `prepare`: each page first, for how its loads go. `handed`: what was handed
	 * outside DevHub, to be asked (`external`).
	 */
	function pages(prepare: (page: FakeContents) => void = () => undefined) {
		const full = aSession();
		const made: FakeContents[] = [];
		const handed: string[] = [];
		/** The model's: the Agent operating each tab. */
		const operating = new Map<PageId, AgentId>();
		const impl: InstanceType<typeof WorkspaceBrowserImpl> =
			new WorkspaceBrowserImpl({
				...quietBrowser(),
				profile: {
					session: full,
					partition: "persist:w1",
				},
				localProfile: () => {
					throw new Error("no local folder here");
				},
				incognitoProfile: () => {
					throw new Error("no secret container here");
				},
				pages: fakePages(
					() => full,
					made,
					(page) => {
						prepare(page);
					},
				),
				external: (url) => {
					handed.push(url);
				},
				touched: (tab, agentId) => {
					operating.set(tab.id, agentId);
				},
				operator: (tab) => operating.get(tab.id),
			});
		return { impl, made, handed, operating };
	}

	it("is loaded at once in the page made for it: a tab from the start", async () => {
		const loads: string[] = [];
		const { impl, made } = pages((page) => {
			page.loadURL = (url: string) => {
				loads.push(url);
				return Promise.resolve();
			};
		});
		const tab = impl.openTab("https://example.com/");
		expect(made).toHaveLength(1);
		expect(impl.tabs()).toHaveLength(1);
		expect(loads).toEqual(["https://example.com/"]);
		await expect(tab).resolves.toBe(impl.tabs()[0]);
	});

	it("is operated by the Agent of the page it was opened from, then or later", async () => {
		type Open = (details: unknown) => unknown;
		const opens: Open[] = [];
		const { impl, operating } = pages((page) => {
			Object.assign(page, {
				setWindowOpenHandler: (handler: Open) => opens.push(handler),
				setBackgroundThrottling: () => undefined,
			});
		});
		const open = (from: number, url: string) => {
			opens[from]!(openOf("background-tab", url));
			return impl.tabs().find((one) => one.number === opens.length)!;
		};
		const first = await impl.openTab("https://example.com/");
		const before = open(0, "https://example.com/before");
		expect([...impl.operated()]).toEqual([]);
		// It acts on the first: what that opened before is its too.
		impl.touch(first, anAgentId("a1"));
		const after = open(0, "https://example.com/after");
		const further = open(opens.length - 1, "https://example.com/further");
		const own = await impl.openTab("https://example.com/own");
		expect(new Map(operating)).toEqual(
			new Map([first, before, after, further].map((one) => [one.id, "a1"])),
		);
		expect(impl.operatorOf(own)).toBeUndefined();
		// Another Agent at work on one of them keeps it.
		impl.touch(after, anAgentId("a2"));
		impl.touch(first, anAgentId("a1"));
		expect(impl.operatorOf(after)).toBe("a2");
	});

	it("ends its page when it closes", async () => {
		const { impl, made } = pages();
		const tab = await impl.openTab("https://example.com/");
		impl.closeTab(tab.id);
		expect([impl.tabs(), made[0]!.destroyed]).toEqual([[], true]);
	});

	it("is the person's tab, in front with the address it loads at once: handed to Agents once its first page has committed", async () => {
		let finish = () => undefined as void;
		const loads: string[] = [];
		const { impl, made } = pages((page) => {
			page.loadURL = (url: string) => {
				loads.push(url);
				return new Promise<void>((done) => {
					finish = done;
				});
			};
		});
		const heard: number[] = [];
		impl.onTabAdded((one) => heard.push(one.number));
		const agent = new AgentBrowser(impl, () => BOTH, {
			id: anAgentId("a1"),
			label: "%1",
		});
		const shown = await impl.openTab("https://example.com/", {
			until: "shown",
		});
		expect(loads).toEqual(["https://example.com/"]);
		expect(impl.tabs()).toEqual([shown]);
		expect(impl.activeTab()).toBe(shown);
		expect(impl.shownPage(shown)).toEqual({
			url: "https://example.com/",
			title: "",
		});
		expect([impl.handedOut(shown), heard, agent.tabs()]).toEqual([
			false,
			[],
			[],
		]);
		made[0]!.emit("did-navigate");
		expect([impl.handedOut(shown), heard]).toEqual([true, [1]]);
		expect(agent.tabs()).toEqual([shown]);
		finish();
	});

	it("waits, opened for an Agent, until its first page has loaded: by then it is the Agent's", async () => {
		let finish = () => undefined as void;
		const { impl, made } = pages((page) => {
			page.loadURL = () =>
				new Promise<void>((done) => {
					finish = done;
				});
		});
		const agent = new AgentBrowser(impl, () => BOTH, {
			id: anAgentId("a1"),
			label: "%1",
		});
		const tab = agent.openTab("https://example.com/");
		let opened = false;
		void tab.then(() => {
			opened = true;
		});
		await new Promise((done) => setTimeout(done, 10));
		made[0]!.emit("did-navigate");
		await new Promise((done) => setTimeout(done, 10));
		expect(opened).toBe(false);
		finish();
		const one = await tab;
		expect(agent.tabs()).toEqual([one]);
	});

	it("is handed to Agents when its first page's load ends without committing (superseded, stopped): nothing failed", async () => {
		const { impl } = pages((page) => {
			page.loadURL = () =>
				Promise.reject(
					Object.assign(new Error("ERR_ABORTED (-3)"), {
						errno: -3,
						code: "ERR_ABORTED",
					}),
				);
		});
		const heard: number[] = [];
		impl.onTabAdded((one) => heard.push(one.number));
		const one = await impl.openTab("https://example.com/");
		expect([impl.handedOut(one), heard, one.problem]).toEqual([
			true,
			[1],
			undefined,
		]);
	});

	it("says a page that hangs, until it answers again, and reloads it by ending its renderer first", async () => {
		const did: string[] = [];
		let page: EventEmitter | undefined;
		const { impl } = pages((made) => {
			page = made;
			Object.assign(made, {
				reload: () => did.push("reload"),
				isLoadingMainFrame: () => true,
				forcefullyCrashRenderer: () => did.push("end"),
			});
		});
		const one = await impl.openTab("https://example.com/");
		page!.emit("unresponsive");
		expect(one.problem).toEqual({ kind: "hung" });
		page!.emit("responsive");
		expect(one.problem).toBeUndefined();
		page!.emit("unresponsive");
		impl.reload(one);
		expect(did).toEqual(["end"]);
		page!.emit("render-process-gone", {}, { reason: "killed", exitCode: 5 });
		expect(did).toEqual(["end", "reload"]);
	});

	it("asks the person before a form is sent again: a reload that began nothing", async () => {
		const sent: string[] = [];
		const { impl } = pages((made) => {
			Object.assign(made, { reload: () => undefined });
		});
		const one = await impl.openTab("https://example.com/");
		vi.spyOn(one.mux, "devhub").mockImplementation(async (method) =>
			sent.push(method),
		);
		const asks = async () => {
			impl.reload(one);
			await vi.waitFor(() =>
				expect(impl.dialogs.of(one)).toMatchObject({ type: "resend" }),
			);
		};
		const by = { kind: "person" } as const;
		await asks();
		await asks();
		impl.dialogs.answer(one, false, undefined, by);
		expect(sent).toEqual([]);
		await asks();
		impl.dialogs.answer(one, true, undefined, by);
		expect(sent).toEqual(["Page.reload"]);
	});

	it("is a tab with its first page's failure as its problem when that page fails before it commits", async () => {
		const { impl } = pages((page) => {
			// As Chromium does: the page says it failed, then the load's promise.
			page.loadURL = (url: string) => {
				page.emit(
					"did-fail-load",
					{},
					-105,
					"ERR_NAME_NOT_RESOLVED",
					url,
					true,
				);
				return Promise.reject(
					Object.assign(new Error("ERR_NAME_NOT_RESOLVED (-105)"), {
						errno: -105,
						code: "ERR_NAME_NOT_RESOLVED",
					}),
				);
			};
		});
		const one = await impl.openTab("https://nowhere.invalid/");
		expect(one.problem).toEqual({
			kind: "failed",
			url: "https://nowhere.invalid/",
			code: -105,
			error: "ERR_NAME_NOT_RESOLVED",
		});
	});

	it("is no tab at all when its only navigation leaves the web: a link's page redirected to another app closes, and the app is asked about", async () => {
		const tick = () => new Promise((done) => setTimeout(done, 10));
		let openWindow:
			| ((details: unknown) => { readonly action: string })
			| undefined;
		let abort = (_error: unknown) => undefined as void;
		let count = 0;
		const { impl, made, handed } = pages((page) => {
			count += 1;
			if (count === 1)
				// The page with the link.
				Object.assign(page, {
					setWindowOpenHandler: (handler: typeof openWindow) => {
						openWindow = handler;
					},
				});
			else
				// The link's own tab: its load never commits.
				page.loadURL = () =>
					new Promise<void>((_done, fail) => {
						abort = fail;
					});
		});
		const page = impl.openTab("https://example.com/");
		made[0]!.emit("did-navigate");
		const opener = await page;
		// Its `target=_blank` link: a tab made for that link's page.
		expect(
			openWindow!(
				openOf(
					"foreground-tab",
					"https://slack.example/app_redirect?channel=C1",
					"https://example.com/",
				),
			),
		).toEqual({ action: "deny" });
		await tick();
		expect(made).toHaveLength(2);
		const link = made[1]!;
		// The site sends it to the app: not followed by the page, and asked.
		let prevented = false;
		link.emit(
			"will-redirect",
			{
				preventDefault: () => {
					prevented = true;
				},
			},
			"slack://channel?id=C1",
		);
		expect([prevented, handed]).toEqual([true, ["slack://channel?id=C1"]]);
		abort(
			Object.assign(new Error("ERR_ABORTED (-3)"), {
				errno: -3,
				code: "ERR_ABORTED",
			}),
		);
		await tick();
		// Asked once; the link's empty tab is gone, whatever the answer, and
		// its opener is in front again.
		expect(handed).toEqual(["slack://channel?id=C1"]);
		expect(impl.tabs().map((one) => one.id)).toEqual([opener.id]);
		expect(impl.activeTab()?.id).toBe(opener.id);
		expect(link.destroyed).toBe(true);
		// A page of its own that then goes to another app stays: asked, kept.
		made[0]!.emit(
			"will-navigate",
			{ preventDefault: () => undefined },
			"mailto:someone@example.com",
		);
		expect(handed).toEqual([
			"slack://channel?id=C1",
			"mailto:someone@example.com",
		]);
		expect(impl.tabs().map((one) => one.id)).toEqual([opener.id]);
	});

	it("keeps a tab opened again from the last run whose first page redirects to another app: stopped at once, asked, still the person's tab", async () => {
		const { impl, made, handed } = pages((page) => {
			page.loadURL = () => new Promise<void>(() => undefined);
		});
		impl.reopen(
			keptWith(aKeptTab(4, "https://team.slack.example/archives/C1", "Slack")),
		);
		// Not loaded until it is shown: shown, its first page loads.
		impl.shown(impl.tabs()[0]!);
		await new Promise((done) => setTimeout(done, 10));
		let prevented = false;
		made[0]!.emit(
			"will-redirect",
			{
				preventDefault: () => {
					prevented = true;
				},
			},
			"slack://channel?id=C1",
		);
		expect([prevented, handed]).toEqual([true, ["slack://channel?id=C1"]]);
		expect(impl.tabs().map((one) => one.id)).toEqual([aPageId("tab4")]);
		expect(made[0]!.destroyed).not.toBe(true);
	});
});

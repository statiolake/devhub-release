/**
 * What may be done in a tab of each kind of container, and which are in an
 * Agent's reach by its grants: every answer, by the road that gives it
 * (`docs/browser.md`, "The decisions, in one table"). A sign-in of the
 * person's is behind these: a change of one is a line of the table below in
 * the diff.
 */

import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type { BrowserGrant } from "../../model/grants.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { AgentBrowser } from "./agentBrowser.js";
import { BrowserComments, type CommentsPorts } from "./browserComments.js";
import { hostFor, noCredentials, holding } from "./browserHost.testKit.js";
import { CdpSession } from "./cdpEndpoint.js";
import { browser, fakePage } from "./containers.testKit.js";
import { BrowserDriver } from "./driver.js";
import { NotAllowed } from "./policy.js";
import { SiteZoom } from "./siteZoom.js";
import type { BrowserTab, WorkspaceBrowser } from "./types.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));
vi.mock("./elementFinder.js", async (real) => ({
	...(await real<object>()),
	nameElement: () => Promise.resolve({}),
}));

const URL_OF = "https://app.example.com/a";
const FOLDER = "/src/site";
const ME = { id: anAgentId("agent-1"), label: "Claude" };
const OTHER = { id: anAgentId("agent-2"), label: "Codex" };

const KINDS = [
	"the full session",
	"a secret one of the person's",
	"a secret one of the Agent's own",
	"a secret one of another Agent's",
	"a folder's local files",
] as const;
type Kind = (typeof KINDS)[number];

const GRANTS: Readonly<Record<string, readonly BrowserGrant[]>> = {
	none: ["send_files"],
	full: ["full_session"],
	private: ["private"],
	both: ["full_session", "private"],
};

/** A browser with one tab, in front, in a container of `kind`. */
async function oneTab(kind: Kind) {
	const made = browser();
	const { impl } = made;
	const all = () => GRANTS["both"]!;
	const tab: BrowserTab = await {
		"the full session": () => impl.openTab("about:blank"),
		"a secret one of the person's": () =>
			impl.openTab("about:blank", { incognito: true }),
		"a secret one of the Agent's own": () =>
			new AgentBrowser(impl, all, ME).openTab("about:blank", { named: "x" }),
		"a secret one of another Agent's": () =>
			new AgentBrowser(impl, all, OTHER).openTab("about:blank", {
				named: "x",
			}),
		"a folder's local files": () =>
			impl.openTab("about:blank", {
				container: impl.containers.ofFolder(FOLDER),
			}),
	}[kind]();
	fakePage(tab).url = URL_OF;
	return { ...made, tab };
}

/** A host whose one browser is `made`'s, its kept profile that one's. */
function hostOf(made: Awaited<ReturnType<typeof oneTab>>) {
	const host = hostFor(makeTempDir("devhub-container-"));
	holding(host, made.impl);
	host["profiles"]["keptSession"] = made.full;
	vi.spyOn(host["ports"], "closedPages").mockReturnValue([
		{ url: "https://closed.example.com/", title: "" },
	]);
	vi.spyOn(host, "publish").mockImplementation(() => undefined);
	return { host };
}

const word = (yes: boolean) => (yes ? "yes" : "no");

/** Where a tab opened beside it goes: its own container, or another. */
function whereBeside(
	beside: BrowserTab,
	{ tab, full }: { readonly tab: BrowserTab; readonly full: Electron.Session },
): string {
	if (beside.contents.session === tab.contents.session) return "the same";
	return beside.contents.session === full
		? "the full session"
		: "a new secret one";
}

async function answers(kind: Kind): Promise<Record<string, string>> {
	const said: Record<string, string> = {};
	for (const [name, grants] of Object.entries(GRANTS)) {
		const { impl, tab } = await oneTab(kind);
		const view = new AgentBrowser(impl, () => grants, ME);
		const reach = [
			view.tabs().includes(tab),
			view.activeTab() === tab,
			await view.ready(tab).then(
				() => true,
				() => false,
			),
		];
		view.closeTab(tab.id);
		reach.push(!impl.tabs().includes(tab));
		// Listed, in front, reached and closed: one answer.
		expect(new Set(reach).size).toBe(1);
		said[`reached with ${name}`] = word(reach[0]!);
	}
	{
		const made = await oneTab(kind);
		said["a tab the person opens beside it"] = whereBeside(
			await made.impl.openTab("about:blank"),
			made,
		);
	}
	for (const name of ["full", "private", "both"]) {
		const made = await oneTab(kind);
		said[`a tab the Agent opens beside it with ${name}`] = whereBeside(
			await new AgentBrowser(made.impl, () => GRANTS[name]!, ME).openTab(
				"about:blank",
			),
			made,
		);
	}
	{
		const { impl, tab } = await oneTab(kind);
		const session = Object.create(CdpSession.prototype) as object;
		Object.assign(session, {
			agentId: ME.id,
		});
		said["its certificates may be ignored"] = await (
			session as {
				pageCommand(
					on: unknown,
					method: string,
					params: object,
					doing: object,
				): Promise<unknown>;
			}
		)
			.pageCommand(
				{
					tab: Object.create(tab, {
						mux: {
							value: {
								guard: tab.mux.guard,
								watchDocuments: () => Promise.resolve(),
							},
						},
					}) as BrowserTab,
					client: { send: () => Promise.resolve({}) },
				},
				"Security.setIgnoreCertificateErrors",
				{ ignore: true },
				{ on: () => undefined, about: () => undefined },
			)
			.then(
				() => "yes",
				(why: unknown) => (why instanceof NotAllowed ? "no" : String(why)),
			);
		const kept: unknown[] = [];
		new SiteZoom({
			zoom: () => undefined,
			keepZoom: (...zoom) => kept.push(zoom),
		}).step(impl, tab, "in");
		said["its zoom is kept"] = word(kept.length > 0);
	}
	{
		const made = await oneTab(kind);
		const { host } = hostOf(made);
		void host.questions.askPermission(
			made.tab.contents,
			["camera"],
			"https://app.example.com",
		);
		said["a permission is asked for good"] = word(
			host.questions
				.prompts(aWorkspaceId("w1"))[0]!
				.rows.some((row) => row.label === "このサイトをいつも許可"),
		);
		said["its page is offered again once closed"] = word(
			host.closedPage(aWorkspaceId("w1"), made.tab.id) !== undefined,
		);
		said["closed pages are offered in its address"] = word(
			host["knownAddresses"](aWorkspaceId("w1"), made.tab.id).some(
				(one) => one.from === "closed",
			),
		);
		host["keep"](aWorkspaceId("w1"));
		said["it is made again at the next start"] = word(
			(host["file"].tabs(aWorkspaceId("w1"))?.urls ?? []).length > 0,
		);
	}
	{
		const { impl, tab } = await oneTab(kind);
		const comments = new BrowserComments(
			fakeOf<CommentsPorts>("CommentsPorts", {
				browser: () => impl,
				existing: () => impl,
				publish: () => undefined,
				save: () => undefined,
				target: () => undefined,
				showChrome: () => undefined,
				folder: "/nowhere",
			}),
		);
		comments["picture"] = () => Promise.resolve(undefined);
		comments["rearm"] = () => Promise.resolve();
		comments["ensureTimer"] = () => undefined;
		const mux = {
			guard: tab.mux.guard,
			devhub: () => Promise.resolve({}),
			listen: () => () => undefined,
			client: () => ({ send: () => Promise.resolve({}) }),
		};
		const pickable = Object.create(tab, { mux: { value: mux } }) as BrowserTab;
		await comments["picked"](aWorkspaceId("w1"), pickable, 1);
		const [comment] = comments.list(aWorkspaceId("w1"));
		expect(comment).toBeDefined();
		said["a comment on it is written to disk"] = word(comment!.secret !== true);
		said["an element of it is handed to an extension"] = await comments[
			"begin"
		](aWorkspaceId("w1"), {
			title: "x",
			resolve: () => undefined,
			reject: () => undefined,
		}).then(
			() => "yes",
			(why: Error) => (why.message.includes("何も渡しません") ? "no" : "yes"),
		);
		comments.stopPicking(aWorkspaceId("w1"));
	}
	{
		const { impl, tab, cleared } = await oneTab(kind);
		said["it goes to a file"] = word(
			impl["whereTo"](tab.container, "file:///src/site/a.html") === "go",
		);
		impl.closeTab(tab.id);
		said["it is wiped with its last tab"] = word(cleared.length > 0);
	}
	{
		const { impl, tab } = await oneTab(kind);
		const driver = new BrowserDriver(
			fakeOf<WorkspaceBrowser>("WorkspaceBrowser", {
				tabs: () => impl.tabs(),
				isOnScreen: () => true,
				openTab: () => Promise.resolve(tab),
				control: { offReason: () => undefined },
				onTabClosed: () => () => undefined,
				onDialog: () => () => undefined,
			}),
			() => [],
			noCredentials,
		);
		const { message, data } = driver["tabsAnswer"]();
		said["listed as"] = message.split("\n").at(-1)!;
		const { incognito, container, containerName, folder } = (
			data["tabs"] as Record<string, unknown>[]
		)[0]!;
		said["listed in JSON as"] = JSON.stringify({
			incognito,
			container,
			containerName,
			folder,
		});
		driver["answer"] = (_tab, words, more) =>
			Promise.resolve({
				message: typeof words === "function" ? words() : String(words),
				data: more,
			});
		const opened = await driver["newTab"](URL_OF, false, false, {
			unkept: () => undefined,
			on: () => undefined,
			about: () => undefined,
			unheeded: () => undefined,
		});
		said["opened, in JSON, as"] = JSON.stringify({
			said: opened.message,
			...opened.data,
		});
	}
	return said;
}

describe("what may be done in a container", () => {
	it("is the pinned table's, kind by kind", async () => {
		const lines: string[] = [];
		for (const kind of KINDS)
			lines.push(
				`# ${kind}`,
				...Object.entries(await answers(kind)).map(
					([what, answer]) => `${what}: ${answer}`,
				),
				"",
			);
		await expect(lines.join("\n")).toMatchFileSnapshot("./pins/containers.txt");
	});
});

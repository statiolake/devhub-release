/**
 * Who may do what in the browser, on each road an Agent comes by (a verb, a
 * script, a CDP connection): what the Agent is answered, what was done, and
 * what the log keeps of it (`docs/browser.md`, "Security"). A road that lets
 * through what it refused is a line of the table below in the diff.
 */

import { anAgentId } from "../../model/ids.testKit.js";
import { request } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { BrowserGrant } from "../../model/grants.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { AgentBrowser } from "./agentBrowser.js";
import type { AuditedAct } from "./audit.js";
import { browserCommand } from "./browserCommand.testKit.js";
import { fromHere, hostFor, holding } from "./browserHost.testKit.js";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { browser, type FakeContents } from "./containers.testKit.js";
import { debuggedPage } from "./debugger.testKit.js";
import { threadScriptPage } from "./scriptPage.testKit.js";

vi.mock("./clipboardKept.js", () => ({ keepClipboard: async () => undefined }));
vi.mock("../electron.js", () => ({ electron: {} }));
/** What the person does once a script has begun. */
let begun: () => void = () => undefined;
vi.mock("./scriptPage.js", () => ({
	openScriptPage: () => {
		begun();
		return threadScriptPage();
	},
}));

const HERE = "https://app.example.com/a";
const WEB = "https://app.example.com/b";
const FILE = "file:///etc/hosts";
/** What an Agent types, and what its page says: neither is ever in the log. */
const TYPED = "typed-by-the-agent";
const ON_THE_PAGE = "written-on-the-page";

const SITUATIONS: Readonly<
	Record<
		string,
		{
			readonly grants: readonly BrowserGrant[];
			readonly person?: true;
			readonly locked?: true;
		}
	>
> = {
	"no grant": { grants: [] },
	private: { grants: ["private"] },
	full: { grants: ["full_session"] },
	"full + the person has it": { grants: ["full_session"], person: true },
	"full + a secret filled in": { grants: ["full_session"], locked: true },
};

/** One tab, its page and profile stood in for. */
async function world(situation: keyof typeof SITUATIONS) {
	const { grants, person, locked } = SITUATIONS[situation]!;
	const host = hostFor(makeTempDir("devhub-roads-"));
	vi.spyOn(host, "publish").mockImplementation(() => undefined);
	const audit = host["audit"];
	/** Past what a road does to follow a page. */
	const done: string[] = [];
	const page = (contents: FakeContents) => {
		contents.url = HERE;
		const debugged = debuggedPage((method, params) => {
			switch (method) {
				case "Runtime.enable":
					for (const context of [
						{ id: 1, uniqueId: "u1", name: "", auxData: { isDefault: true } },
						{ id: 2, uniqueId: "u2", name: "Electron Isolated Context" },
					])
						debugged.says("Runtime.executionContextCreated", { context });
					return {};
				case "Target.getTargetInfo":
					return { targetInfo: { targetId: "T1" } };
				case "Accessibility.getFullAXTree":
					return { nodes: [] };
				case "Page.createIsolatedWorld":
					return { executionContextId: 3 };
				case "DOM.resolveNode":
					return { object: { objectId: "1.1.1" } };
				case "Runtime.callFunctionOn":
					return { result: { value: true } };
				case "Runtime.evaluate":
					if (params["expression"] === "throws") {
						done.push(method);
						throw new Error("Cannot find context");
					}
					if (String(params["expression"]).includes("theirs"))
						done.push(method);
					return { result: { value: ON_THE_PAGE } };
				case "DOM.performSearch":
					// The person approves a fill while it is under way.
					impl.tabs()[0]?.mux.guard.lock([5]);
					return { searchId: ON_THE_PAGE };
				case "Page.getFrameTree":
					return { frameTree: { frame: { id: "F" } } };
				case "Page.captureScreenshot":
					done.push(method);
					return { data: "" };
				case "Page.navigate":
				case "Network.loadNetworkResource":
					done.push(`${method} ${String(params["url"])}`);
					return {};
				case "Input.dispatchDragEvent":
				case "Security.setIgnoreCertificateErrors":
				case "Page.crash":
				case "DOM.setFileInputFiles":
				case "DOM.getDocument":
					done.push(method);
			}
			return {};
		}, false);
		contents.debugger = debugged.page.debugger;
		Object.assign(contents, {
			getUserAgent: () => "UA",
			setBackgroundThrottling: () => undefined,
			insertText: () => {
				done.push("text put in");
				return Promise.resolve();
			},
			sendInputEvent: () => done.push("a key"),
		});
	};
	const { impl } = browser({
		audit,
		prepare: page,
		touched: () => done.push("operated"),
		full: {
			cookies: {
				get: () => {
					done.push("cookies read");
					return Promise.resolve([
						{
							name: "sid",
							value: "of-the-person",
							domain: ".example.com",
							sameSite: "no_restriction",
						},
					]);
				},
				set: () => {
					done.push("a cookie set");
					return Promise.resolve();
				},
			},
			clearStorageData: () => {
				done.push("cookies cleared");
				return Promise.resolve();
			},
		},
	});
	holding(host, impl);
	const tab = await (grants.includes("private")
		? new AgentBrowser(impl, () => grants, {
				id: anAgentId("a1"),
				label: "claude 1",
			}).openTab(HERE)
		: impl.openTab(HERE));
	const opened = impl.openTab.bind(impl);
	vi.spyOn(impl, "openTab").mockImplementation((url, options) => {
		done.push(
			`a tab opened in ${options?.container === FULL_SESSION ? "the full session" : "a secret one"}`,
		);
		return opened(url, options);
	});
	impl.onTabClosed(() => done.push("a tab closed"));
	for (const grant of grants)
		host.agents.setGrant(anAgentId("a1"), grant, true);
	if (locked === true) tab.mux.guard.lock([5]);
	const log: AuditedAct[] = [];
	const record = audit.record.bind(audit);
	vi.spyOn(audit, "record").mockImplementation((entry) => {
		log.push(entry);
		record(entry);
	});
	return {
		host,
		impl,
		done,
		log,
		/** For the person to hand the browser back. */
		waits: new Promise<string>((waits) => {
			const wait = impl.control.waitForChange.bind(impl.control);
			vi.spyOn(impl.control, "waitForChange").mockImplementation(() => {
				waits("waits for the person");
				return wait();
			});
		}),
		takeOver: () => {
			if (person === true) impl.control.takeOver();
		},
		/** From here on, what the case itself does. */
		begin: () => {
			done.length = 0;
			log.length = 0;
		},
	};
}
type World = Awaited<ReturnType<typeof world>>;

const HOST = { ...fromHere, local: false, cwd: "/work" };
const MAC = { ...fromHere, cwd: "/work" };

/** `words` as a verb, from a host (no file is written here). */
const verb = (...words: string[]) => verbOn(HOST, ...words);
const verbOn =
	(caller: typeof HOST, ...words: string[]) =>
	async ({ host, begin, takeOver }: World) => {
		takeOver();
		begin();
		return (
			await host.agents.run(anAgentId("a1"), browserCommand(words), caller)
		).data;
	};

/** `source` as a script, which the person takes the browser from as it begins. */
const script =
	(source: string) =>
	async ({ host, begin, takeOver }: World) => {
		begin();
		begun = takeOver;
		const ran = await host.agents.run(
			anAgentId("a1"),
			browserCommand(["run", "-"], source),
			HOST,
		);
		return ran.data["result"];
	};

/** One CDP command, on the tab's session or the browser's. */
const cdp =
	(
		on: "page" | "browser",
		method: string,
		params: Record<string, unknown> = {},
	) =>
	async ({ host, begin, takeOver }: World) => {
		const url = await host.agents.endpoint.endpointFor(anAgentId("a1"));
		begin();
		await admitted(url);
		const socket = new WebSocket(url);
		try {
			await new Promise((open) => socket.addEventListener("open", open));
			let session: string | undefined;
			const answers = new Map<number, (said: Answered) => void>();
			socket.addEventListener("message", ({ data }) => {
				const said = JSON.parse(String(data)) as Answered;
				if (said.method === "Target.attachedToTarget")
					session = said.params?.sessionId;
				answers.get(said.id ?? 0)?.(said);
			});
			let last = 0;
			const send = (message: object) =>
				new Promise<Answered>((answer) => {
					last += 1;
					answers.set(last, answer);
					socket.send(JSON.stringify({ id: last, ...message }));
				});
			await send({ method: "Target.setAutoAttach" });
			takeOver();
			begin();
			const said = await send({
				method,
				params,
				...(on === "page" ? { sessionId: session } : {}),
			});
			if (said.error !== undefined) throw new Error(said.error.message);
			return said.result;
		} finally {
			socket.close();
		}
	};

/** Refused as the endpoint refuses who may not connect: the answer a client reads. */
function admitted(url: string): Promise<void> {
	return new Promise((open, shut) => {
		request(url.replace(/^ws/u, "http"), {
			headers: {
				Connection: "Upgrade",
				Upgrade: "websocket",
				"Sec-WebSocket-Version": "13",
				"Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==",
			},
		})
			.on("upgrade", (_answer, socket) => {
				socket.destroy();
				open();
			})
			.on("response", (answer) => {
				let said = `${String(answer.statusCode)} `;
				answer.setEncoding("utf8");
				answer.on("data", (more: string) => (said += more));
				answer.on("end", () => shut(new Error(said.trim())));
			})
			.end();
	});
}

interface Answered {
	readonly id?: number;
	readonly method?: string;
	readonly params?: { readonly sessionId?: string };
	readonly result?: unknown;
	readonly error?: { readonly message: string };
}

const CASES: Readonly<Record<string, (world: World) => Promise<unknown>>> = {
	"verb navigate <web>": verb("navigate", WEB),
	"verb navigate <file>": verb("navigate", FILE),
	"verb snapshot": verb("snapshot"),
	"verb take-screenshot": verb("take-screenshot"),
	"verb evaluate": verb("evaluate", "--function", "() => theirs"),
	"verb press-key": verb("press-key", "a"),
	"verb click <no such tab>": verb("click", "--ref", "e5", "--tab", "9"),
	"verb tabs": verb("tabs"),
	"verb tabs new <file>": verb("tabs", "new", FILE),
	"verb tabs new <web>": verb("tabs", "new", WEB),
	"verb tabs new --container x": verb("tabs", "new", WEB, "--container", "x"),
	"verb tabs new --container full": verb(
		"tabs",
		"new",
		WEB,
		"--container",
		"full",
	),
	"verb tabs close": verb("tabs", "close", "0"),
	"verb console-messages": verb("console-messages"),
	"verb logins": verb("logins"),
	"verb status": verb("status"),
	"verb log": verb("log"),
	"verb cdp-endpoint": verbOn(MAC, "cdp-endpoint"),
	"verb cdp-endpoint <from a host>": verb("cdp-endpoint"),
	"script goto <web>": script(`await page.goto(${JSON.stringify(WEB)})`),
	"script goto <file>": script(`await page.goto(${JSON.stringify(FILE)})`),
	"script newTab <file>": script(
		`await browser.newTab({ url: ${JSON.stringify(FILE)} })`,
	),
	"script newTab <web>": script(
		`await browser.newTab({ url: ${JSON.stringify(WEB)} })`,
	),
	"script newTab full": script(
		`await browser.newTab({ url: ${JSON.stringify(WEB)}, container: "full" })`,
	),
	"script evaluate": script(`return page.evaluate("theirs")`),
	"script screenshot": script(`return page.screenshot()`),
	"script title": script(`return page.title()`),
	"script content": script(`return page.content()`),
	"script cookies": script(`return context.cookies()`),
	"script close": script(`await page.close()`),
	"script locator(xpath).fill": script(
		`await page.locator("//input").fill(${JSON.stringify(TYPED)})`,
	),
	"script locator(xpath).textContent": script(
		`await page.locator("//input").textContent()`,
	),
	"cdp Runtime.evaluate": cdp("page", "Runtime.evaluate", {
		expression: "theirs",
	}),
	"cdp Runtime.evaluate <fails>": cdp("page", "Runtime.evaluate", {
		expression: "throws",
	}),
	"cdp Runtime.evaluate <Electron's world>": cdp("page", "Runtime.evaluate", {
		expression: "theirs",
		contextId: 2,
	}),
	"cdp Page.captureScreenshot": cdp("page", "Page.captureScreenshot"),
	"cdp Page.printToPDF": cdp("page", "Page.printToPDF"),
	"cdp Accessibility.getFullAXTree": cdp("page", "Accessibility.getFullAXTree"),
	"cdp DOM.getDocument": cdp("page", "DOM.getDocument"),
	"cdp Page.navigate <web>": cdp("page", "Page.navigate", { url: WEB }),
	"cdp Page.navigate <file>": cdp("page", "Page.navigate", { url: FILE }),
	"cdp Network.loadNetworkResource <file>": cdp(
		"page",
		"Network.loadNetworkResource",
		{ url: FILE },
	),
	"cdp Input.insertText": cdp("page", "Input.insertText", { text: TYPED }),
	"cdp DOM.setFileInputFiles <no list>": cdp("page", "DOM.setFileInputFiles"),
	"cdp Page.crash": cdp("page", "Page.crash"),
	"cdp Page.bringToFront": cdp("page", "Page.bringToFront"),
	"cdp Security.setIgnoreCertificateErrors": cdp(
		"page",
		"Security.setIgnoreCertificateErrors",
		{ ignore: true },
	),
	"cdp Target.createTarget <web>": cdp("browser", "Target.createTarget", {
		url: WEB,
	}),
	"cdp Target.createTarget <file>": cdp("browser", "Target.createTarget", {
		url: FILE,
	}),
	"cdp Target.activateTarget": cdp("browser", "Target.activateTarget", {
		targetId: "T1",
	}),
	"cdp Target.closeTarget": cdp("browser", "Target.closeTarget", {
		targetId: "T1",
	}),
	"cdp Target.closeTarget <not its own>": cdp("browser", "Target.closeTarget", {
		targetId: "DEVHUB",
	}),
	"cdp Target.createBrowserContext": cdp(
		"browser",
		"Target.createBrowserContext",
	),
	"cdp Browser.close": cdp("browser", "Browser.close"),
	"cdp Browser.setDownloadBehavior": cdp(
		"browser",
		"Browser.setDownloadBehavior",
		{ behavior: "allow", downloadPath: "/tmp" },
	),
	"cdp Browser.grantPermissions": cdp("browser", "Browser.grantPermissions", {
		permissions: ["geolocation"],
	}),
	"cdp Storage.getCookies": cdp("browser", "Storage.getCookies"),
	"cdp Storage.setCookies": cdp("browser", "Storage.setCookies", {
		cookies: [{ name: "a", value: TYPED, url: WEB }],
	}),
	"cdp Storage.clearCookies": cdp("browser", "Storage.clearCookies"),
	"cdp SystemInfo.getProcessInfo": cdp("browser", "SystemInfo.getProcessInfo"),
};

/** As far as a table needs it. */
const short = (said: string) =>
	said
		.replace(/\s+/gu, " ")
		.replace(/[0-9a-f]{32}|:\d{4,5}(?=\/)/gu, "…")
		.replace(/(?<=。).*/u, "")
		.slice(0, 100);

const logged = (entry: AuditedAct) =>
	[
		entry.road,
		entry.action,
		...(entry.tab === undefined ? [] : ["on the tab"]),
		...(entry.target === undefined ? [] : [`(${entry.target})`]),
		...(entry.textLength === undefined
			? []
			: [`[${String(entry.textLength)}]`]),
		`${entry.outcome}${entry.detail === undefined ? "" : `: ${short(entry.detail)}`}`,
		...(entry.kept ? [] : ["(this run's only)"]),
	].join(" ");

async function answered(
	what: string,
	situation: keyof typeof SITUATIONS,
): Promise<string> {
	const made = await world(situation);
	const asked = CASES[what]!(made).then(
		(answer) => `answers ${short(JSON.stringify(answer ?? null))}`,
		(why: Error) => `refuses: ${short(why.message)}`,
	);
	const came = await Promise.race([asked, made.waits]);
	const { done, log } = made;
	expect(JSON.stringify(log)).not.toContain(TYPED);
	expect(JSON.stringify(log)).not.toContain(ON_THE_PAGE);
	const lines = [
		`    ${came}`,
		`    did: ${[...new Set(done)].join(", ") || "nothing"}`,
		...(log.length === 0 ? ["    log: nothing"] : []),
		...log.map((entry) => `    log: ${logged(entry)}`),
	].join("\n");
	made.host.agents.gone(anAgentId("a1"));
	made.host.agents.endpoint.close();
	return lines;
}

describe("what an Agent may do", () => {
	it("is the pinned table's, road by road", async () => {
		/** The situations that come to the same, said together. */
		const rows = async (what: string): Promise<string> => {
			const same = new Map<string, string[]>();
			for (const situation of Object.keys(SITUATIONS)) {
				const row = await answered(what, situation);
				same.set(row, [...(same.get(row) ?? []), situation]);
			}
			return [
				what,
				...[...same].map(([row, who]) => `  ${who.join(" / ")}:\n${row}`),
			].join("\n");
		};
		// One script at a time: which begins is told by its page (`begun`).
		let last: Promise<unknown> = Promise.resolve();
		const table = await Promise.all(
			Object.keys(CASES).map((what) => {
				if (!what.startsWith("script")) return rows(what);
				const mine = last.then(() => rows(what));
				last = mine;
				return mine;
			}),
		);
		await expect(`${table.join("\n")}\n`).toMatchFileSnapshot(
			"./pins/roads.txt",
		);
	}, 60_000);

	it("is no answer to a command a fill came in the middle of", async () => {
		const asked = await world("full");
		await expect(
			cdp("page", "DOM.performSearch", { query: "x" })(asked),
		).rejects.toThrow(/シークレットを入力した/u);
	});
});

describe("a picture kept on this Mac", () => {
	const taken = async (situation: keyof typeof SITUATIONS) => {
		const made = await world(situation);
		const gone: (AbortSignal | undefined)[] = [];
		const answer = await made.host.agents.run(
			anAgentId("a1"),
			browserCommand(["take-screenshot"]),
			{
				...MAC,
				keepPicture: (name, _bytes, containerGone) => {
					gone.push(containerGone);
					return `/kept/${name}`;
				},
			},
		);
		expect(gone).toHaveLength(1);
		return { ...made, gone: gone[0], said: answer.message };
	};

	it("is told when the last tab of a secret container goes, and says so", async () => {
		const { impl, gone, said } = await taken("private");
		const [first] = impl.tabs();
		const second = await impl.openTab(WEB, { container: first!.container });
		impl.closeTab(first!.id);
		expect(gone?.aborted).toBe(false);
		impl.closeTab(second.id);
		expect(gone?.aborted).toBe(true);
		expect(said).toContain("コンテナが閉じるか");
	});

	it("goes with no container in the full session", async () => {
		const { gone, said } = await taken("full");
		expect(gone).toBeUndefined();
		expect(said).not.toContain("コンテナが閉じるか");
	});
});

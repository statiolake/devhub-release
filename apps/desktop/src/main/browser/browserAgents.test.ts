import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { BrowserGrant, ProgramGrant } from "../../model/grants.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { BrowserFile } from "./browserFile.js";
import { fromHere, fakeBrowser, hostFor } from "./browserHost.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

describe("each Agent's grants", () => {
	it("are none until the person checks one, follow `[browser] agent_access` until then, and are kept nowhere", () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData, { agents: { a1: "w1", a2: "w1" } });
		expect(host.agents.grants(anAgentId("a1"))).toEqual([]);
		host.agents.setGrant(anAgentId("a1"), "private", true);
		expect(host.agents.grants(anAgentId("a1"))).toEqual(["private"]);
		// Another Agent of the same Workspace has its own.
		expect(host.agents.grants(anAgentId("a2"))).toEqual([]);
		flushUnwrittenFiles();
		expect(() =>
			readFileSync(join(userData, "browser.json"), "utf8"),
		).toThrow();
		const configured = hostFor(makeTempDir("devhub-browser-host-"), {
			settings: { browser: ["private"], programs: [] },
		});
		expect(configured.agents.grants(anAgentId("a1"))).toEqual(["private"]);
		configured.agents.setGrant(anAgentId("a1"), "private", false);
		expect(configured.agents.grants(anAgentId("a1"))).toEqual([]);
	});

	it("start at `[browser] agent_access` with `[secrets] agent_access`, follow a change of them, and keep what the person set on one Agent over it", () => {
		const settings = {
			browser: [] as readonly BrowserGrant[],
			programs: [] as readonly ProgramGrant[],
		};
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1" },
			settings,
		});
		expect(host.agents.grants(anAgentId("a1"))).not.toContain(
			"secrets_for_programs",
		);
		settings.programs = ["secrets_for_programs"];
		settings.browser = ["private"];
		expect(host.agents.grants(anAgentId("a1"))).toEqual([
			"private",
			"secrets_for_programs",
		]);
		// The person unchecks it for one Agent.
		host.agents.setGrant(anAgentId("a1"), "secrets_for_programs", false);
		expect(host.agents.grants(anAgentId("a1"))).toEqual(["private"]);
		expect(host.agents.grants(anAgentId("a2"))).toEqual([
			"private",
			"secrets_for_programs",
		]);
		settings.programs = [];
		expect(host.agents.grants(anAgentId("a2"))).toEqual(["private"]);
		settings.browser = [];
		expect(host.agents.grants(anAgentId("a1"))).toEqual([]);
	});

	it("taken out of the settings, go from every Agent as when the person takes them, and from none that keeps its own", () => {
		const settings = {
			browser: ["private"] as readonly BrowserGrant[],
			programs: [] as readonly ProgramGrant[],
		};
		const changed: string[] = [];
		const agents = { a1: "w1", a2: "w1", a3: "w1" };
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents,
			settings,
			changed,
		});
		const w1 = fakeBrowser(host, aWorkspaceId("w1"));
		const stopped: string[] = [];
		for (const agentId of Object.keys(agents))
			w1.onSwitchedOff(anAgentId(agentId), () => stopped.push(agentId));
		// a1 has another grant of its own; a3, a container of its own.
		host.agents.setGrant(anAgentId("a1"), "send_files", true);
		host.agents.setGrant(anAgentId("a3"), "full_session", true);
		changed.length = 0;
		const revoke = vi.spyOn(host.agents.endpoint, "revoke");
		// Another setting changed: nobody's connection closes.
		host.agents.settingsChanged(Object.keys(agents).map(anAgentId));
		expect(revoke).not.toHaveBeenCalled();
		settings.browser = [];
		host.agents.settingsChanged(Object.keys(agents).map(anAgentId));
		expect(stopped).toEqual(["a1", "a2"]);
		expect(revoke.mock.calls).toEqual([
			["a1", "settings"],
			["a2", "settings"],
			["a3", "settings"],
		]);
		expect(changed).toEqual(["a1", "a2", "a3"]);
		expect(host.agents.grants(anAgentId("a1"))).toEqual(["send_files"]);
		expect(host.agents.grants(anAgentId("a3"))).toEqual(["full_session"]);
		// Added again: back for each, told, and nothing stops for it.
		settings.browser = ["private"];
		host.agents.settingsChanged(Object.keys(agents).map(anAgentId));
		expect(host.agents.grants(anAgentId("a1"))).toEqual([
			"private",
			"send_files",
		]);
		expect(revoke.mock.calls).toHaveLength(3);
		// Put back to the settings: what was given there goes the same way.
		host.agents.resetGrants(anAgentId("a3"));
		expect(host.agents.held(anAgentId("a3"))).toEqual({
			on: ["private"],
			here: [],
		});
		expect(revoke.mock.calls).toHaveLength(4);
	});

	it("tell the snapshot each change, and go with the Agent", () => {
		const changed: string[] = [];
		const host = hostFor(makeTempDir("devhub-browser-host-"), { changed });
		host.agents.setGrant(anAgentId("a1"), "full_session", true);
		host.agents.toggleGrant(anAgentId("a1"), "full_session");
		expect(changed).toEqual(["a1", "a1"]);
		host.agents.setGrant(anAgentId("a1"), "private", true);
		host.agents.gone(anAgentId("a1"));
		expect(host.agents.grants(anAgentId("a1"))).toEqual([]);
	});

	it("go with an Agent that never used the browser, and stay with one still there", () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1" },
		});
		host.agents.setGrant(anAgentId("a1"), "ssh", true);
		host.agents.setGrant(anAgentId("a2"), "ssh", true);
		host.agents.prune(new Set([anAgentId("a2")]));
		expect(host.agents.held(anAgentId("a1"))).toEqual({ on: [], here: [] });
		expect(host.agents.held(anAgentId("a2"))).toEqual({
			on: ["ssh"],
			here: ["ssh"],
		});
	});

	it("tell a closed CDP connection who took the permission: the person, or the settings", async () => {
		const settings = {
			browser: ["private"] as readonly BrowserGrant[],
			programs: [] as readonly ProgramGrant[],
		};
		const host = hostFor(makeTempDir("devhub-browser-host-"), { settings });
		fakeBrowser(host, aWorkspaceId("w1"));
		const closedBy = async (take: () => void) => {
			const socket = new WebSocket(
				await host.agents.endpoint.endpointFor(anAgentId("a1")),
			);
			await new Promise((opened) => {
				socket.addEventListener("open", opened);
			});
			const closed = new Promise<string>((resolve) => {
				socket.addEventListener("close", ({ reason }) => {
					resolve(reason);
				});
			});
			take();
			return closed;
		};
		expect(
			await closedBy(() => {
				settings.browser = [];
				host.agents.settingsChanged([anAgentId("a1")]);
			}),
		).toMatch(/^the settings no longer give this agent a browser permission/u);
		host.agents.setGrant(anAgentId("a1"), "private", true);
		expect(
			await closedBy(() => {
				host.agents.setGrant(anAgentId("a1"), "private", false);
			}),
		).toMatch(/^the person took a browser permission from this agent/u);
		host.agents.endpoint.close();
	});

	it("leave no way in by an address from before they were taken, once given again", async () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			settings: { browser: ["private"], programs: [] },
		});
		fakeBrowser(host, aWorkspaceId("w1"));
		const agentId = anAgentId("a1");
		const comesIn = (url: string) =>
			new Promise<boolean>((resolve) => {
				const socket = new WebSocket(url);
				socket.addEventListener("open", () => {
					resolve(true);
				});
				socket.addEventListener("error", () => {
					resolve(false);
				});
			});
		const before = await host.agents.endpoint.endpointFor(agentId);
		expect(await comesIn(before)).toBe(true);
		host.agents.setGrant(agentId, "private", false);
		host.agents.setGrant(agentId, "private", true);
		expect(await comesIn(before)).toBe(false);
		expect(await comesIn(await host.agents.endpoint.endpointFor(agentId))).toBe(
			true,
		);
		host.agents.endpoint.close();
	});

	it("sets an unreadable browser.json aside and says so, and writes the next one whole", () => {
		const userData = makeTempDir("devhub-browser-host-");
		writeFileSync(join(userData, "browser.json"), "{ not json");
		const host = hostFor(userData);
		expect(host.refused?.summary).toContain("を読めませんでした");
		expect(host.refused?.detail).toContain(
			join(userData, "browser.json.corrupt"),
		);
		expect(readFileSync(join(userData, "browser.json.corrupt"), "utf8")).toBe(
			"{ not json",
		);
		expect(
			hostFor(makeTempDir("devhub-browser-host-")).refused,
		).toBeUndefined();
	});

	it("gives nothing at launch, whatever an old browser.json says, and drops it", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				agentsOn: true,
				permissions: { "https://a.test": { geolocation: true } },
			}),
		);
		const host = hostFor(userData);
		fakeBrowser(host, aWorkspaceId("w1"));
		expect(host.agents.grants(anAgentId("a1"))).toEqual([]);
		await expect(
			host.agents.run(anAgentId("a1"), { verb: "cdp-endpoint" }, fromHere),
		).rejects.toThrow(/許可されていません/u);
		// The rest of the file is kept; `agentsOn` is not read back.
		const file = new BrowserFile(userData);
		expect(file.permission("https://a.test", "geolocation")).toBe(true);
		file.keepPermission("https://a.test", "camera", true);
		flushUnwrittenFiles();
		expect(
			JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")),
		).toEqual({
			permissions: { "https://a.test": { geolocation: true, camera: true } },
		});
	});

	it("give one Agent nothing of another's, in the same Workspace or another", async () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1", a3: "w2" },
		});
		fakeBrowser(host, aWorkspaceId("w1"));
		fakeBrowser(host, aWorkspaceId("w2"));
		host.agents.setGrant(anAgentId("a1"), "private", true);
		const clicks: Parameters<typeof host.agents.run>[1] = {
			verb: "click",
			ref: "e1",
			button: "left",
			double: false,
			modifiers: [],
		};
		for (const other of ["a2", "a3"]) {
			await expect(
				host.agents.run(anAgentId(other), { verb: "cdp-endpoint" }, fromHere),
			).rejects.toThrow(/許可されていません/u);
			await expect(
				host.agents.run(anAgentId(other), clicks, fromHere),
			).rejects.toThrow(/許可されていません/u);
		}
		const url = await host.agents.run(
			anAgentId("a1"),
			{ verb: "cdp-endpoint" },
			fromHere,
		);
		expect(url.message).toContain("ws://127.0.0.1:");
		host.agents.endpoint.close();
	});

	it("refuses an Agent in no Workspace, or one whose Workspace is gone", async () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a9: "gone" },
		});
		await expect(
			host.agents.run(anAgentId("nobody"), { verb: "status" }, fromHere),
		).rejects.toThrow(/どのワークスペースにもいない/u);
		await expect(
			host.agents.run(anAgentId("a9"), { verb: "status" }, fromHere),
		).rejects.toThrow(/もう閉じている/u);
	});

	it("taken away, stop only that Agent's scripts and CDP connections; a container narrowed closes its connections too", () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1" },
		});
		const w1 = fakeBrowser(host, aWorkspaceId("w1"));
		host.agents.setGrant(anAgentId("a1"), "full_session", true);
		host.agents.setGrant(anAgentId("a1"), "private", true);
		host.agents.setGrant(anAgentId("a2"), "private", true);
		const stopped: string[] = [];
		w1.onSwitchedOff(anAgentId("a1"), () => stopped.push("a1"));
		w1.onSwitchedOff(anAgentId("a2"), () => stopped.push("a2"));
		const revoke = vi.spyOn(host.agents.endpoint, "revoke");
		// Narrowed: still in the browser, its connections close.
		host.agents.setGrant(anAgentId("a1"), "full_session", false);
		expect(stopped).toEqual([]);
		expect(revoke.mock.calls).toEqual([["a1", "person"]]);
		// No container left: it stops.
		host.agents.setGrant(anAgentId("a1"), "private", false);
		expect(stopped).toEqual(["a1"]);
		expect(revoke.mock.calls).toEqual([
			["a1", "person"],
			["a1", "person"],
		]);
		// Sending files is no container: nothing closes for it.
		host.agents.setGrant(anAgentId("a2"), "send_files", true);
		host.agents.setGrant(anAgentId("a2"), "send_files", false);
		expect(stopped).toEqual(["a1"]);
		expect(revoke.mock.calls).toHaveLength(2);
	});
});

/**
 * The page for a phone follows the settings while DevHub runs: turned on, off
 * and to another port by them, with nothing of the last one left listening.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WebConfig } from "../../model/configTables/web.js";
import { defaultConfig } from "../../model/config.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import type { SettingsListener } from "../shell/runningSettings.js";
import { PhonePage, type PhonePageOptions } from "./phonePage.js";
import { buildOf } from "./pageBuild.js";
import { WebSessions, webSessionsPath } from "./webSessions.js";
import { Refusal } from "../../model/refusal.js";
import { ANOTHER_BUILD, PAGE_BUILD } from "../../ipc/webWire.js";
import type { TomlPath } from "../../model/tomlPath.js";

/** The settings DevHub runs on, changed by a test as the person changes them. */
class Settings {
	config = {
		...defaultConfig(),
		web: { enabled: false, port: 0 } as WebConfig,
	};
	refused: { code: "invalid_web_host"; path: TomlPath; hint: string }[] = [];
	readonly #listeners: SettingsListener[] = [];

	leftOut() {
		return this.refused;
	}

	subscribe(listener: SettingsListener): () => void {
		this.#listeners.push(listener);
		return () => undefined;
	}

	accept(web: Partial<WebConfig>): void {
		this.config = { ...this.config, web: { ...this.config.web, ...web } };
		for (const listener of this.#listeners) listener.accepted?.(this.config);
	}
}

const PAGE = '<html lang="ja"><head></head><body></body></html>';

let directory: string;
let settings: Settings;
let sessions: WebSessions;
let page: PhonePage;

function phonePage(more: Partial<PhonePageOptions> = {}): PhonePage {
	return new PhonePage({
		settings,
		sessions,
		shellRoot: join(directory, "shell"),
		palette: () => undefined,
		handler: () => () => undefined,
		conversations: {} as PhonePageOptions["conversations"],
		stateNow: () => undefined,
		onPhoneState: () => () => undefined,
		onPhoneFailure: () => () => undefined,
		interfaces: () => ({}),
		...more,
	});
}

/** The address it answers on now. */
async function served(): Promise<string> {
	const { listening } = await page.state();
	expect(listening?.addresses).toEqual(["127.0.0.1"]);
	return `http://127.0.0.1:${String(listening?.port)}/`;
}

beforeEach(() => {
	directory = makeScratchDir("phone-page");
	mkdirSync(join(directory, "shell"));
	writeFileSync(join(directory, "shell", "web.html"), PAGE);
	settings = new Settings();
	sessions = new WebSessions(webSessionsPath(directory));
	page = phonePage();
});

afterEach(async () => {
	await page.close();
	removeScratchDir(directory);
});

describe("the page for a phone", () => {
	it("is served while the settings say so, from the moment they do", async () => {
		await page.start();
		expect((await page.state()).listening).toBeUndefined();
		expect((await page.state()).addresses).toEqual(["127.0.0.1"]);

		settings.accept({ enabled: true });
		const at = await served();
		await expect(fetch(at)).resolves.toBeInstanceOf(Response);

		settings.accept({ enabled: false });
		expect((await page.state()).listening).toBeUndefined();
		await expect(fetch(at)).rejects.toThrow();
	});

	it("keeps the phones signed in while it is off", async () => {
		await page.start();
		settings.accept({ enabled: true });
		sessions.redeem(sessions.mintCode().code);
		settings.accept({ enabled: false });
		expect((await page.state()).sessions.list()).toHaveLength(1);
	});

	it("goes on over a change that is not of where it is served", async () => {
		await page.start();
		settings.accept({ enabled: true });
		const at = await served();
		settings.accept({ url: "https://box.tail.ts.net" });
		expect(await served()).toBe(at);
	});

	it("ends as the settings last said, however fast they changed", async () => {
		await page.start();
		for (const enabled of [true, false, true, false, true])
			settings.accept({ enabled });
		await expect(fetch(await served())).resolves.toBeInstanceOf(Response);
	});

	it("is of the build DevHub started with, whatever is put in its place since", async () => {
		await page.start();
		await page.state();
		const next = PAGE.replace("<body>", "<body><p>next</p>");
		writeFileSync(join(directory, "shell", "web.html"), next);
		settings.accept({ enabled: true });
		const at = await served();
		const asks = async (of: string) =>
			(await fetch(`${at}api/session?${PAGE_BUILD}=${buildOf(of)}`)).status;
		expect(await asks(PAGE)).toBe(401);
		expect(await asks(next)).toBe(ANOTHER_BUILD);
	});

	it("says so when its own page cannot be read", async () => {
		rmSync(join(directory, "shell", "web.html"));
		page = phonePage();
		await page.start();
		settings.accept({ enabled: true });
		const { listening, problem } = await page.state();
		expect(listening).toBeUndefined();
		expect(problem).toContain("開始できませんでした");
	});

	it("says why it could not start, and starts at the next change that lets it", async () => {
		let fails = true;
		page = phonePage({
			interfaces: () => {
				if (fails) {
					fails = false;
					throw new Refusal("no interfaces");
				}
				return {};
			},
		});
		settings.accept({ enabled: true });
		await page.start();
		expect((await page.state()).problem).toBe(
			"スマートフォン用ページを開始できませんでした: no interfaces",
		);
		settings.accept({});
		await served();
		expect((await page.state()).problem).toBeUndefined();
	});

	it("has no problem once it is turned off", async () => {
		let fails = true;
		page = phonePage({
			interfaces: () => {
				if (!fails) return {};
				fails = false;
				throw new Refusal("no interfaces");
			},
		});
		settings.accept({ enabled: true });
		await page.start();
		expect((await page.state()).problem).toBeDefined();
		settings.accept({ enabled: false });
		expect((await page.state()).problem).toBeUndefined();
	});

	it("says a refused `[web] host` as the settings have it now", async () => {
		await page.start();
		settings.refused = [
			{ code: "invalid_web_host", path: ["web", "host"], hint: "not that" },
		];
		expect((await page.state()).hostRefused).toBe("not that");
		settings.refused = [];
		expect((await page.state()).hostRefused).toBeUndefined();
	});

	it("is not served again once DevHub closes it", async () => {
		await page.start();
		settings.accept({ enabled: true });
		const at = await served();
		await page.close();
		settings.accept({ enabled: true });
		expect((await page.state()).listening).toBeUndefined();
		await expect(fetch(at)).rejects.toThrow();
	});
});

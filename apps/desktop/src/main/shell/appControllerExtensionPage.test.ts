/**
 * `show_page:<owner/repo>` of an extension the settings declare that does
 * not run (not installed, not allowed): said as that, with a button to
 * Settings ▸ Extensions, never nothing. Its methods are called on an object
 * holding only what they read: the whole controller needs Electron.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConditionWire } from "../../ipc/contract.js";

const opened: (string | undefined)[] = [];
vi.mock("./settingsWindow.js", async (original) => ({
	...(await original<typeof import("./settingsWindow.js")>()),
	openSettingsWindow: (section?: string) => {
		opened.push(section);
	},
}));

const { AppController } = await import("./appController.js");

interface Local {
	readonly state: string;
	readonly enabled: boolean;
	readonly version: string;
	readonly installedTag?: string;
	readonly title?: string;
	readonly problems: readonly string[];
}

function controller(local: Local | undefined, runs = false) {
	const conditions: AppConditionWire[] = [];
	const errors: unknown[] = [];
	const shown: string[] = [];
	const app = Object.assign(Object.create(AppController.prototype), {
		pageExtensionsValue: runs
			? [{ repository: "statiolake/review-relay", manifest: {} }]
			: [],
		extensionServiceValue: { local: () => local },
		conditions: {
			set: (condition: AppConditionWire) => conditions.push(condition),
		},
		publishError: (error: unknown) => errors.push(error),
		pageShown: (_workspace: string, repository: string) => {
			shown.push(repository);
			return Promise.resolve();
		},
		personStartedAction: () => undefined,
		tailscaleSignIns: { action: () => undefined },
	}) as {
		showPage(workspace: string, repository: string): void;
		conditionPressed(source: string, action: string): void;
	};
	return { app, conditions, errors, shown };
}

beforeEach(() => {
	opened.length = 0;
});

describe("show_page of a declared extension that is not installed", () => {
	it("says so and offers Settings ▸ Extensions, which the button opens", () => {
		const { app, conditions, errors, shown } = controller({
			state: "not-installed",
			enabled: true,
			version: "v0.7.0",
			problems: [],
		});
		app.showPage("w1", "statiolake/review-relay");
		expect(shown).toEqual([]);
		expect(errors).toEqual([]);
		const said = conditions.at(-1);
		expect(said?.summary).toBe(
			"statiolake/review-relay is not installed. Its page opens once it is installed and allowed in Settings ▸ Extensions.",
		);
		expect(said?.actions).toEqual([
			{ action: "open-extension-settings", label: "Open Extensions" },
		]);
		app.conditionPressed(said!.source, "open-extension-settings");
		expect(opened).toEqual(["Extensions"]);
		// The notice goes with the press.
		expect(conditions.at(-1)).toEqual({ source: said!.source });
	});

	it("says one installed and not allowed as that, and again on each press", () => {
		const { app, conditions } = controller({
			state: "not-allowed",
			enabled: true,
			version: "v0.7.0",
			title: "Review",
			problems: [],
		});
		app.showPage("w1", "statiolake/review-relay");
		app.showPage("w1", "statiolake/review-relay");
		const said = conditions.filter((one) => one.summary !== undefined);
		expect(said).toHaveLength(2);
		expect(said[0]?.summary).toMatch(
			/^Review v0\.7\.0 is installed and not allowed yet\./u,
		);
	});

	it("shows the page of one that runs, and leaves one not declared to the page's own refusal", () => {
		const running = controller(undefined, true);
		running.app.showPage("w1", "statiolake/review-relay");
		expect(running.shown).toEqual(["statiolake/review-relay"]);
		expect(running.conditions).toEqual([]);
		const undeclared = controller(undefined);
		undeclared.app.showPage("w1", "someone/else");
		expect(undeclared.shown).toEqual(["someone/else"]);
		expect(undeclared.conditions).toEqual([]);
	});
});

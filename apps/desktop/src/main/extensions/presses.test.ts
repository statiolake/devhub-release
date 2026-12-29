/**
 * What is pressed in Settings ▸ Extensions is run whole by main: each press
 * to its end, one after another, and how far it is told at every step.
 */

import { anExtensionStatus } from "../../model/extensions/status.testKit.js";
import type {
	ExtensionAsk,
	ExtensionStatus,
} from "../../model/extensions/status.js";
import { describe, expect, it, vi } from "vitest";
import type {
	ExtensionPress,
	ExtensionPressedWire,
} from "../../ipc/extensions.js";
import { type Config, defaultConfig } from "../../model/config.js";
import { Refusal } from "../../model/refusal.js";
import { ExtensionPresses } from "./presses.js";

const A = "me/a.devhub";
const B = "me/b.devhub";
const ASKS: readonly ExtensionAsk[] = [
	{ role: "ui", items: [{ text: "clipboard" }] },
];

const row = (
	repository: string,
	state: ExtensionStatus["state"],
): ExtensionStatus =>
	anExtensionStatus({ repository, state, version: "v1.0.0", enabled: true });

/** Two extensions the settings name at v1.0.0, neither installed. */
function harness() {
	let config: Config = {
		...defaultConfig(),
		extensions: Object.fromEntries(
			[A, B].map((name) => [
				name,
				{ version: "v1.0.0", enabled: true, secrets: {}, hosts: {} },
			]),
		),
	};
	const rows = new Map(
		[A, B].map((name) => [name, row(name, "not-installed")]),
	);
	const steps: string[] = [];
	/** What each step meets, by its line in `steps`: thrown. */
	const fails = new Map<string, Error>();
	let writable: Error | undefined;
	const step = async (line: string) => {
		steps.push(line);
		await Promise.resolve();
		const error = fails.get(line);
		if (error !== undefined) throw error;
	};
	const told: Readonly<Record<string, ExtensionPressedWire>>[] = [];
	const status = vi.fn(() => Promise.resolve([...rows.values()]));
	const reads: Promise<void>[] = [];
	const presses: ExtensionPresses = new ExtensionPresses({
		service: {
			status,
			local: (name) => rows.get(name),
			install: async (release) => {
				await step(`install ${release.repository} ${release.tag}`);
				rows.set(release.repository, row(release.repository, "not-allowed"));
				return { title: "A", asks: ASKS };
			},
			allow: async (release) => {
				await step(`allow ${release.repository} ${release.tag}`);
				rows.set(release.repository, row(release.repository, "installed"));
			},
			retry: (name) => step(`restart ${name}`),
		},
		settings: {
			get config() {
				return config;
			},
			change: async (edit) => {
				await step("write settings.toml");
				config = edit(config);
			},
			checkWritable: () => {
				if (writable !== undefined) throw writable;
			},
		},
		changed: () => {
			reads.push(
				presses.read().then(({ pressed }) => {
					told.push(pressed);
				}),
			);
		},
	});
	return {
		presses,
		steps,
		fails,
		status,
		version: () => config.extensions[A]?.version,
		names: (version: string) => {
			config = {
				...config,
				extensions: {
					...config.extensions,
					[A]: { ...config.extensions[A]!, version },
				},
			};
		},
		notWritable: (why: Error) => {
			writable = why;
		},
		/** How A stood each time it was told, once however often. */
		ofA: () =>
			told
				.map((pressed) => {
					const one = pressed[A];
					return one === undefined
						? "nothing"
						: one.stands === "working"
							? one.step
							: one.stands;
				})
				.filter((one, at, all) => one !== all[at - 1]),
		press: (press: ExtensionPress, name = A) => {
			presses.press([{ repository: name, press }]);
		},
		/** Everything pressed is through: how it stands. */
		settled: async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			await Promise.all(reads);
			return (await presses.read()).pressed;
		},
	};
}

describe("a press on an extension", () => {
	it("installs, and allows nothing before it is asked to", async () => {
		const main = harness();
		main.press({ kind: "install", tag: "v1.0.0" });
		expect(await main.settled()).toEqual({
			[A]: {
				press: { kind: "install", tag: "v1.0.0" },
				stands: "asks",
				title: "A",
				asks: ASKS,
			},
		});
		expect(main.steps).toEqual([`install ${A} v1.0.0`]);
		main.press({ kind: "allow", tag: "v1.0.0" });
		expect(await main.settled()).toEqual({});
		expect(main.steps.at(-1)).toBe(`allow ${A} v1.0.0`);
		expect(main.ofA()).toEqual(expect.arrayContaining(["asks", "nothing"]));
	});

	it("of a newer version has the settings name it once it is allowed, and not before", async () => {
		const main = harness();
		main.press({ kind: "install", tag: "v1.1.0", newer: true });
		await main.settled();
		expect(main.version()).toBe("v1.0.0");
		main.press({ kind: "allow", tag: "v1.1.0", newer: true });
		expect(await main.settled()).toEqual({});
		expect(main.version()).toBe("v1.1.0");
	});

	it("of a newer version replaces nothing while settings.toml cannot be written", async () => {
		const main = harness();
		main.notWritable(new Refusal("the file waits", "ファイルが待っています。"));
		main.press({ kind: "install", tag: "v1.1.0", newer: true });
		expect(await main.settled()).toMatchObject({
			[A]: { stands: "failed", reason: "ファイルが待っています。" },
		});
		expect(main.steps).toEqual([]);
	});

	it("says what is done and what is not, where the last step fails; the same press again finishes it", async () => {
		const main = harness();
		main.fails.set("write settings.toml", new Refusal("no", "書けません。"));
		const press = { kind: "allow", tag: "v1.1.0", newer: true } as const;
		main.press(press);
		const { [A]: failed } = await main.settled();
		expect(failed).toMatchObject({ press, stands: "failed" });
		expect(failed).toHaveProperty(
			"reason",
			"v1.1.0 はインストールして許可しましたが、settings.toml の version を書き換えられなかったため、まだ実行されません。書けません。",
		);
		main.fails.clear();
		main.press(press);
		expect(await main.settled()).toEqual({});
		expect(main.version()).toBe("v1.1.0");
	});

	it("does nothing with a version the settings name no more", async () => {
		const main = harness();
		main.names("v2.0.0");
		main.press({ kind: "match", tag: "v1.0.0" });
		expect(await main.settled()).toMatchObject({ [A]: { stands: "failed" } });
		expect(main.steps).toEqual([]);
	});

	it("is refused while the one before it is under way", async () => {
		const main = harness();
		main.press({ kind: "install", tag: "v1.0.0" });
		expect(() => {
			main.press({ kind: "restart" });
		}).toThrow("is being worked on");
		await main.settled();
		expect(main.steps).toEqual([`install ${A} v1.0.0`]);
	});

	it("put away is said no more, and nothing is undone", async () => {
		const main = harness();
		main.press({ kind: "install", tag: "v1.0.0" });
		await main.settled();
		main.presses.putAway(A);
		expect(await main.settled()).toEqual({});
	});
});

describe("Install / update all", () => {
	const both = [A, B].map((repository) => ({
		repository,
		press: { kind: "match" as const, tag: "v1.0.0" },
	}));

	it("installs and allows each in turn, and says nothing once all are done", async () => {
		const main = harness();
		main.presses.press(both);
		expect(await main.settled()).toEqual({});
		expect(main.steps).toEqual([
			`install ${A} v1.0.0`,
			`allow ${A} v1.0.0`,
			`install ${B} v1.0.0`,
			`allow ${B} v1.0.0`,
		]);
	});

	it("goes on past one that fails, which keeps its reason", async () => {
		const main = harness();
		main.fails.set(`allow ${A} v1.0.0`, new Refusal("more", "要求が増えた。"));
		main.presses.press(both);
		expect(await main.settled()).toEqual({
			[A]: {
				press: both[0]!.press,
				stands: "failed",
				reason: "要求が増えた。",
			},
		});
		expect(main.steps.at(-1)).toBe(`allow ${B} v1.0.0`);
		// Installed already: allowed alone.
		main.fails.clear();
		main.presses.press([both[0]!]);
		await main.settled();
		expect(main.steps.filter((one) => one.startsWith("install"))).toHaveLength(
			2,
		);
	});
});

describe("newer releases", () => {
	it("are looked for when asked, and told; a reading by itself does not go on for ever", async () => {
		const main = harness();
		await main.presses.look();
		expect(main.status).toHaveBeenCalledWith("now");
		await main.settled();
		const asked = main.status.mock.calls.length;
		await main.settled();
		expect(main.status.mock.calls.length - asked).toBeLessThanOrEqual(2);
	});
});

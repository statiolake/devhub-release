/**
 * The keys DevHub runs on (`runningKeymap.ts`): the settings' from the first,
 * and the ones they have after a change once those are taken. How a key is
 * resolved is `model/keybindings.test.ts`'s and `keyboardInput.test.ts`'s.
 */

import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../../model/config.js";
import { describeKeys } from "../../model/keybindings.js";
import { parseKeys } from "../../model/vimKeys.js";
import { resetChordRouterForTests } from "./keyboard.js";
import { RunningKeymap } from "./runningKeymap.js";

afterEach(resetChordRouterForTests);

const bound = (keys: string): Config => ({
	...defaultConfig(),
	keybindings: [{ keys, in: ["global"], command: "open_settings", args: [] }],
});

/** Keys as the hints write them. */
const shown = (keys: string) => describeKeys(parseKeys(keys));

describe("the keys DevHub runs on", () => {
	it("are the settings' from the first, before anything applies them", () => {
		const keymap = new RunningKeymap({ config: bound("<D-q>x") });
		expect(keymap.keysByLine["open_settings"]).toContain(shown("<D-q>x"));
		expect(keymap.main.bindings).toBe(keymap.bindings);
	});

	it("follow a change of the settings once it is applied, the hints with them", () => {
		const settings = { config: bound("<D-q>x") };
		const keymap = new RunningKeymap(settings);
		settings.config = bound("<D-q>y");
		expect(keymap.keysByLine["open_settings"]).toContain(shown("<D-q>x"));
		keymap.apply();
		expect(keymap.keysByLine["open_settings"]).toContain(shown("<D-q>y"));
		expect(keymap.keysByLine["open_settings"]).not.toContain(shown("<D-q>x"));
	});
});

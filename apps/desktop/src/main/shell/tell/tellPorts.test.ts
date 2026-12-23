/**
 * What `devhub --tell command list` says of DevHub's commands
 * (`tell/tellPorts.ts`): what can be run now, as running one finds it. How the
 * list is worded and what `run` refuses are `cli/tell/verbs/window.test.ts`'s.
 */

import { describe, expect, it } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell.js";
import { browserWith } from "../../../model/browserChrome.testKit.js";
import { scratchModel, wireOf } from "../../../model/workspaces.testKit.js";
import type { BrokerExtension } from "../../../ipc/extensionBroker.js";
import type { EnabledExtensions } from "../enabledExtensions.js";
import type { BrowserHost } from "../../browser/browserHost.js";
import { fakeOf } from "../../../model/fake.testKit.js";
import type { ChordHost } from "../keyboard.js";
import { tellPorts, type TellParts } from "./tellPorts.js";

/** Whether each of `ids` is said to be available, with Scratch in view and `now` true of it. */
function available(
	now: Pick<AppSnapshotWire, "browser" | "recentlyClosed">,
	...ids: readonly string[]
) {
	const keys: Pick<ChordHost, "snapshot"> = {
		snapshot: () => ({ ...wireOf(scratchModel()), ...now }),
	};
	const commands = tellPorts(partsWith(keys, [])).commands();
	return ids.map((id) => commands.find((one) => one.id === id)?.available);
}

function partsWith(
	keys: Pick<ChordHost, "snapshot">,
	withPage: readonly BrokerExtension[],
): TellParts {
	const extensions: Pick<EnabledExtensions, "withPage"> = { withPage };
	const parts: Partial<TellParts> = {
		keys: () => keys as ChordHost,
		extensions: extensions as EnabledExtensions,
		browsers: fakeOf<BrowserHost>("BrowserHost", {
			agents: fakeOf<BrowserHost["agents"]>("BrowserHost.agents", {}),
		}),
	};
	return parts as TellParts;
}

describe("which commands can be run now", () => {
	it("are the browser's while one is open, but for what its page cannot do", () => {
		const ids = ["browser_new_tab", "browser_reload", "browser_back"];
		expect(available({ browser: browserWith() }, ...ids)).toEqual([
			true,
			true,
			false,
		]);
		expect(available({}, ...ids)).toEqual([true, false, false]);
	});

	it("are the extensions' pages too, by the name the command line gives them", () => {
		const page = {
			repository: "me/pager",
			manifest: { page: { title: "Pager" } },
		} as unknown as BrokerExtension;
		const commands = tellPorts(
			partsWith({ snapshot: () => wireOf(scratchModel()) }, [page]),
		).commands();
		expect(commands).toContainEqual({
			id: "show_page:me/pager",
			label: "Pager",
			category: "ページ",
			available: true,
		});
	});

	it("are not the reopening of what was closed while nothing was", () => {
		const ids = ["reopen_closed", "open_recently_closed"];
		expect(available({ recentlyClosed: 0 }, ...ids)).toEqual([false, false]);
		expect(available({ recentlyClosed: 1 }, ...ids)).toEqual([true, true]);
	});
});

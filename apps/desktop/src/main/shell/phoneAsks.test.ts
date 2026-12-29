/**
 * A question put up while a phone's call is carried out is that phone's
 * (`phoneAsks.ts`); any other, and one that comes after, is the window's.
 */

import { nextMoment } from "../../model/waiting.testKit.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { expect, it, vi } from "vitest";
import type { ModalRequest } from "../../ipc/modals.js";
import { Modals } from "./modals.js";
import { withPhoneAsks } from "./phoneAsks.js";

const CLOSE: ModalRequest = {
	kind: "worktree-close",
	workspaceId: aWorkspaceId("W"),
	label: "app",
	root: "~/src/app",
};

function window() {
	const comeForward = vi.fn();
	const modals = new Modals({
		modalsChanged: () => undefined,
		keysStay: () => true,
		inFront: () => true,
		comeForward,
	});
	return { modals, comeForward };
}

it("goes with the call's answer, and leaves the window as it is", async () => {
	const { modals, comeForward } = window();
	const { value, asks } = await withPhoneAsks(async () => {
		await Promise.resolve();
		modals.openModal(CLOSE, modals.act());
		return "done";
	});
	expect(value).toBe("done");
	expect(asks).toEqual([CLOSE]);
	expect(modals.shown()).toEqual([]);
	expect(comeForward).not.toHaveBeenCalled();
});

it("is the window's where no phone asked, once the phone was answered, and where only the desktop may answer", async () => {
	const { modals } = window();
	modals.openModal(CLOSE, modals.act());
	expect(modals.shown()).toHaveLength(1);

	const late = window().modals;
	let after: Promise<void> | undefined;
	const { asks } = await withPhoneAsks(async () => {
		after = nextMoment().then(() => {
			late.openModal(CLOSE, late.act());
		});
	});
	await after;
	expect(asks).toEqual([]);
	expect(late.shown()).toHaveLength(1);

	const trust = window().modals;
	const review = {
		kind: "trust-review",
		review: { sheetId: "s" },
	} as unknown as ModalRequest;
	const asked = await withPhoneAsks(async () =>
		trust.openModal(review, undefined),
	);
	expect(asked.asks).toEqual([]);
	expect(trust.shown()).toHaveLength(1);
});

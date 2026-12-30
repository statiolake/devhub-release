// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { MODIFIER_KEYS } from "../../model/vimKeys.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const { FRAME_SCRIPT } = await import("./framesProtocol.js");

afterEach(() => {
	document.body.replaceChildren();
});

it("makes a frame's document hidden while its page is off screen, as a tab's is", () => {
	// In a frame of its own, as it runs: what it defines on its window and its
	// document stays there for good.
	const frame = document.body.appendChild(document.createElement("iframe"));
	const inside = frame.contentWindow as Window & typeof globalThis;
	inside.eval(FRAME_SCRIPT);
	const said: string[] = [];
	inside.document.addEventListener("visibilitychange", () => {
		said.push(inside.document.visibilityState);
	});
	const tell = (shown: boolean): void => {
		inside.dispatchEvent(
			new inside.MessageEvent("message", {
				source: inside.parent,
				data: { devhubFrame: { kind: "shown", shown } },
			}),
		);
	};
	tell(false);
	expect(inside.document.hidden).toBe(true);
	tell(false);
	tell(true);
	expect(said).toEqual(["hidden", "visible"]);
	expect("devhub" in window).toBe(false);
});

it("goes back to the page at a second <Esc>, any key held for another between them or none", () => {
	const frame = document.body.appendChild(document.createElement("iframe"));
	const inside = frame.contentWindow as Window & typeof globalThis;
	inside.eval(FRAME_SCRIPT);
	const left = (...keys: string[]): number =>
		keys.filter((key) => {
			const press = new inside.KeyboardEvent("keydown", {
				key,
				cancelable: true,
			});
			inside.dispatchEvent(press);
			return press.defaultPrevented;
		}).length;
	expect(left("Escape", "Escape")).toBe(1);
	expect(left("Escape", "a", "Escape", "a")).toBe(0);
	for (const held of MODIFIER_KEYS)
		expect(left("Escape", held, "Escape"), held).toBe(1);
});

it("leaves an input method its <Esc>: two that give up its words leave no frame", () => {
	const frame = document.body.appendChild(document.createElement("iframe"));
	const inside = frame.contentWindow as Window & typeof globalThis;
	inside.eval(FRAME_SCRIPT);
	for (const _ of [1, 2]) {
		const press = new inside.KeyboardEvent("keydown", {
			key: "Escape",
			isComposing: true,
			cancelable: true,
		});
		inside.dispatchEvent(press);
		expect(press.defaultPrevented).toBe(false);
	}
});

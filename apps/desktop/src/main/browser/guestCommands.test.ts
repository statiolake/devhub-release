import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { DebuggerMux } from "./debuggerMux.js";
import {
	deliverToGuest,
	type GuestPage,
	GUEST_METHODS,
	GuestRefusal,
	keyEvents,
} from "./guestCommands.js";

const nobodyHears = {
	on: () => undefined,
	off: () => undefined,
} as unknown as Pick<GuestPage, "on" | "off">;

/** A page's own input, recording what it was given. */
function page(loading = true) {
	const done: unknown[] = [];
	const keyboard: GuestPage = {
		// Loading once it is reloaded, but for one that begins nothing.
		isLoadingMainFrame: () =>
			loading && done.some((one) => String(one).startsWith("reload")),
		...nobodyHears,
		reload: () => done.push("reload"),
		reloadIgnoringCache: () => done.push("reloadIgnoringCache"),
		insertText: async (text) => {
			done.push(["insertText", text]);
		},
		sendInputEvent: (event) => {
			done.push(event);
		},
		selectAll: () => done.push("selectAll"),
		copy: () => done.push("copy"),
		cut: () => done.push("cut"),
		paste: () => done.push("paste"),
		undo: () => done.push("undo"),
		redo: () => done.push("redo"),
		delete: () => done.push("delete"),
	};
	return { keyboard, done };
}

describe("an Agent's keys, by the page's own input", () => {
	it("types a key with text as its key and its text, as Chromium's keyDown is", () => {
		expect(
			keyEvents({ type: "keyDown", key: "a", code: "KeyA", text: "a" }),
		).toEqual([
			{ type: "keyDown", keyCode: "a", modifiers: [] },
			{ type: "char", keyCode: "a", modifiers: [] },
		]);
		expect(keyEvents({ type: "keyUp", key: "a", code: "KeyA" })).toEqual([
			{ type: "keyUp", keyCode: "a", modifiers: [] },
		]);
	});

	it("spells the keys Electron names differently, with the modifiers and a repeat", () => {
		expect(
			keyEvents({
				type: "rawKeyDown",
				key: "ArrowLeft",
				modifiers: 1 | 8,
				autoRepeat: true,
			}),
		).toEqual([
			{
				type: "keyDown",
				keyCode: "Left",
				modifiers: ["alt", "shift", "isautorepeat"],
			},
		]);
		expect(keyEvents({ type: "keyDown", key: " ", text: " " })).toEqual([
			{ type: "keyDown", keyCode: "Space", modifiers: [] },
			{ type: "char", keyCode: " ", modifiers: [] },
		]);
		expect(
			keyEvents({ type: "rawKeyDown", key: "Enter", modifiers: 2 | 4 }),
		).toEqual([
			{ type: "keyDown", keyCode: "Enter", modifiers: ["control", "meta"] },
		]);
	});

	it("types text of no key as its characters, whole ones", () => {
		expect(
			keyEvents({ type: "keyDown", key: "Unidentified", text: "日😀" }),
		).toEqual([
			{ type: "char", keyCode: "日", modifiers: [] },
			{ type: "char", keyCode: "😀", modifiers: [] },
		]);
		expect(
			keyEvents({ type: "keyUp", key: "Unidentified", text: "x" }),
		).toEqual([]);
		expect(keyEvents({ type: "keyDown", key: "日", text: "日" })).toEqual([
			{ type: "char", keyCode: "日", modifiers: [] },
		]);
		expect(keyEvents({ type: "keyUp", key: "日" })).toEqual([]);
	});

	it("refuses, saying why, a key it cannot press and a type CDP has not", () => {
		expect(() => keyEvents({ type: "rawKeyDown", key: "Dead" })).toThrow(
			GuestRefusal,
		);
		expect(() => keyEvents({ type: "keyPress", key: "a" })).toThrow(
			/keyDown、rawKeyDown、char、keyUp/,
		);
	});

	it("inserts text whole, does an editing command once instead of the key, and refuses a composition and an unknown command", async () => {
		const { keyboard, done } = page();
		await deliverToGuest(keyboard, "Input.insertText", { text: "hunter2" });
		await deliverToGuest(keyboard, "Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			key: "a",
			modifiers: 4,
			commands: ["selectAll"],
		});
		await deliverToGuest(keyboard, "Input.dispatchKeyEvent", {
			type: "keyUp",
			key: "a",
			modifiers: 4,
			commands: ["selectAll"],
		});
		expect(done).toEqual([
			["insertText", "hunter2"],
			"selectAll",
			{ type: "keyUp", keyCode: "a", modifiers: ["meta"] },
		]);
		await expect(
			deliverToGuest(keyboard, "Input.imeSetComposition", { text: "に" }),
		).rejects.toThrow(/Input.insertText/);
		await expect(
			deliverToGuest(keyboard, "Input.dispatchKeyEvent", {
				type: "rawKeyDown",
				key: "x",
				commands: ["transpose"],
			}),
		).rejects.toThrow(/"transpose" は DevHub のブラウザのページでは使えない/);
	});

	it("never sends a keyboard command to the page's debugger, whichever road asks", async () => {
		const sent: string[] = [];
		const { keyboard, done } = page();
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => undefined,
					detach: () => undefined,
					isAttached: () => true,
					sendCommand: async (method: string) => {
						sent.push(method);
						return {};
					},
					on: () => undefined,
				},
				isDestroyed: () => false,
			},
			keyboard,
		);
		const client = mux.open(() => undefined);
		await client.send("Input.insertText", { text: "alice" });
		await client.send("Input.dispatchKeyEvent", {
			type: "keyDown",
			key: "Enter",
			text: "\r",
		});
		await expect(
			client.send("Input.imeSetComposition", { text: "a" }),
		).rejects.toBeInstanceOf(GuestRefusal);
		await client.send("Page.reload", { ignoreCache: true });
		await client.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: 1,
			y: 1,
		});
		expect(sent.filter((one) => GUEST_METHODS.has(one))).toEqual([]);
		expect(sent).toContain("Input.dispatchMouseEvent");
		expect(done).toEqual([
			["insertText", "alice"],
			{ type: "keyDown", keyCode: "Enter", modifiers: [] },
			{ type: "char", keyCode: "\r", modifiers: [] },
			"reloadIgnoringCache",
		]);
	});

	it("refuses a reload that begins nothing: the page is the answer to a form", async () => {
		const { keyboard, done } = page(false);
		await expect(deliverToGuest(keyboard, "Page.reload", {})).rejects.toThrow(
			/フォームを送信した答え/u,
		);
		expect(done).toEqual(["reload"]);
	});

	it("tells a reload of a page still loading by what the page does, not by its loading", async () => {
		vi.useFakeTimers();
		try {
			const emitter = new EventEmitter();
			const one = (reload: () => void) => ({
				keyboard: Object.assign(emitter, {
					...page().keyboard,
					on: emitter.on.bind(emitter),
					off: emitter.off.bind(emitter),
					isLoadingMainFrame: () => true,
					reload,
				}) as unknown as GuestPage,
			});
			const goes = { isMainFrame: true, isSameDocument: false };
			for (const [event, details] of [
				["did-start-navigation", goes],
				["will-prevent-unload", {}],
			] as const) {
				const answer = deliverToGuest(
					one(() => setTimeout(() => emitter.emit(event, details), 900))
						.keyboard,
					"Page.reload",
					{},
				);
				await vi.advanceTimersByTimeAsync(900);
				expect(await answer).toEqual({});
			}
			const answersAForm = expect(
				deliverToGuest(
					one(() =>
						emitter.emit("did-start-navigation", {
							...goes,
							isMainFrame: false,
						}),
					).keyboard,
					"Page.reload",
					{},
				),
			).rejects.toThrow(/フォームを送信した答え/u);
			await vi.advanceTimersByTimeAsync(2_000);
			await answersAForm;
			expect(emitter.eventNames()).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("reloads the page by its own, and refuses a reload's script", async () => {
		const { keyboard, done } = page();
		await deliverToGuest(keyboard, "Page.reload", {});
		await expect(
			deliverToGuest(keyboard, "Page.reload", {
				scriptToEvaluateOnLoad: "x()",
			}),
		).rejects.toThrow(/addScriptToEvaluateOnNewDocument/);
		expect(done).toEqual(["reload"]);
	});
});

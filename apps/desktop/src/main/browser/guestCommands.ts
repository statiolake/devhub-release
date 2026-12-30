/**
 * The commands a tab's debugger does not keep to the tab, done by the tab's
 * own `webContents` instead: never sent to the debugger, by any road (the
 * CLI's verbs, a script, a raw CDP client: `DebuggerMux`).
 *
 * Measured on a `<webview>` guest, and kept, as `pagePress.ts` says. Two kinds
 * of command sent to a guest's debugger act on the window's document instead
 * (measured, each page-domain method tried on a guest with DevHub's document
 * watched; every other kept to the guest):
 *
 * - **Keys and text.** Chromium sends a debugger's keyboard commands
 *   (`Input.dispatchKeyEvent`, `Input.insertText`) to the focused widget of
 *   the whole window: an Agent's `insertText` on a tab landed in a field of
 *   DevHub's own document that had the focus, and the page's field stayed
 *   empty. The guest's own input (`webContents.insertText`,
 *   `sendInputEvent`) reaches the guest whatever has the focus, and its
 *   events are the page's trusted ones (an Enter submits a form).
 * - **`Page.reload`** reloaded DevHub's document, and the guest went with
 *   it. `webContents.reload` reloads the page.
 *
 * What a CDP keyboard command says that an input event cannot is refused,
 * said: a composition in progress (`Input.imeSetComposition`; text arrives
 * whole through `Input.insertText`), and an editing command this module does
 * not know.
 */

import { SENDS_THE_FORM_AGAIN } from "../../model/browserAnswerWords.js";
import type { WebContentsDidStartNavigationEventParams } from "electron";
import { Refusal } from "../../model/refusal.js";
import { modifiersIn, TYPING_METHODS } from "./keys.js";
import { NEW_DOCUMENT_SCRIPTS } from "./policy.js";
import {
	ELECTRON_MODIFIERS,
	electronKeyName,
} from "../../model/electronKeys.js";
import { typesCharacter } from "../../model/keyPress.js";

export const GUEST_METHODS: ReadonlySet<string> = new Set([
	...TYPING_METHODS,
	"Page.reload",
]);

/** Electron's own input into a page, and its reload. */
export interface GuestPage {
	reload(): void;
	isLoadingMainFrame(): boolean;
	on: Electron.WebContents["on"];
	off: Electron.WebContents["off"];
	reloadIgnoringCache(): void;
	insertText(text: string): Promise<void>;
	sendInputEvent(event: Electron.KeyboardInputEvent): void;
	selectAll(): void;
	copy(): void;
	cut(): void;
	paste(): void;
	undo(): void;
	redo(): void;
	delete(): void;
}

/** One the page's own input cannot say. */
export class GuestRefusal extends Refusal {}

/** Those a key event may carry, done by the page's own. */
const COMMANDS = {
	selectAll: (page: GuestPage) => {
		page.selectAll();
	},
	copy: (page: GuestPage) => {
		page.copy();
	},
	cut: (page: GuestPage) => {
		page.cut();
	},
	paste: (page: GuestPage) => {
		page.paste();
	},
	undo: (page: GuestPage) => {
		page.undo();
	},
	redo: (page: GuestPage) => {
		page.redo();
	},
	deleteForward: (page: GuestPage) => {
		page.delete();
	},
} as const satisfies Record<string, (page: GuestPage) => void>;

/** `undefined` for one it does not name. */
function keyCodeOf(
	params: Readonly<Record<string, unknown>>,
): string | undefined {
	const key = params["key"];
	if (typeof key !== "string" || key.length === 0) return undefined;
	if (key === "Unidentified" || key === "Dead" || key === "Process")
		return undefined;
	// A character no key of a US keyboard spells (`日`): its text is all
	// there is to type.
	if (typesCharacter(key) && key.codePointAt(0)! > 0x7e) return undefined;
	return electronKeyName(key);
}

/** The input events one `Input.dispatchKeyEvent` is. */
export function keyEvents(
	params: Readonly<Record<string, unknown>>,
): Electron.KeyboardInputEvent[] {
	const type = params["type"];
	const bits =
		typeof params["modifiers"] === "number" ? params["modifiers"] : 0;
	const modifiers: Electron.KeyboardInputEvent["modifiers"] = modifiersIn(
		bits,
	).map((one) => ELECTRON_MODIFIERS[one]);
	if (params["autoRepeat"] === true) modifiers.push("isautorepeat");
	if (params["iskeypad"] === true) modifiers.push("iskeypad");
	const text = typeof params["text"] === "string" ? params["text"] : "";
	const keyCode = keyCodeOf(params);
	const chars = (): Electron.KeyboardInputEvent[] =>
		[...text].map((one) => ({ type: "char", keyCode: one, modifiers }));
	const key = (kind: "keyDown" | "keyUp"): Electron.KeyboardInputEvent[] => {
		if (keyCode === undefined)
			throw new GuestRefusal(
				`Input.dispatchKeyEvent の key ${JSON.stringify(params["key"])} は DevHub が押せるキーではない。その文字は Input.insertText で送る。`,
			);
		return [{ type: kind, keyCode, modifiers }];
	};
	switch (type) {
		case "keyDown":
			// A key with nothing to type (an arrow) is its key alone; one that
			// types is its key and its text, as Chromium's own keyDown is.
			return [
				...(keyCode === undefined && text.length > 0 ? [] : key("keyDown")),
				...chars(),
			];
		case "rawKeyDown":
			return key("keyDown");
		case "char":
			return chars();
		case "keyUp":
			// A key that was only its text has no key to let go of.
			return keyCode === undefined ? [] : key("keyUp");
		default:
			throw new GuestRefusal(
				`Input.dispatchKeyEvent の type ${JSON.stringify(type)} は使えない。使えるのは keyDown、rawKeyDown、char、keyUp。`,
			);
	}
}

/**
 * Answers whether the page is read again. One that is the answer to a form is
 * not: Chromium asks first whether to send the form again, a question Electron
 * does not have, and nothing happens. A page still loading would be loading
 * either way: then the reload has begun once the page goes, or asks to stay,
 * which it is given a moment for.
 */
export async function readAgain(
	page: Pick<
		GuestPage,
		"reload" | "reloadIgnoringCache" | "isLoadingMainFrame" | "on" | "off"
	>,
	ignoreCache = false,
): Promise<boolean> {
	const loading = page.isLoadingMainFrame();
	let began: (yes: boolean) => void = () => undefined;
	const begins = new Promise<boolean>((resolve) => {
		began = resolve;
	});
	const goes = (
		details: Pick<
			WebContentsDidStartNavigationEventParams,
			"isMainFrame" | "isSameDocument"
		>,
	) => {
		if (details.isMainFrame && !details.isSameDocument) began(true);
	};
	const stays = () => began(true);
	if (loading) {
		page.on("did-start-navigation", goes);
		page.on("will-prevent-unload", stays);
	}
	if (ignoreCache) page.reloadIgnoringCache();
	else page.reload();
	if (!loading) return page.isLoadingMainFrame();
	const late = setTimeout(() => began(false), BEGINS_MS);
	try {
		return await begins;
	} finally {
		clearTimeout(late);
		page.off("did-start-navigation", goes);
		page.off("will-prevent-unload", stays);
	}
}

/** How long a reload may take to begin: Chromium asks a page whether to stay for 1 s, and goes on. */
const BEGINS_MS = 2_000;

export const ANSWERS_A_FORM = `このページはフォームを送信した答えなので、読み込み直していません (${SENDS_THE_FORM_AGAIN}るため)。同じアドレスをフォームなしで開くなら \`devhub --tell browser navigate <url>\`、フォームをもう一度送るなら、その画面に戻って自分で送信してください。ページが変わっているかを見るだけなら snapshot で足ります。`;

/** One of `GUEST_METHODS`; answered as CDP does, `{}`. */
export async function deliverToGuest(
	page: GuestPage,
	method: string,
	params: Readonly<Record<string, unknown>>,
): Promise<Record<string, never>> {
	if (method === "Page.reload") {
		if (params["scriptToEvaluateOnLoad"] !== undefined)
			throw new GuestRefusal(
				`Page.reload の scriptToEvaluateOnLoad は使えない。${NEW_DOCUMENT_SCRIPTS}`,
			);
		if (!(await readAgain(page, params["ignoreCache"] === true)))
			throw new GuestRefusal(ANSWERS_A_FORM);
		return {};
	}
	if (method === "Input.insertText") {
		const text = params["text"];
		if (typeof text !== "string")
			throw new GuestRefusal("Input.insertText には text が要る。");
		if (text.length > 0) await page.insertText(text);
		return {};
	}
	if (method === "Input.dispatchKeyEvent") {
		const commands = Array.isArray(params["commands"])
			? params["commands"]
			: [];
		const unknown = commands.filter(
			(one) => typeof one !== "string" || !Object.hasOwn(COMMANDS, one),
		);
		if (unknown.length > 0)
			throw new GuestRefusal(
				`Input.dispatchKeyEvent の編集コマンド ${unknown.map((one) => JSON.stringify(one)).join(", ")} は DevHub のブラウザのページでは使えない。使えるのは ${Object.keys(COMMANDS).join(", ")}。`,
			);
		const events = keyEvents(params);
		if (commands.length > 0 && params["type"] !== "keyUp") {
			// The command is what the key means (Cmd+A on the Mac): done once,
			// on the key's way down, instead of the key's own text.
			for (const one of commands as (keyof typeof COMMANDS)[])
				COMMANDS[one](page);
			return {};
		}
		for (const event of events) page.sendInputEvent(event);
		return {};
	}
	if (method === "Input.imeSetComposition")
		throw new GuestRefusal(
			"Input.imeSetComposition は DevHub のブラウザのページでは使えない。テキストは Input.insertText でまとめて送る。",
		);
	throw new Error(
		`${method} is not one of the commands done by the page's own.`,
	);
}

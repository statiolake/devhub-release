import { type Result, ok, refused } from "../../model/result.js";
/**
 * What DevHub's own hands do for an Agent on a page DevHub filled a secret
 * into, until the page goes (`docs/secrets.md`, "Logins in the browser"): it is
 * still driven, and it answers nothing of what its fields hold. What the person
 * presses is never asked here. Pure.
 */

import { UNLOCKED_BY } from "./documentGuard.js";
import { WORKS_ON_FILLED } from "./policy.js";
import type {
	LocatorAction,
	LocatorStep,
	PageOperation,
} from "../../browserScript/protocol.js";
import { MODIFIER_BITS } from "./keys.js";
import type { BrowserCommand } from "./verbs.js";

const WHY =
	"DevHub がこのページにシークレットを入力したため、ページが変わるまで";

type Held = "goes on" | "refused";

/**
 * The verbs. One that is not here is refused, as a call that is not in `CALLS`
 * is.
 */
const VERBS: Readonly<Record<BrowserCommand["verb"], Held>> = {
	ask: "goes on",
	"cdp-endpoint": "goes on",
	click: "goes on",
	close: "goes on",
	"console-messages": "goes on",
	downloads: "goes on",
	drag: "refused",
	// Refused as every command an Agent names is (`DocumentGuard.agentCommand`).
	evaluate: "goes on",
	"file-upload": "goes on",
	"fill-form": "goes on",
	"fill-login": "goes on",
	"fill-secret": "goes on",
	"handle-dialog": "goes on",
	hover: "goes on",
	log: "goes on",
	logins: "goes on",
	navigate: "goes on",
	"navigate-back": "goes on",
	"navigate-forward": "goes on",
	"network-requests": "goes on",
	"press-key": "goes on",
	reload: "goes on",
	run: "goes on",
	"select-option": "goes on",
	snapshot: "goes on",
	status: "goes on",
	"tabs-close": "goes on",
	"tabs-list": "goes on",
	"tabs-new": "goes on",
	"tabs-select": "goes on",
	"take-screenshot": "goes on",
	type: "goes on",
	"wait-for": "goes on",
};

/** None: it goes on. */
export function verbRefusal(verb: BrowserCommand["verb"]): string | undefined {
	return VERBS[verb] === "goes on"
		? undefined
		: `${WHY} ${verb} は使えません (ページの内容を取り出せるため)。${WORKS_ON_FILLED} は使えます。${UNLOCKED_BY}`;
}

/** An operation of the page's, or of a locator's. */
export type PageCall =
	| Exclude<PageOperation, "locator">
	| `locator.${LocatorAction}`;

/** Those that go on act, or say where the page is. */
const CALLS: Readonly<Record<PageCall, Held>> = {
	url: "goes on",
	title: "goes on",
	goto: "goes on",
	reload: "goes on",
	loadState: "goes on",
	ariaSnapshot: "goes on",
	screenshot: "goes on",
	bringToFront: "goes on",
	close: "goes on",
	fillLogin: "goes on",
	"locator.click": "goes on",
	"locator.hover": "goes on",
	"locator.fill": "goes on",
	"locator.type": "goes on",
	"locator.press": "goes on",
	"locator.check": "goes on",
	"locator.selectOption": "goes on",
	// Asks once the page has gone.
	"locator.waitFor": "goes on",
	content: "refused",
	evaluate: "refused",
	"locator.count": "refused",
	"locator.isVisible": "refused",
	"locator.textContent": "refused",
	"locator.innerText": "refused",
	"locator.inputValue": "refused",
	"locator.getAttribute": "refused",
	"locator.isChecked": "refused",
};

/** None: it goes on. */
export function callRefusal(call: PageCall): string | undefined {
	return CALLS[call] === "goes on"
		? undefined
		: `${WHY} ${call.startsWith("locator.") ? call : `page.${call}`}() は使えません (ページの内容を答えるため)。click・fill・press・waitFor と page.ariaSnapshot() は使えます。${UNLOCKED_BY}`;
}

/** An attribute that says what an element is, not what it holds, compared whole. */
const PLAIN_ATTRIBUTE =
	/\[\s*(?:id|name|type|role|for|href|placeholder|autocomplete|aria-label|data-testid)\s*(?:=\s*(?:"[^"\\]*"|'[^'\\]*'|[\w-]+)\s*)?\]/gu;
const PLACE =
	/:(?:(?:first|last|only)-(?:child|of-type)|nth-(?:last-)?(?:child|of-type)\(\s*\d+\s*\))/gu;

/**
 * Each text is compared whole (`RESOLVE`), so that "there is none" is no way to
 * try a value letter by letter; or why they may not be asked.
 */
export function wholeSteps(
	steps: readonly LocatorStep[],
): Result<readonly LocatorStep[]> {
	for (const step of steps) {
		const found =
			step.kind === "css"
				? /^[\p{L}\p{N}\s_>+~,.#*-]*$/u.test(
						(step.selector ?? "")
							.replace(PLAIN_ATTRIBUTE, "")
							.replace(PLACE, ""),
					)
				: [step.name, step.text].every(
						(one) => one === undefined || typeof one === "string",
					);
		if (!found)
			return refused(
				`${WHY}、locator は要素を名前の全体でだけ探します: ${JSON.stringify(step.selector ?? "正規表現")} は使えません (値を少しずつ確かめられるため)。getByRole・getByLabel・getByText に文字列の名前を渡すか、CSS なら要素名・id・class と、[name="…"] のような属性の完全一致を使ってください。${UNLOCKED_BY}`,
			);
	}
	return ok(steps.map((step) => ({ ...step, whole: true })));
}

export function waitedOut(description: string): string {
	return `${WHY} ${description} があるかは確かめません。待つあいだにページは変わりませんでした。画面の様子は page.ariaSnapshot() で見られます (欄の値は伏せます)。${UNLOCKED_BY}`;
}

/** Said after "there is none" on a filled page. */
export const WHOLE_NAMES = `${WHY}、文字列の名前は一部ではなく全体で比べています。snapshot にある名前をそのまま渡してください。`;

/** Those that move, edit or send, and select or copy nothing by themselves. */
const KEYS: ReadonlySet<string> = new Set([
	"Enter",
	"Tab",
	"Escape",
	"Backspace",
	"Delete",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"PageUp",
	"PageDown",
	"Home",
	"End",
]);
const { Shift: SHIFT } = MODIFIER_BITS;

/**
 * None: it goes on. No key and no press of the mouse goes that selects, copies,
 * cuts or drags what is in the page.
 */
export function inputRefusal(
	method: string,
	params: Readonly<Record<string, unknown>>,
): string | undefined {
	return inputHeld(method, params)
		? undefined
		: `${WHY}、文字の入力と、修飾キーのない Enter・Tab・矢印などのキー (Shift+Tab も)、左ボタンの 1 回のクリックだけを送れます (ほかのキーの組み合わせ、ダブルクリック、ドラッグは、欄の値を選択してコピーできるため)。何も送っていません。${UNLOCKED_BY}`;
}

function inputHeld(
	method: string,
	params: Readonly<Record<string, unknown>>,
): boolean {
	const modifiers = Number(params["modifiers"] ?? 0);
	if (method === "Input.insertText") return true;
	if (method === "Input.dispatchKeyEvent") {
		const { key, commands } = params;
		if (typeof key !== "string") return false;
		if (Array.isArray(commands) && commands.length > 0) return false;
		return [...key].length === 1
			? (modifiers & ~SHIFT) === 0
			: KEYS.has(key) &&
					(modifiers === 0 || (key === "Tab" && modifiers === SHIFT));
	}
	if (method === "Input.dispatchMouseEvent") {
		const { type, button = "none", clickCount = 0 } = params;
		if (modifiers !== 0 || Number(clickCount) > 1) return false;
		return type === "mouseMoved" || type === "mouseWheel"
			? button === "none"
			: button === "left";
	}
	return false;
}

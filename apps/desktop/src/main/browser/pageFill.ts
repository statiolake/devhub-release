/**
 * Putting a value in a page's field, for every road that fills one: a verb's
 * `type`, `fill-form` and `select-option`, and a script's `locator.fill`,
 * `check` and `selectOption`.
 * What the field cannot take is refused, never passed over.
 */

import { later } from "../../model/later.js";
import { Refusal } from "../../model/refusal.js";
import type { MuxClient } from "./debuggerMux.js";
import { clickElement, pressKey } from "./pageHands.js";
import { callOn } from "./pagePoint.js";

/**
 * Run on the field: one that holds text has all of it selected, so that what
 * is typed takes its place ("type"); one that is not typed into (a slider, a
 * date, a colour) is set at once (""), or answers why it cannot be.
 */
export const TAKE_VALUE = `function(value){
	if (this instanceof HTMLInputElement && ['color', 'date', 'datetime-local', 'month', 'range', 'time', 'week'].includes(this.type)) {
		const before = this.value;
		this.value = value;
		if (this.value.toLowerCase() !== value.trim().toLowerCase()) {
			const became = this.value;
			this.value = before;
			return this.type + ' の欄に ' + JSON.stringify(value) + ' は入れられない' + (became === '' ? '' : ' (' + JSON.stringify(became) + ' になる)') + '。元の値のままにした。';
		}
		this.dispatchEvent(new Event('input', {bubbles: true}));
		this.dispatchEvent(new Event('change', {bubbles: true}));
		return '';
	}
	if (typeof this.select === 'function') this.select();
	else if (this.isContentEditable) {
		const range = document.createRange();
		range.selectNodeContents(this);
		const selection = getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
	}
	return 'type';
}`;

/** An option of a `<select>`, as an Agent asks for it: a `value` alone may be what is read on it, too. */
export interface WantedOption {
	readonly value?: string;
	readonly label?: string;
	readonly index?: number;
}

/** What `CHOOSE_OPTIONS` answers: the values chosen, or why it could not. */
export type ChosenOptions =
	| { readonly values: readonly string[] }
	| { readonly refused: string };

/** Run on a `<select>`: chooses `wanted` (`WantedOption`s) and no other. */
export const CHOOSE_OPTIONS = `function(wanted){
	if (!(this instanceof HTMLSelectElement)) return { refused: 'select (Playwright で選べるコンボボックス) ではない' };
	const options = [...this.options];
	const reads = (o, words) => o.label === words || o.text.trim() === words;
	const found = wanted.map(w => options.find(o =>
		(w.value !== undefined && (o.value === w.value || (w.label === undefined && reads(o, w.value)))) ||
		(w.label !== undefined && reads(o, w.label)) ||
		(w.index !== undefined && o.index === w.index)));
	const lost = wanted.filter((w, i) => !found[i]);
	if (lost.length) return { refused: '選択肢 ' + lost.map(w => JSON.stringify(w.value ?? w.label ?? w.index)).join(', ') + ' はない。あるのは ' + options.map(o => JSON.stringify(o.label)).join(', ') };
	for (const o of options) o.selected = found.includes(o);
	this.dispatchEvent(new Event('input', {bubbles: true}));
	this.dispatchEvent(new Event('change', {bubbles: true}));
	return { values: found.map(o => o.value) };
}`;

/**
 * Whether an element of the page is checked, `null` of one that is neither a
 * checkbox nor a radio button: the browser's own by what it is, any other by
 * what it says of itself (`aria-checked`).
 */
export const CHECKED = `(el) => {
	if (el.type === 'checkbox' || el.type === 'radio') return el.checked;
	const said = el.getAttribute('aria-checked');
	return said === null ? null : said === 'true';
}`;

/** What the field held is replaced by `value`, as Playwright's `fill` does. */
export async function fillElement(
	client: MuxClient,
	node: number,
	name: string,
	value: string,
): Promise<void> {
	await client.send("DOM.focus", { backendNodeId: node });
	const took = await callOn(client.send, node, TAKE_VALUE, [{ value }]);
	if (took === "") return;
	if (took !== "type") throw new Refusal(`${name}: ${String(took)}`);
	if (value.length === 0) await pressKey(client, "Delete");
	else await client.send("Input.insertText", { text: value });
}

/** Choose `wanted` in a `<select>`; answers the values chosen. */
export async function chooseOptions(
	client: MuxClient,
	node: number,
	name: string,
	wanted: readonly WantedOption[],
): Promise<readonly string[]> {
	const chosen = (await callOn(client.send, node, CHOOSE_OPTIONS, [
		{ value: wanted },
	])) as ChosenOptions;
	if ("refused" in chosen) throw new Refusal(`${name}: ${chosen.refused}`);
	return chosen.values;
}

/** How long a page may take to show a click on a box it draws itself. */
const TAKES_MS = 1_000;

/**
 * Check a checkbox or a radio button, or uncheck it, by the click a person
 * would make: none when it is so already, and refused when the click left it
 * as it was (a radio button is not unchecked by one).
 */
export async function setChecked(
	client: MuxClient,
	node: number,
	name: string,
	want: boolean,
): Promise<void> {
	const state = () =>
		callOn(
			client.send,
			node,
			`function(){ return this.isConnected ? (${CHECKED})(this) : 'gone'; }`,
		);
	const before = await state();
	if (typeof before !== "boolean")
		throw new Refusal(`${name} はチェックボックスでもラジオボタンでもない。`);
	if (before === want) return;
	await clickElement(client, node, name);
	const until = Date.now() + TAKES_MS;
	for (;;) {
		// A page may draw its box anew for the click, or move on: what became
		// of it is no longer this element's to say.
		const now = await state().catch(() => "gone");
		if (now === want || now === "gone") return;
		if (Date.now() >= until)
			throw new Refusal(`${name} をクリックしても状態が変わらなかった。`);
		await later(50);
	}
}

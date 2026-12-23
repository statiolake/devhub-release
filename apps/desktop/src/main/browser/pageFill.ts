/**
 * Putting a value in a page's field, for every road that fills one: a verb's
 * `type`, `fill-form` and `select-option`, and a script's `locator.fill`.
 * What the field cannot take is refused, never passed over.
 */

import { Refusal } from "../../model/refusal.js";
import type { MuxClient } from "./debuggerMux.js";
import { pressKey } from "./pageHands.js";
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

/** Run on a `<select>`: chooses `wanted` and no other; answers "" or why it cannot. */
export const CHOOSE_OPTIONS = `function(wanted){
	if (!(this instanceof HTMLSelectElement)) return 'select (Playwright で選べるコンボボックス) ではない';
	const options = [...this.options];
	const found = wanted.map(w => options.find(o => o.value === w || o.label === w || o.text.trim() === w));
	const lost = wanted.filter((w, i) => !found[i]);
	if (lost.length) return '選択肢 ' + lost.map(w => JSON.stringify(w)).join(', ') + ' はない。あるのは ' + options.map(o => JSON.stringify(o.label)).join(', ');
	for (const o of options) o.selected = found.includes(o);
	this.dispatchEvent(new Event('input', {bubbles: true}));
	this.dispatchEvent(new Event('change', {bubbles: true}));
	return '';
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

/** Choose `values` in a `<select>`, by value or label. */
export async function chooseOptions(
	client: MuxClient,
	node: number,
	name: string,
	values: readonly string[],
): Promise<void> {
	const refused = await callOn(client.send, node, CHOOSE_OPTIONS, [
		{ value: values },
	]);
	if (refused !== "") throw new Refusal(`${name}: ${String(refused)}`);
}

// @vitest-environment jsdom
/**
 * Whether a press at a place of an element reaches it, and what is there
 * when it does not (`COVERED_BY`, `pagePoint.ts`): the very source run on
 * the page's element, run here on jsdom's document.
 */
import { describe, expect, it } from "vitest";
import { COVERED_BY } from "./pagePoint.js";

const coveredBy = new Function(`return (${COVERED_BY})`)() as (
	this: Element,
	hit: Node,
) => string | null;

const at = (selector: string): Element => document.querySelector(selector)!;
/** What a press on `target` reaches, `hit` being the node at the point. */
const press = (target: string, hit: string | Node): string | null =>
	coveredBy.call(at(target), typeof hit === "string" ? at(hit) : hit);

describe("what a press at an element's place reaches", () => {
	it("is the element for it, what is in it — its text, its shadow tree — and the button, link or label it is part of", () => {
		document.body.innerHTML = `
			<button id="save"><span id="icon">*</span><span id="words">Save</span></button>
			<label id="agree"><input id="box" type="checkbox"><span id="drawn"></span> Agree</label>
			<label id="other" for="named">Name</label><input id="named">
			<div id="host"></div>`;
		at("#host").attachShadow({ mode: "open" }).innerHTML = "<b>deep</b>";
		expect(press("#save", "#save")).toBeNull();
		expect(press("#save", "#icon")).toBeNull();
		expect(press("#save", at("#words").firstChild!)).toBeNull();
		// The words let a press through to their button.
		expect(press("#words", "#save")).toBeNull();
		// A checkbox drawn by its label: a press there turns it.
		expect(press("#box", "#drawn")).toBeNull();
		expect(press("#named", "#other")).toBeNull();
		expect(
			press("#host", at("#host").shadowRoot!.querySelector("b")!),
		).toBeNull();
	});

	it("is said when it is something else: what it is, and the dialog it is in", () => {
		document.body.innerHTML = `
			<button id="save">Save</button>
			<div class="veil dark"></div>
			<div role="dialog" id="cookies" aria-label="Cookie の設定"><p aria-label="${"長".repeat(80)}">x</p></div>`;
		expect(press("#save", ".veil")).toBe('<div class="veil dark">');
		expect(press("#save", "#cookies")).toBe(
			'<div id="cookies"> 「Cookie の設定」',
		);
		expect(press("#save", "p")).toBe(
			`<p> 「${"長".repeat(60)}…」 (<div id="cookies"> 「Cookie の設定」 の中)`,
		);
		// What the element is in is not the element.
		expect(press("#save", document.body)).toBe("<body>");
	});
});

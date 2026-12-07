// @vitest-environment jsdom
/**
 * How an element the person commented on is named and found again
 * (`elementIdentity.ts`): the very sources DevHub's isolated world runs,
 * run here on jsdom's document.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
	IDENTIFY_SOURCE,
	LOCATE_SOURCE,
	type ElementIdentity,
	type Located,
} from "./elementIdentity.js";

const identify = new Function(`return (${IDENTIFY_SOURCE})`)() as (
	this: Element,
) => ElementIdentity;
const locate = new Function(`return (${LOCATE_SOURCE})`)() as (
	wanted: readonly (readonly [string, string])[],
) => Located[];

const of = (selector: string): ElementIdentity =>
	identify.call(document.querySelector(selector)!);

beforeEach(() => {
	document.body.innerHTML = `
		<main>
			<form>
				<button data-testid="save" id="save-button">Save</button>
				<button id="cancel">Cancel</button>
				<input name="email" aria-label="Email" value="secret@example.test">
				<button aria-label="Close dialog">×</button>
			</form>
			<ul class="items">
				<li><span>One</span></li>
				<li><span>Two</span></li>
				<li><span>Three</span></li>
			</ul>
			<section id="panel"><div><p>first</p><p>  second
				line  </p></div></section>
			<div id="dup">a</div><div id="dup">b</div>
		</main>`;
});

describe("naming an element", () => {
	it("prefers a test id, then an id, an aria-label, a field's name", () => {
		expect(of("[data-testid=save]").selector).toBe('[data-testid="save"]');
		expect(of("#cancel").selector).toBe("#cancel");
		expect(of("[aria-label='Close dialog']").selector).toBe(
			'button[aria-label="Close dialog"]',
		);
		// Its aria-label comes before its name, and both are unique.
		expect(of("input").selector).toBe('input[aria-label="Email"]');
	});

	it("walks a structural path from the nearest named ancestor, else from body, when the element has nothing of its own", () => {
		expect(of("#panel p:nth-of-type(2)").selector).toBe(
			"#panel > div > p:nth-of-type(2)",
		);
		const second = of("ul li:nth-of-type(2) span");
		expect(second.selector).toBe("body > main > ul > li:nth-of-type(2) > span");
		expect(document.querySelectorAll(second.selector)).toHaveLength(1);
	});

	it("never uses an attribute that is not unique", () => {
		const first = of("div#dup");
		expect(first.selector).not.toBe("#dup");
		expect(document.querySelectorAll(first.selector)).toHaveLength(1);
		expect(document.querySelector(first.selector)?.textContent).toBe("a");
	});

	it("gives an XPath indexed where siblings share a tag, the text folded, and never a field's value", () => {
		const second = of("#panel p:nth-of-type(2)");
		expect(second.xpath).toBe("/html/body/main/section/div/p[2]");
		expect(second.text).toBe("second line");
		expect(second.tag).toBe("p");
		const field = of("input");
		expect(field.text).toBe("Email");
		expect(JSON.stringify(field)).not.toContain("secret@example.test");
	});
});

describe("finding it again", () => {
	it("finds by the selector, else by the XPath, and says null when the page no longer has it", () => {
		const save = of("[data-testid=save]");
		const span = of("ul li:nth-of-type(3) span");
		const found = locate([
			[save.selector, save.xpath],
			["#gone", span.xpath],
			["#gone", "/html/body/nothing"],
			["::bad selector", ""],
		]);
		expect(found[0]).not.toBeNull();
		expect(found[1]).not.toBeNull();
		expect(found[2]).toBeNull();
		expect(found[3]).toBeNull();
		document.querySelector("[data-testid=save]")!.remove();
		document.querySelector("form")!.remove();
		expect(locate([[save.selector, save.xpath]])[0]).toBeNull();
	});
});

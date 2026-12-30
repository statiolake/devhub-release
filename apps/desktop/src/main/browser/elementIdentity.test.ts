// @vitest-environment jsdom
/**
 * The very sources DevHub's isolated world runs (`elementIdentity.ts`), run
 * here on jsdom's document.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
	FIND_SOURCE,
	IDENTIFY_SOURCE,
	type ElementIdentity,
} from "./elementIdentity.js";

const identify = new Function(`return (${IDENTIFY_SOURCE})`)() as (
	this: Element,
) => ElementIdentity;
const find = new Function(`return (${FIND_SOURCE})`)() as (
	selector: string,
	xpath: string,
) => Element | null;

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
		// Its name is unique too.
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
		const long = document.querySelector("#cancel")!;
		long.textContent = "a".repeat(200);
		expect(of("#cancel").text).toBe("a".repeat(200));
		long.textContent = "a".repeat(201);
		expect(of("#cancel").text).toBe(`${"a".repeat(200)}…`);
		const field = of("input");
		expect(field.text).toBe("Email");
		expect(JSON.stringify(field)).not.toContain("secret@example.test");
	});
});

describe("finding it again", () => {
	it("finds by the selector, else by the XPath, and says null when the page no longer has it", () => {
		const save = of("[data-testid=save]");
		const span = of("ul li:nth-of-type(3) span");
		expect(find(save.selector, save.xpath)?.id).toBe("save-button");
		expect(find("#gone", span.xpath)?.textContent).toBe("Three");
		expect(find("#gone", "/html/body/nothing")).toBeNull();
		expect(find("::bad selector", "")).toBeNull();
		document.querySelector("form")!.remove();
		expect(find(save.selector, save.xpath)).toBeNull();
	});
});

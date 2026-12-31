import { ok, refused } from "../../model/result.js";
// @vitest-environment jsdom
/**
 * What a field is given, and what it cannot take: the sources `pageFill.ts`
 * runs on the page's element, run here on jsdom's document.
 */
import { describe, expect, it, vi } from "vitest";
import type { MuxClient } from "./debuggerMux.js";
import {
	CHECKED,
	CHOOSE_OPTIONS,
	chooseOptions,
	fillElement,
	setChecked,
	TAKE_VALUE,
	type ChosenOptions,
	type WantedOption,
} from "./pageFill.js";
import { fakeOf } from "../../model/fake.testKit.js";

const takeValue = new Function(`return (${TAKE_VALUE})`)() as (
	this: Element,
	value: string,
) => string;
const chooseIn = new Function(`return (${CHOOSE_OPTIONS})`)() as (
	this: Element,
	wanted: readonly WantedOption[],
) => ChosenOptions;
const checked = new Function(`return (${CHECKED})`)() as (
	element: Element,
) => boolean | null;

/** The document's one field, and the events it hears. */
const field = <T extends HTMLElement>(html: string) => {
	document.body.innerHTML = html;
	const element = document.body.firstElementChild as T;
	const heard: string[] = [];
	for (const type of ["input", "change"])
		element.addEventListener(type, () => heard.push(type));
	return { element, heard };
};

/** A page whose field answers `value`, and what it was sent after. */
const answering = (value: unknown) => {
	const send = vi.fn(async (method: string) =>
		method === "DOM.resolveNode"
			? { object: { objectId: "1" } }
			: { result: { value } },
	);
	const typed = () =>
		send.mock.calls
			.map(([method]) => method)
			.filter((method) => method.startsWith("Input."));
	return { client: fakeOf<MuxClient>("MuxClient", { send }), typed };
};

describe("a field given a value", () => {
	it("that holds text has all of it selected, for what is typed to replace", () => {
		const { element } = field<HTMLInputElement>('<input value="before">');
		expect(takeValue.call(element, "after")).toBe("type");
		expect([element.selectionStart, element.selectionEnd]).toEqual([0, 6]);
	});

	it("that is editable text has all of it selected too", () => {
		const { element } = field("<div>before <b>and</b> after</div>");
		Object.defineProperty(element, "isContentEditable", { value: true });
		expect(takeValue.call(element, "new")).toBe("type");
		expect(getSelection()!.toString()).toBe("before and after");
	});

	it("that is not typed into is set at once, and the page hears it", () => {
		const { element, heard } = field<HTMLInputElement>(
			'<input type="range" min="0" max="10" value="2">',
		);
		expect(takeValue.call(element, "7")).toBe("");
		expect(element.value).toBe("7");
		expect(heard).toEqual(["input", "change"]);
	});

	it("that it cannot hold keeps what it held, and says so", () => {
		const { element, heard } = field<HTMLInputElement>(
			'<input type="range" min="0" max="10" value="2">',
		);
		expect(takeValue.call(element, "70")).toContain('"10" になる');
		expect(element.value).toBe("2");
		expect(heard).toEqual([]);
	});
});

describe("a choice in a select", () => {
	const SELECT =
		'<select><option value="a">Apple</option><option value="b">Berry</option></select>';

	it("is by value, by what is read on it or by its place, and answers the values chosen", () => {
		const { element, heard } = field<HTMLSelectElement>(SELECT);
		expect(chooseIn.call(element, [{ value: "Berry" }])).toEqual({
			kind: "ok",
			value: ["b"],
		});
		expect(element.value).toBe("b");
		expect(heard).toEqual(["input", "change"]);
		for (const [wanted, value] of [
			[{ value: "a" }, "a"],
			[{ label: "Berry" }, "b"],
			[{ index: 0 }, "a"],
		] as const) {
			expect(chooseIn.call(element, [wanted])).toEqual(ok([value]));
			expect(element.value).toBe(value);
		}
	});

	it("that is not there changes nothing, and names those that are", () => {
		const { element, heard } = field<HTMLSelectElement>(SELECT);
		const why = JSON.stringify(
			chooseIn.call(element, [{ value: "Cherry" }]),
		).replaceAll("\\", "");
		expect(why).toContain('"Cherry" はない');
		expect(why).toContain('"Apple", "Berry"');
		expect(element.value).toBe("a");
		expect(heard).toEqual([]);
	});

	it("is refused of anything else", () => {
		const { element } = field("<div></div>");
		expect(chooseIn.call(element, [{ value: "a" }])).toEqual({
			kind: "refused",
			refusal: expect.stringContaining("ではない") as string,
		});
	});
});

describe("whether a box is checked", () => {
	it("is the browser's own word of a checkbox or a radio button, and aria-checked's of any other", () => {
		for (const [html, is] of [
			['<input type="checkbox" checked>', true],
			['<input type="checkbox" aria-checked="true">', false],
			['<input type="radio" checked>', true],
			['<div role="switch" aria-checked="true"></div>', true],
			['<div role="checkbox" aria-checked="mixed"></div>', false],
			["<div></div>", null],
			["<input>", null],
		] as const)
			expect(checked(field(html).element), html).toBe(is);
	});

	it("is left alone when it is so already, whoever draws the box, and is refused of what is no box", async () => {
		for (const [value, want] of [
			[true, true],
			[false, false],
		] as const) {
			const box = answering(value);
			await setChecked(box.client, 7, "News", want);
			expect(box.typed()).toEqual([]);
		}
		await expect(
			setChecked(answering(null).client, 7, "News", true),
		).rejects.toThrow("News はチェックボックスでもラジオボタンでもない");
	});
});

describe("what the field answers", () => {
	it("is typed over, left as set, or a refusal by the field's name", async () => {
		const text = answering("type");
		await fillElement(text.client, 7, "Name", "x");
		expect(text.typed()).toEqual(["Input.insertText"]);
		const set = answering("");
		await fillElement(set.client, 7, "Volume", "7");
		expect(set.typed()).toEqual([]);
		const no = answering("入れられない");
		await expect(fillElement(no.client, 7, "Volume", "70")).rejects.toThrow(
			"Volume: 入れられない",
		);
		expect(no.typed()).toEqual([]);
		await expect(
			chooseOptions(answering(refused("はない")).client, 7, "Fruit", [
				{ value: "Cherry" },
			]),
		).rejects.toThrow("Fruit: はない");
	});
});

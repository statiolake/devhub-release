import { randomInt } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handedOut } from "../secrets/handedOut.js";

const { Item } = vi.hoisted(() => {
	class Item {
		constructor(readonly of: Record<string, string | Blob>) {}
		get types() {
			return Object.keys(this.of);
		}
		getType = async (type: string) => new Blob([this.of[type]!], { type });
	}
	return { Item };
});
type Item = InstanceType<typeof Item>;
let on: Item[] = [];
let asked = false;
/** Set: what the clipboard is read as comes late. */
let reading: Promise<void> | undefined;
const says = async () =>
	Promise.all(on.map(async (one) => (await one.getType("text/plain")).text()));
vi.mock("../electron.js", () => ({
	electron: {
		ClipboardItem: Item,
		clipboard: {
			read: async () => {
				const then = on;
				asked = true;
				await reading;
				return then;
			},
			write: async (items: Item[]) => (on = items),
			clear: () => (on = []),
		},
	},
}));
import { keepClipboard, letPersonCopy } from "./clipboardKept.js";

const copy = (text: string) => (on = [new Item({ "text/plain": text })]);
/** A page of one frame, whose own listener is heard before DevHub's. */
const page = {
	devhub: async (method: string) =>
		method === "Page.getFrameTree"
			? { frameTree: { frame: { id: "F" } } }
			: { executionContextId: 1 },
};
const secret = String(randomInt(10_000_000, 99_999_999));
handedOut.add(secret);

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(async () => {
	await vi.advanceTimersByTimeAsync(10_000);
	vi.useRealTimers();
});

describe("the clipboard, once an Agent pressed on a page with a secret", () => {
	it("is put back as it was when the page copies the secret, each time", async () => {
		copy("the person's");
		await keepClipboard(page);
		for (let n = 0; n < 2; n += 1) {
			copy(`key=${secret}`);
			await vi.advanceTimersByTimeAsync(100);
			expect(await says()).toEqual(["the person's"]);
		}
	});

	it("is emptied when it was empty", async () => {
		on = [];
		await keepClipboard(page);
		copy(secret);
		await vi.advanceTimersByTimeAsync(100);
		expect(on).toEqual([]);
	});

	it("keeps what else is copied meanwhile, and a secret the person had there", async () => {
		copy("old");
		await keepClipboard(page);
		copy("new");
		await vi.advanceTimersByTimeAsync(100);
		copy(secret);
		await vi.advanceTimersByTimeAsync(100);
		expect(await says()).toEqual(["new"]);
		await vi.advanceTimersByTimeAsync(10_000);
		copy(secret);
		await keepClipboard(page);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await says()).toEqual([secret]);
	});

	it("keeps what the person copies there, from their own press on", async () => {
		copy("old");
		await keepClipboard(page);
		await letPersonCopy(page);
		copy(secret);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await says()).toEqual([secret]);
		// An Agent's next press is looked after again.
		copy("old");
		await keepClipboard(page);
		copy(secret);
		await vi.advanceTimersByTimeAsync(100);
		expect(await says()).toEqual(["old"]);
	});

	it("is looked at for a page though another's press, on a secret there already, ends its own look", async () => {
		copy(secret);
		let read: (() => void) | undefined;
		reading = new Promise((done) => (read = done));
		asked = false;
		const first = keepClipboard(page);
		await vi.waitFor(() => expect(asked).toBe(true));
		await letPersonCopy(page);
		reading = undefined;
		copy("old");
		const other = { devhub: page.devhub };
		await keepClipboard(other);
		read!();
		await first;
		// Its look stands: the person's press on it ends it.
		await letPersonCopy(other);
		copy(secret);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await says()).toEqual([secret]);
	});

	it("is looked at for as long as the last press lets the page copy", async () => {
		copy("old");
		await keepClipboard(page);
		await vi.advanceTimersByTimeAsync(4_000);
		await keepClipboard(page);
		await vi.advanceTimersByTimeAsync(4_900);
		copy(secret);
		await vi.advanceTimersByTimeAsync(100);
		expect(await says()).toEqual(["old"]);
	});
});

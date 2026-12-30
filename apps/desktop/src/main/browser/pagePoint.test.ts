/**
 * Where an Agent's input lands, by the verbs themselves, on a page stood in for
 * as Chromium's debugger speaks of one (measured on Chromium 158):
 * `DOM.getNodeForLocation` and a screenshot's clip count from the document's
 * corner, everything else from the corner of what is seen.
 */
import { anAgentId } from "../../model/ids.testKit.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("../electron.js", () => ({ electron: {} }));

import { browserCommand } from "./browserCommand.testKit.js";
import { DebuggerMux } from "./debuggerMux.js";
import { BrowserDriver } from "./driver.js";
import type { GuestPage } from "./guestCommands.js";
import { callOn, framePoint, placesOf, type BoxModel } from "./pagePoint.js";
import type { BrowserTab, WorkspaceBrowser } from "./types.js";
import { fromHere, noCredentials } from "./browserHost.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { debuggedPage } from "./debugger.testKit.js";

interface Box {
	readonly id: number;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	/** Kept at its place in what is seen, over the rest (`position: fixed`). */
	readonly fixed?: boolean;
	/** An iframe of another site. */
	readonly remote?: boolean;
}

const quad = (x: number, y: number, width: number, height: number) => [
	x,
	y,
	x + width,
	y,
	x + width,
	y + height,
	x,
	y + height,
];

/**
 * A page 4000×3000 seen 1000×700 at a time, its elements in document
 * coordinates, a later one over an earlier one; and an Agent's driver on it.
 */
function pageOf(
	elements: readonly Box[],
	start: {
		readonly scroll?: { readonly x: number; readonly y: number };
		/** The document's left edge: below 0 on a right-to-left page. */
		readonly left?: number;
		/** Every node goes before it is reached. */
		readonly going?: boolean;
		/** How far a pinched page is seen from its layout viewport's corner. */
		readonly offset?: { readonly x: number; readonly y: number };
		/** Called as the pointer moves with no button held. */
		readonly moved?: (page: { elements: Box[] }) => void;
	} = {},
) {
	const left = start.left ?? 0;
	const offset = start.offset ?? { x: 0, y: 0 };
	const page = {
		elements: [...elements],
		scroll: start.scroll ?? { x: 0, y: 0 },
	};
	const within = (value: number, low: number, high: number) =>
		Math.min(high, Math.max(low, value));
	const seen = (one: Box) =>
		one.fixed === true
			? one
			: { ...one, x: one.x - page.scroll.x, y: one.y - page.scroll.y };
	const middle = (one: Box) => {
		if (one.fixed === true) return;
		page.scroll = {
			x: within(one.x + one.width / 2 - 500, left, left + 3000),
			y: within(one.y + one.height / 2 - 350, 0, 2300),
		};
	};
	const find = (id: unknown): Box =>
		page.elements.find((one) => one.id === id)!;
	/** An object's id names its context (`worlds.ts`): the page's own, 1. */
	const objectId = (id: unknown) => `1.1.${String(id)}`;
	const idOf = (object: unknown) => Number(String(object).split(".").at(-1));
	/** What each press, release and held move reached, at which client point. */
	const heard: string[] = [];
	const shots: Record<string, unknown>[] = [];
	const answer = (method: string, params: Record<string, unknown>): unknown => {
		const id = params["backendNodeId"];
		switch (method) {
			case "Page.getLayoutMetrics":
				return {
					cssVisualViewport: {
						clientWidth: 1000,
						clientHeight: 700,
						pageX: page.scroll.x,
						pageY: page.scroll.y,
						offsetX: offset.x,
						offsetY: offset.y,
					},
				};
			case "Page.getFrameTree":
				return { frameTree: { frame: { id: "top" } } };
			case "DOM.scrollIntoViewIfNeeded": {
				const at = seen(find(id));
				if (
					at.x < 0 ||
					at.y < 0 ||
					at.x + at.width > 1000 ||
					at.y + at.height > 700
				)
					middle(find(id));
				return {};
			}
			case "DOM.getContentQuads": {
				const at = seen(find(id));
				return { quads: [quad(at.x, at.y, at.width, at.height)] };
			}
			case "DOM.getBoxModel": {
				const at = seen(find(id));
				const box = quad(at.x, at.y, at.width, at.height);
				return {
					model: {
						content: box,
						border: box,
						width: at.width,
						height: at.height,
					},
				};
			}
			case "DOM.getNodeForLocation": {
				const at = {
					x: Number(params["x"]) - page.scroll.x,
					y: Number(params["y"]) - page.scroll.y,
				};
				if (at.x < 0 || at.y < 0 || at.x >= 1000 || at.y >= 700)
					throw new Error("No node found at given location");
				const top = page.elements
					.filter((one) => {
						const box = seen(one);
						return (
							at.x >= box.x &&
							at.y >= box.y &&
							at.x < box.x + box.width &&
							at.y < box.y + box.height
						);
					})
					.at(-1);
				return { backendNodeId: top?.id ?? 0, frameId: "top" };
			}
			case "DOM.describeNode":
				// 0 is the document's root element, where nothing else is:
				// told with the frame it is in.
				return {
					node:
						id === 0
							? { frameId: "top" }
							: find(id).remote === true
								? { frameId: "elsewhere" }
								: {},
				};
			case "DOM.resolveNode":
				if (start.going === true) throw new Error("the node is gone");
				return { object: { objectId: objectId(id) } };
			case "Runtime.enable":
				debugged.says("Runtime.executionContextCreated", {
					context: { id: 1, name: "", auxData: { isDefault: true } },
				});
				return {};
			case "Accessibility.getFullAXTree":
				return { nodes: [] };
			case "Page.captureScreenshot":
				shots.push(params);
				return { data: "" };
			case "Input.dispatchMouseEvent":
				start.moved?.(page);
				return {};
			case "Runtime.callFunctionOn": {
				const source = String(params["functionDeclaration"]);
				const args = params["arguments"] as {
					value?: unknown;
					objectId?: string;
				}[];
				if (source.includes("isConnected")) return { result: { value: true } };
				if (source.includes("scrollIntoView")) {
					middle(find(idOf(params["objectId"])));
					return { result: {} };
				}
				if (source.includes("function (hit)"))
					return {
						result: { value: `<over-${String(idOf(args[0]?.objectId))}>` },
					};
				if (source.includes("function (kind")) {
					const [kind, x, y] = args.map((one) => one.value);
					heard.push(
						`${String(kind)} ${String(idOf(params["objectId"]))} at ${String(x)},${String(y)}`,
					);
				}
				return { result: {} };
			}
			default:
				return {};
		}
	};
	const debugged = debuggedPage(answer);
	const mux = new DebuggerMux(debugged.page, {} as GuestPage);
	const tab = fakeOf<BrowserTab>("BrowserTab", {
		unloaded: undefined,
		problem: undefined,
		id: 1,
		container: FULL_SESSION,
		mux,
		contents: {
			getURL: () => "https://example.com/",
			getTitle: () => "Example",
			isLoading: () => false,
			isDestroyed: () => false,
		},
	});
	const nothing = () => () => undefined;
	const browser = fakeOf<WorkspaceBrowser>("WorkspaceBrowser", {
		workspaceId: "w1",
		control: {
			act: (_what: string, run: () => unknown) => run(),
			offReason: () => undefined,
			takeWords: () => undefined,
		},
		audit: { record: () => undefined },
		tabs: () => [tab],
		activeTab: () => tab,
		ready: () => Promise.resolve(),
		onTabClosed: nothing,
		onDialog: nothing,
		downloads: () => [],
		fileChooser: () => undefined,
		dialog: () => undefined,
		touch: () => undefined,
	});
	const driver = new BrowserDriver(browser, () => [], noCredentials);
	const run = (...words: string[]) =>
		driver.run(browserCommand(words), {
			agentId: anAgentId("a1"),
			agentName: "Agent",
			...fromHere,
			// A picture's bytes are answered, not written.
			local: false,
			cwd: "/home/user",
			folder: undefined,
		});
	return { page, heard, shots, mux, run, driver };
}

const button = { id: 7, x: 1500, y: 1200, width: 100, height: 40 };

describe("a picture written on this Mac", () => {
	it("is kept with its Agent when it names no file, and at its own path when it does", async () => {
		const { driver } = pageOf([]);
		const cwd = makeTempDir("devhub-picture-");
		const kept: string[] = [];
		const take = (...words: string[]) =>
			driver.run(browserCommand(["take-screenshot", ...words]), {
				...fromHere,
				agentId: anAgentId("a1"),
				agentName: "Agent",
				cwd,
				folder: cwd,
				keepPicture: (name) => {
					kept.push(name);
					return `/kept/${name}`;
				},
			});
		const answer = await take();
		expect(kept).toEqual([expect.stringMatching(/^page-.*\.png$/u)]);
		expect(answer.data).toMatchObject({ path: `/kept/${kept[0]!}` });
		expect(answer.message).toContain("閉じられるとこのファイルも消える");
		const named = await take("--filename", "shot.png");
		expect(kept).toHaveLength(1);
		expect(named.data).toMatchObject({ path: join(cwd, "shot.png") });
		expect(named.message).not.toContain("消える");
		expect(existsSync(join(cwd, "shot.png"))).toBe(true);
	});
});

describe("where an Agent's press lands", () => {
	it.each([
		["not scrolled", { x: 0, y: 0 }, { x: 700, y: 400 }],
		["scrolled across", { x: 150, y: 0 }, { x: 850, y: 400 }],
		["scrolled down", { x: 0, y: 150 }, { x: 700, y: 550 }],
		["scrolled both ways", { x: 600, y: 900 }, { x: 1300, y: 1300 }],
	])(
		"is the element clicked, on a page %s with it in sight",
		async (_how, scroll, corner) => {
			// Its neighbours are where a point off by the scroll would land.
			const one = { ...button, ...corner };
			const { heard, run } = pageOf(
				[
					{ id: 1, x: -4000, y: 0, width: 8000, height: 3000 },
					{ ...one, id: 8, x: one.x - scroll.x, y: one.y - scroll.y },
					one,
				],
				{ scroll },
			);
			await run("click", "--ref", "e7");
			const at = `${String(corner.x - scroll.x + 50)},${String(corner.y - scroll.y + 20)}`;
			expect(heard).toEqual([`down 7 at ${at}`, `up 7 at ${at}`]);
		},
	);

	it("is the element on a right-to-left page, scrolled left of where its document starts", async () => {
		const { heard, run } = pageOf([{ ...button, x: -1800 }], { left: -3000 });
		await run("click", "--ref", "e7");
		expect(heard).toEqual(["down 7 at 500,350", "up 7 at 500,350"]);
	});

	it("is the element in a pinched page, its events at the layout viewport's point", async () => {
		const { heard, run } = pageOf([{ ...button, x: 100, y: 100 }], {
			offset: { x: 200, y: 300 },
		});
		await run("click", "--ref", "e7");
		expect(heard).toEqual(["down 7 at 350,420", "up 7 at 350,420"]);
	});

	it("is what is in sight of an element wider than the page", async () => {
		const { heard, run } = pageOf([
			{ id: 7, x: 0, y: 100, width: 4000, height: 40 },
		]);
		await run("click", "--ref", "e7");
		expect(heard[0]).toBe("down 7 at 500,120");
	});

	it("is another place of an element something covers the centre of", async () => {
		const { heard, run } = pageOf([
			{ ...button, x: 100, y: 100 },
			{ id: 9, x: 140, y: 90, width: 200, height: 200 },
		]);
		await run("click", "--ref", "e7");
		expect(heard[0]).toMatch(/^down 7 at 116\.\d+,106\.\d+$/u);
	});

	it("is an element brought from under the page's fixed header", async () => {
		const { page, heard, run } = pageOf(
			[button, { id: 9, x: 0, y: 0, width: 1000, height: 120, fixed: true }],
			{ scroll: { x: 1200, y: 1150 } },
		);
		await run("click", "--ref", "e7");
		expect(page.scroll).toEqual({ x: 1050, y: 870 });
		expect(heard).toEqual(["down 7 at 500,350", "up 7 at 500,350"]);
	});

	it("is where the element went when the page moved it as the pointer came", async () => {
		let once = false;
		const { heard, run } = pageOf([{ ...button, x: 100, y: 100 }], {
			moved: (page) => {
				if (once) return;
				once = true;
				page.elements = [{ ...button, x: 400, y: 300 }];
			},
		});
		await run("click", "--ref", "e7");
		expect(heard).toEqual(["down 7 at 450,320", "up 7 at 450,320"]);
	});

	it("is not made, and says so, on an element that never holds still", async () => {
		let step = 0;
		const { heard, run } = pageOf([{ ...button, x: 100, y: 100 }], {
			moved: (page) => {
				step += 1;
				page.elements = [{ ...button, x: 100 + 200 * step, y: 100 }];
			},
		});
		await expect(run("click", "--ref", "e7")).rejects.toThrow(
			/^e7 は動き続けていて/u,
		);
		expect(heard).toEqual([]);
	});

	it("is measured for a drag's end once its start is pressed: bringing one into view scrolls the other away", async () => {
		const { heard, run } = pageOf([
			{ id: 7, x: 300, y: 300, width: 100, height: 50 },
			{ id: 8, x: 3000, y: 2500, width: 100, height: 50 },
		]);
		await run("drag", "--start-ref", "e7", "--end-ref", "e8");
		expect(heard).toEqual([
			"down 7 at 350,325",
			"move 8 at 500,350",
			"up 8 at 500,350",
		]);
	});
});

describe("a press that would not reach its element", () => {
	it.each(["click", "hover"])(
		"is refused for %s, naming what is over it, and nothing is pressed",
		async (verb) => {
			const { heard, run } = pageOf([
				button,
				{ id: 9, x: 0, y: 0, width: 1000, height: 700, fixed: true },
			]);
			await expect(
				run(verb, "--ref", "e7", "--element", "Save"),
			).rejects.toThrow(
				/^Save は <over-9> に覆われていて、ポインタが届かない \(x 500, y 350\)。頼まれた操作はしていない。/u,
			);
			expect(heard).toEqual([]);
		},
	);

	it("is refused for an element no scroll brings into sight, or with no size", async () => {
		const { heard, run } = pageOf([
			{ ...button, x: -900 },
			{ id: 8, x: 10, y: 10, width: 0, height: 0 },
		]);
		await expect(run("click", "--ref", "e7")).rejects.toThrow(
			/^e7 はページの見える範囲 \(1000×700\) の外 \(x -900, y /u,
		);
		await expect(run("click", "--ref", "e8")).rejects.toThrow(
			/^e8 は描かれておらず/u,
		);
		expect(heard).toEqual([]);
	});

	it("is refused on an iframe of another process, which it would not get into", async () => {
		const { heard, run } = pageOf([{ ...button, remote: true }]);
		await expect(run("click", "--ref", "e7")).rejects.toThrow(
			/別のサイトの枠（iframe）か sandbox の付いた枠で、DevHub からは中が見えない。.*押していない。.* cdp-endpoint/u,
		);
		expect(heard).toEqual([]);
	});

	it("is made on the page's blank part, below its body", async () => {
		const { heard, mux } = pageOf([button]);
		const client = mux.open(() => undefined);
		for (const type of ["mousePressed", "mouseReleased"])
			await client.send("Input.dispatchMouseEvent", {
				type,
				x: 900,
				y: 600,
				button: "left",
				clickCount: 1,
			});
		expect(heard).toEqual(["down 0 at 900,600", "up 0 at 900,600"]);
		client.close();
	});

	it("is refused to a CDP client pressing off what is seen of the page; the release after it is not", async () => {
		const { heard, mux } = pageOf([button]);
		const client = mux.open(() => undefined);
		const mouse = (type: string) =>
			client.send("Input.dispatchMouseEvent", { type, x: 1500, y: 20 });
		await expect(mouse("mousePressed")).rejects.toThrow(
			/^\(1500, 20\) はページの見える範囲の外/u,
		);
		await expect(mouse("mouseReleased")).resolves.toEqual({});
		expect(heard).toEqual([]);
		client.close();
	});

	it("fails when what is at its place could not be looked up; the release after it does not", async () => {
		const { heard, mux } = pageOf([button], { going: true });
		const client = mux.open(() => undefined);
		const mouse = (type: string) =>
			client.send("Input.dispatchMouseEvent", { type, x: 900, y: 600 });
		await expect(mouse("mousePressed")).rejects.toThrow(
			/^\(900, 600\) に何があるかを調べられなかったので、押していない: .*the node is gone/u,
		);
		await expect(mouse("mouseReleased")).resolves.toEqual({});
		expect(heard).toEqual([]);
		client.close();
	});
});

describe("a picture of one element", () => {
	it("is cut from where it is in the document, past what is seen when it is larger", async () => {
		const { shots, run } = pageOf(
			[button, { id: 8, x: 500, y: 1200, width: 2400, height: 300 }],
			{ scroll: { x: 1200, y: 900 } },
		);
		await run("take-screenshot", "--ref", "e7");
		expect(shots.at(-1)).toEqual({
			format: "png",
			clip: { x: 1500, y: 1200, width: 100, height: 40, scale: 1 },
		});
		await run("take-screenshot", "--ref", "e8");
		expect(shots.at(-1)).toEqual({
			format: "png",
			captureBeyondViewport: true,
			clip: { x: 500, y: 1200, width: 2400, height: 300, scale: 1 },
		});
	});
});

describe("a function run on an element", () => {
	const sending = (answer: object) => (method: string) =>
		Promise.resolve(
			method === "DOM.resolveNode" ? { object: { objectId: "1" } } : answer,
		);

	it("answers what it returned", async () => {
		const send = sending({ result: { value: 3 } });
		await expect(callOn(send, 1, "() => 3")).resolves.toBe(3);
	});

	it("refuses with the page's own words when the page threw", async () => {
		const send = sending({
			result: {},
			exceptionDetails: { exception: { description: "TypeError: no" } },
		});
		await expect(callOn(send, 1, "() => 3")).rejects.toThrow("TypeError: no");
	});
});

describe("the arithmetic of a point", () => {
	it("tries each part in sight by its centre, then around it", () => {
		const seen = { width: 1000, height: 700 };
		const places = placesOf(
			[quad(-100, 0, 300, 60), quad(0, 690, 90, 60), quad(1200, 0, 50, 50)],
			seen,
		);
		expect(places.slice(0, 2)).toEqual([
			{ x: 100, y: 30 },
			{ x: 45, y: 695 },
		]);
		// Each part's eight others, and nothing of the one out of sight.
		expect(places).toHaveLength(2 + 16);
		expect(
			places.every(
				(at) => at.x > 0 && at.x < seen.width && at.y > 0 && at.y < seen.height,
			),
		).toBe(true);
	});

	it("puts a point over an iframe in its own viewport, past its border, however it is drawn", () => {
		// 500×400 inside a 10 px border.
		const plain: BoxModel = {
			content: quad(110, 60, 500, 400),
			border: quad(100, 50, 520, 420),
			width: 520,
			height: 420,
		};
		expect(framePoint(plain, { x: 210, y: 100 })).toEqual({ x: 100, y: 40 });
		const half: BoxModel = {
			...plain,
			content: quad(105, 55, 250, 200),
			border: quad(100, 50, 260, 210),
		};
		expect(framePoint(half, { x: 155, y: 75 })).toEqual({ x: 100, y: 40 });
		// Turned a quarter round: across is down the page.
		const turned: BoxModel = {
			...plain,
			content: [600, 60, 600, 560, 200, 560, 200, 60],
			border: [610, 50, 610, 570, 190, 570, 190, 50],
		};
		const at = framePoint(turned, { x: 560, y: 160 });
		expect(at.x).toBeCloseTo(100);
		expect(at.y).toBeCloseTo(40);
	});
});

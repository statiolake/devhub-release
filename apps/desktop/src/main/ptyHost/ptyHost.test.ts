/**
 * The pty host end to end, in one process: main's ledger
 * (`AttachmentManager`), main's side of the host (`PtyHostClient`) and the
 * host's work (`PtyHost`), wired by fake ports and a fake utility process,
 * on fake machine streams and the real engine. What a page sees is what
 * arrives on the port main handed it.
 */

import type { PageId } from "../../model/pageId.js";
import type { GridSize } from "../../model/geometry.js";
import { aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import {
	TERMINAL_CALLS,
	TERMINAL_PORT_CHANNEL,
	TERMINAL_PROTOCOL_VERSION,
	TerminalFailure,
	type TerminalResult,
	type AttachmentId,
} from "../../ipc/terminal.js";
import type { ControlToPage } from "../../ipc/terminalControl.js";
import { AttachmentManager } from "../terminal/attachments.js";
import { CancellationToken, pageTarget } from "../terminal/ports.js";
import type { PtyLaunch } from "../terminal/pty.js";
import type { PtyEvent, PtyInput, PtySnapshot } from "../pty/ptyServer.js";
import {
	PtyHostClient,
	type HostedPage,
	type PtyHostProcess,
} from "./client.js";
import { PtyHost, type HostPort, type HostStream } from "./host.js";
import type { FromPtyHost, PtyHostToPage, ToPtyHost } from "./protocol.js";
import { LibGhosttyVt } from "./vt/libghosttyVt.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { fakesOf } from "../../model/fake.testKit.js";

const WASM = fileURLToPath(
	new URL("../../../vendor/libghostty-vt/ghostty-vt.wasm", import.meta.url),
);
let engine: LibGhosttyVt;
beforeAll(async () => {
	engine = await LibGhosttyVt.load(readFileSync(WASM));
});

/** A machine's stream, in memory: its launch, its watches, and its end. */
class FakeStream implements HostStream {
	readonly typed: { id: string; input: PtyInput }[] = [];
	readonly sized: { id: string; size: GridSize }[] = [];
	readonly watched: string[] = [];
	stopped = false;
	readonly started = Promise.resolve();
	readonly #watches = new Map<string, ((event: PtyEvent) => void)[]>();
	constructor(
		readonly launch: PtyLaunch,
		readonly end: (reason: string) => void,
	) {}
	watch(
		id: string,
		on: (event: PtyEvent) => void,
	): Promise<{ readonly snapshot: PtySnapshot; dispose(): void }> {
		this.watched.push(id);
		const list = this.#watches.get(id) ?? [];
		list.push(on);
		this.#watches.set(id, list);
		return Promise.resolve({
			snapshot: {
				cols: 80,
				rows: 24,
				vt: new TextEncoder().encode("$ "),
				facts: { title: "", command: "sh", cwd: "/ws" },
				alternate: false,
				history: 0,
				historyLimit: 2000,
			},
			dispose: () => {
				this.#watches.set(
					id,
					(this.#watches.get(id) ?? []).filter((one) => one !== on),
				);
			},
		});
	}
	subscribe(): { dispose(): void } {
		return { dispose: () => undefined };
	}
	input(id: string, input: PtyInput): Promise<void> {
		this.typed.push({ id, input });
		return Promise.resolve();
	}
	resize(id: string, size: GridSize): Promise<void> {
		this.sized.push({ id, size });
		return Promise.resolve();
	}
	stop(): void {
		this.stopped = true;
	}
	/** A PTY's program wrote `text`. */
	wrote(id: PageId, text: string): void {
		for (const on of this.#watches.get(id) ?? [])
			on({ kind: "output", id, bytes: new TextEncoder().encode(text) });
	}
	/** A PTY's program ended. */
	exited(id: PageId): void {
		for (const on of this.#watches.get(id) ?? [])
			on({ kind: "exited", id, exit: { code: null, signal: null } });
	}
}

/** One end of an entangled pair; delivery is a task later, as a real port's is. */
class FakePort implements HostPort {
	peer: FakePort | undefined;
	closed = false;
	private readonly hearing: ((event: { data: unknown }) => void)[] = [];
	private readonly closing: (() => void)[] = [];
	postMessage(message: unknown): void {
		const peer = this.peer;
		if (this.closed || peer === undefined || peer.closed) return;
		setTimeout(() => {
			if (peer.closed) return;
			for (const listener of peer.hearing) listener({ data: message });
		}, 0);
	}
	on(
		...[event, listener]:
			| ["message", (event: { data: unknown }) => void]
			| ["close", () => void]
	): void {
		if (event === "message") this.hearing.push(listener);
		else this.closing.push(listener);
	}
	start(): void {}
	close(): void {
		if (this.closed) return;
		this.closed = true;
		const peer = this.peer;
		if (peer !== undefined && !peer.closed) {
			peer.closed = true;
			for (const listener of peer.closing) listener();
		}
	}
}

const PORTS = fakesOf<Electron.MessagePortMain, FakePort>("MessagePortMain");

function channel() {
	const port1 = new FakePort();
	const port2 = new FakePort();
	port1.peer = port2;
	port2.peer = port1;
	return { port1: PORTS.as(port1), port2: PORTS.as(port2) };
}

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page as main and the test see it: what it was sent, and its port. */
class FakePage implements HostedPage {
	destroyed = false;
	readonly sent: [string, unknown][] = [];
	ports: { generation: number; port: FakePort }[] = [];
	readonly news = new Map<string, ControlToPage[]>();
	readonly #replies = new Map<number, (result: TerminalResult<void>) => void>();
	#nextRid = 1;
	constructor(readonly id: number) {}
	isDestroyed() {
		return this.destroyed;
	}
	postMessage(
		channelName: string,
		message: unknown,
		transfer: Electron.MessagePortMain[] = [],
	) {
		expect(channelName).toBe(TERMINAL_PORT_CHANNEL);
		const port = PORTS.of(transfer[0]!);
		const { generation } = message as { generation: number };
		this.ports.push({ generation, port });
		port.on("message", (event) => {
			const data = event.data as PtyHostToPage;
			if (data.type === "reply") {
				this.#replies.get(data.rid)?.(data.result);
				return;
			}
			const list = this.news.get(data.channelId) ?? [];
			list.push(data.message);
			this.news.set(data.channelId, list);
		});
	}
	send(channelName: string, ...args: unknown[]) {
		this.sent.push([channelName, args[0]]);
	}
	control(request: unknown): Promise<TerminalResult<void>> {
		const port = this.ports.at(-1)!.port;
		const rid = this.#nextRid++;
		return new Promise((resolve) => {
			this.#replies.set(rid, resolve);
			port.postMessage({ type: "control", rid, request });
		});
	}
}

const SURFACE = "page:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:r0000000a";
const TARGET = pageTarget(
	THIS_MACHINE,
	aWorkspaceId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
	aPageId("r0000000a"),
	"/ws",
);

function world() {
	const streams: FakeStream[] = [];
	const hosts: { host: PtyHost; crash: (code?: number) => void }[] = [];
	const killed: number[] = [];
	const launch = (): PtyHostProcess => {
		const toMain: ((message: FromPtyHost) => void)[] = [];
		const exits: ((code: number) => void)[] = [];
		let dead = false;
		const host = new PtyHost({
			post: (message) =>
				setTimeout(() => {
					if (!dead) for (const listener of toMain) listener(message);
				}, 0),
			openStream: (streamLaunch, ended) => {
				if (streamLaunch.file === "/missing") throw new Error("no such file");
				const stream = new FakeStream(streamLaunch, ended);
				streams.push(stream);
				return stream;
			},
			loadVt: () => Promise.resolve(engine),
		});
		const index = hosts.length;
		hosts.push({
			host,
			crash: (code = 70) => {
				dead = true;
				for (const listener of exits) listener(code);
			},
		});
		return {
			postMessage: (message: ToPtyHost, transfer?: object[]) => {
				if (dead) return;
				host.receive(message, (transfer ?? []) as HostPort[]);
			},
			onMessage: (listener) => toMain.push(listener),
			onExit: (listener) => exits.push(listener),
			kill: () => {
				dead = true;
				killed.push(index);
				// A killed utility process exits, as Electron's does.
				setTimeout(() => {
					for (const listener of exits) listener(15);
				}, 0);
			},
		};
	};
	const logs: string[] = [];
	/** How many hosts there were each time a terminal was said to be drawn. */
	const drawn: number[] = [];
	const client = new PtyHostClient({
		launch,
		channel,
		drawn: () => drawn.push(hosts.length),
		log: (line) => logs.push(line),
	});
	const endedByItself: string[] = [];
	const plansEnded: string[] = [];
	let counter = 0;
	const manager = new AttachmentManager({
		randomBytes: (count) =>
			Uint8Array.from({ length: count }, () => (counter += 13) & 0xff),
		onEndedByItself: ({ surfaceKey }) => endedByItself.push(surfaceKey),
		hosted: client,
	});
	client.onEnded((id, reason) => manager.hostedEnded(id, reason));
	/** A view of PTY `pty` on `page`; one pool key per PTY, as `surfaces.ts` makes. */
	const attach = async (
		page: FakePage,
		channelId = "c1",
		file = "/tmux",
		pty = aPageId("r0000000a"),
	) => {
		const permit = manager.beginAttach(
			TARGET,
			SURFACE,
			String(page.id),
			new CancellationToken(),
		);
		try {
			return await manager.attach(permit, {
				surfaceKey: SURFACE,
				viewLabel: String(page.id),
				target: TARGET,
				plan: (planned) => ({
					launch: { ...planned, file },
					ended: () => {
						plansEnded.push(file);
					},
				}),
				client: {
					file,
					args: ["attach-session", "-t", "=devhub-pty"],
					cwd: "/",
					env: {},
				},
				size: { cols: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 },
				route: { page, channelId },
				pool: `local\u0000devhub-pty:${pty}`,
				pty: { id: pty, stream: "local" },
			});
		} finally {
			permit.release();
		}
	};
	return {
		streams,
		hosts,
		killed,
		client,
		manager,
		attach,
		logs,
		endedByItself,
		plansEnded,
		drawn,
	};
}

const identity = (receipt: {
	attachmentId: AttachmentId;
	targetGeneration: number;
}) => ({
	surfaceKey: SURFACE,
	attachmentId: receipt.attachmentId,
	targetGeneration: receipt.targetGeneration,
});

describe("a view of a PTY in the pty host", () => {
	it("is started there, on its machine's stream, and its page's requests pass between the page and the host only", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		expect(w.manager.hostedGeneration(receipt.attachmentId)).toBe(1);
		expect(receipt.schemaVersion).toBe(TERMINAL_PROTOCOL_VERSION);
		// The port came before the answer, and the view is the host's, on
		// the machine's one stream: a control client of the PTY session.
		expect(page.ports.map((p) => p.generation)).toEqual([1]);
		expect(w.streams).toHaveLength(1);
		expect(w.streams[0]!.launch.args).toEqual([
			"-C",
			"attach-session",
			"-t",
			"=devhub-pty",
		]);
		await settle();
		expect(w.streams[0]!.watched).toEqual(["r0000000a"]);
		const reply = await page.control({
			...identity(receipt),
			message: { kind: "resize", cols: 100, rows: 40 },
		});
		expect(reply).toEqual({ ok: true, value: undefined });
		await settle();
		expect(w.streams[0]!.sized).toEqual([
			{ id: "r0000000a", size: { cols: 100, rows: 40 } },
		]);
	});

	it("shares its machine's stream with every other view on it", async () => {
		const w = world();
		await w.attach(new FakePage(3), "c1", "/tmux", aPageId("r0000000a"));
		await w.attach(new FakePage(4), "c2", "/tmux", aPageId("r0000000b"));
		await settle();
		expect(w.streams).toHaveLength(1);
		expect(w.streams[0]!.watched).toEqual(["r0000000a", "r0000000b"]);
	});

	it("refuses a request for a view the page was not given", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		await settle();
		const wrong = await page.control({
			...identity(receipt),
			targetGeneration: receipt.targetGeneration + 1,
			message: { kind: "visible", visible: false },
		});
		expect(wrong).toMatchObject({
			ok: false,
			error: { code: "wrong_attachment" },
		});
		const other = new FakePage(4);
		await w.attach(other, "c9", "/tmux", aPageId("r0000000b"));
		await settle();
		// The other page's port, with the first page's handle.
		const stolen = await other.control({
			...identity(receipt),
			message: { kind: "visible", visible: false },
		});
		expect(stolen).toMatchObject({
			ok: false,
			error: { code: "wrong_attachment" },
		});
	});

	it("refuses a request of no known shape", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		await settle();
		const reply = await page.control({
			...identity(receipt),
			message: { kind: "select-window", window: 1 },
		});
		expect(reply).toMatchObject({
			ok: false,
			error: { code: "invalid_request" },
		});
	});

	it("is let go of when main's ledger detaches it, and gives back what its machine held", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		await settle();
		w.manager.detach({ ...identity(receipt), viewLabel: "3" });
		expect(w.manager.count).toBe(0);
		await settle();
		expect(page.news.get("c1")!.at(-1)).toEqual({
			kind: "ended",
			reason: "detached",
		});
		expect(w.plansEnded).toEqual(["/tmux"]);
		expect(w.endedByItself).toEqual([]);
		// The PTY and the stream are the machine's: neither is ended.
		expect(w.streams[0]!.stopped).toBe(false);
	});

	it("says when its program ended", async () => {
		const w = world();
		const page = new FakePage(3);
		await w.attach(page);
		await settle();
		w.streams[0]!.exited(aPageId("r0000000a"));
		await settle();
		expect(w.manager.count).toBe(0);
		expect(w.endedByItself).toEqual([SURFACE]);
		expect(w.plansEnded).toEqual(["/tmux"]);
	});

	it("says when the stream that carried it ended, its program still running", async () => {
		const w = world();
		const page = new FakePage(3);
		await w.attach(page);
		await settle();
		w.streams[0]!.end("the connection was lost");
		await settle();
		expect(w.manager.count).toBe(0);
		expect(page.news.get("c1")!.at(-1)).toEqual({
			kind: "ended",
			reason: "stream_ended",
		});
	});

	it("that could not be started is refused, and gives back what its machine held", async () => {
		const w = world();
		const page = new FakePage(3);
		await expect(w.attach(page, "c1", "/missing")).rejects.toMatchObject({
			code: "pty_unavailable",
		});
		await settle();
		expect(w.manager.count).toBe(0);
		expect(w.plansEnded).toEqual(["/missing"]);
	});
});

describe("when the pty host ends", () => {
	it("its clients leave the ledger, the page is told, and the next attach starts a new host", async () => {
		const w = world();
		const page = new FakePage(3);
		await w.attach(page);
		w.hosts[0]!.crash();
		expect(w.manager.count).toBe(0);
		expect(w.plansEnded).toEqual(["/tmux"]);
		expect(w.endedByItself).toEqual([]);
		expect(page.sent).toEqual([
			[TERMINAL_CALLS.onRestarted.channel, { generation: 1 }],
		]);
		const again = await w.attach(page);
		expect(w.hosts).toHaveLength(2);
		expect(w.manager.hostedGeneration(again.attachmentId)).toBe(2);
		expect(page.ports.map((p) => p.generation)).toEqual([1, 2]);
	});

	it("an attach it had not answered is refused as host_restarted", async () => {
		const w = world();
		const page = new FakePage(3);
		const pending = w.attach(page);
		w.hosts[0]!.crash();
		await expect(pending).rejects.toBeInstanceOf(TerminalFailure);
		await expect(pending).rejects.toMatchObject({ code: "host_restarted" });
		expect(w.manager.count).toBe(0);
	});

	it("and is given up on, an attach is refused until the terminals are restarted", async () => {
		const w = world();
		const page = new FakePage(3);
		for (let i = 0; i < 3; i++) {
			await w.attach(page);
			w.hosts.at(-1)!.crash();
		}
		expect(w.client.available).toBe(false);
		// There is nowhere else for a client to run: the attach is refused.
		await expect(w.attach(page)).rejects.toMatchObject({
			code: "pty_unavailable",
		});
		expect(w.hosts).toHaveLength(3);
		// "Restart Terminals": a new host is started for the next attach.
		w.client.restart();
		expect(w.client.available).toBe(true);
		const receipt = await w.attach(page);
		expect(w.hosts).toHaveLength(4);
		expect(w.manager.hostedGeneration(receipt.attachmentId)).toBe(4);
	});

	it("restarted on request, it ends with its clients, its pages are told, and that is no crash", async () => {
		const w = world();
		const page = new FakePage(3);
		await w.attach(page);
		await w.attach(new FakePage(4), "c2");
		w.client.restart();
		expect(w.killed).toEqual([0]);
		expect(w.manager.count).toBe(0);
		expect(page.sent).toEqual([
			[TERMINAL_CALLS.onRestarted.channel, { generation: 1 }],
		]);
		await settle();
		// The killed host's own exit is not counted, and is not news.
		for (let i = 0; i < 2; i++) {
			await w.attach(page);
			w.client.restart();
			await settle();
		}
		expect(w.client.available).toBe(true);
		expect(w.logs.join("\n")).not.toMatch(/ended with exit code/u);
		const again = await w.attach(page);
		expect(w.manager.hostedGeneration(again.attachmentId)).toBe(4);
	});
});

it("says once that a terminal is drawn, when a page acknowledges a frame", async () => {
	const w = world();
	const page = new FakePage(1);
	const receipt = await w.attach(page);
	await settle();
	expect(w.drawn).toEqual([]);
	const ack = (seq: number) =>
		page.control({ ...identity(receipt), message: { kind: "ack", seq } });
	await ack(1);
	await ack(2);
	await settle();
	expect(w.drawn).toEqual([1]);
});

describe("the pool: one view per PTY, whatever is on screen", () => {
	it("keeps a view when its page goes, and hands it to the next page with the whole picture", async () => {
		const w = world();
		const first = new FakePage(1);
		await w.attach(first, "c1");
		await settle();
		w.client.pageGone(first);
		await settle();
		const second = new FakePage(2);
		const receipt = await w.attach(second, "c2");
		await settle(50);
		// The same view: the PTY was watched once.
		expect(w.streams[0]!.watched).toEqual(["r0000000a"]);
		const news = second.news.get("c2") ?? [];
		expect(news.some((message) => message.kind === "layout")).toBe(true);
		expect(news.some((message) => message.kind === "pane")).toBe(true);
		expect(
			await second.control({
				...identity(receipt),
				message: { kind: "ack", seq: 0 },
			}),
		).toEqual({ ok: true, value: undefined });
	});

	it("gives the view to the later of two attaches made while the engine loads", async () => {
		const w = world();
		const page = new FakePage(1);
		const [first, second] = await Promise.allSettled([
			w.attach(page, "c1"),
			w.attach(page, "c2"),
		]);
		expect(first.status).toBe("rejected");
		if (second.status !== "fulfilled") throw second.reason;
		await settle();
		// One view, and it is the second's: none is left with the first.
		expect(w.streams[0]!.watched).toEqual(["r0000000a"]);
		expect(w.hosts[0]!.host.clientCount).toBe(1);
		expect(
			await page.control({
				...identity(second.value),
				message: { kind: "ack", seq: 0 },
			}),
		).toEqual({ ok: true, value: undefined });
	});

	it("moves the view to a second page on the same surface, and tells the first", async () => {
		// One attachment per surface (`replaceSurface`): the newer page has
		// it, and the PTY is not watched twice.
		const w = world();
		const first = new FakePage(1);
		await w.attach(first, "c1");
		await w.attach(new FakePage(2), "c2");
		await settle();
		expect(w.streams[0]!.watched).toEqual(["r0000000a"]);
		expect(first.news.get("c1")?.at(-1)).toEqual({
			kind: "ended",
			reason: "detached",
		});
	});
});

describe("broadcast: what the person types in one terminal goes to its set", () => {
	const A = aPageId("r0000000a");
	const B = aPageId("r0000000b");
	const set = (...ids: PageId[]) => ({ stream: "local", ids });
	const key = (name: string) => ({ kind: "keys" as const, keys: [name] });

	it("writes keys, text and pastes to every PTY of the set, and a mouse report to its own alone", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		w.client.setBroadcast([set(A, B)]);
		await page.control({ ...identity(receipt), message: key("a") });
		await page.control({
			...identity(receipt),
			message: { kind: "text", text: "日本" },
		});
		await page.control({
			...identity(receipt),
			message: { kind: "paste", text: "ls\n" },
		});
		w.streams[0]!.wrote(A, "\u001b[?1000;1006h");
		await page.control({
			...identity(receipt),
			message: {
				kind: "mouse",
				input: {
					x: 0,
					y: 0,
					shift: false,
					alt: false,
					ctrl: false,
					action: "press",
					button: 0,
				},
			},
		});
		const typed = w.streams[0]!.typed;
		expect(typed.map((one) => `${one.id} ${one.input.kind}`)).toEqual([
			"r0000000a keys",
			"r0000000b keys",
			"r0000000a bytes",
			"r0000000b bytes",
			"r0000000a paste",
			"r0000000b paste",
			// The pointer is in this view only.
			"r0000000a bytes",
		]);
		expect(typed[2]!.input).toEqual(typed[3]!.input);
		expect(typed[6]!.input).toEqual({
			kind: "bytes",
			bytes: new TextEncoder().encode("\u001b[<0;1;1M"),
		});
	});

	it("stops when the set is taken back, and a PTY in no set types to itself alone", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		// Another tab's set: this view's PTY is not in it.
		w.client.setBroadcast([set(B, aPageId("r0000000c"))]);
		await page.control({ ...identity(receipt), message: key("a") });
		w.client.setBroadcast([set(A, B)]);
		await page.control({ ...identity(receipt), message: key("b") });
		w.client.setBroadcast([]);
		await page.control({ ...identity(receipt), message: key("c") });
		expect(w.streams[0]!.typed.map((one) => one.id)).toEqual([
			"r0000000a",
			"r0000000a",
			"r0000000b",
			"r0000000a",
		]);
	});

	it("is said again to a host started after the first ended", async () => {
		const w = world();
		const first = new FakePage(3);
		await w.attach(first);
		w.client.setBroadcast([set(A, B)]);
		w.hosts[0]!.crash();
		await settle();
		const page = new FakePage(4);
		const receipt = await w.attach(page);
		await page.control({ ...identity(receipt), message: key("a") });
		expect(w.streams.at(-1)!.typed.map((one) => one.id)).toEqual([
			"r0000000a",
			"r0000000b",
		]);
	});

	it("is by machine: a set of another machine's PTYs of the same ids is not this view's", async () => {
		const w = world();
		const page = new FakePage(3);
		const receipt = await w.attach(page);
		w.client.setBroadcast([{ stream: "elsewhere", ids: [A, B] }]);
		await page.control({ ...identity(receipt), message: key("a") });
		expect(w.streams[0]!.typed.map((one) => one.id)).toEqual([A]);
	});
});

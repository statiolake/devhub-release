import { describe, expect, it } from "vitest";
import type { TrustItemWire, TrustReviewWire } from "../../ipc/trust.js";
import { TrustBroker } from "./trustBroker.js";

function folder(path: string): TrustItemWire {
	return {
		kind: "unit",
		key: `folder\0local\0${path}`,
		unit: {
			kind: "folder",
			machine: "local",
			path,
			reason: "not-a-repository",
		},
		folder: path,
		realFolder: path,
		ancestors: ["/srv"],
	};
}

function server(name: string, required: boolean): TrustItemWire {
	return {
		kind: "mcp-server",
		key: `server\0local\0${name}`,
		machine: "local",
		folder: "/a",
		server: {
			name,
			file: "/a/.mcp.json",
			identity: { transport: "http", url: "https://x" },
		},
		changed: false,
		required,
	};
}

const NO = { trusted: false };
const YES = { trusted: true };

function presented() {
	const shown: {
		kind: "open" | "update" | "close";
		review?: TrustReviewWire;
	}[] = [];
	let ids = 0;
	const broker = new TrustBroker(
		{
			open: (review) => shown.push({ kind: "open", review }),
			update: (review) => shown.push({ kind: "update", review }),
			close: () => shown.push({ kind: "close" }),
		},
		() => `batch-${String((ids += 1))}`,
	);
	return { broker, shown };
}

describe("TrustBroker", () => {
	it("asks once for everything that arrives while the question is open, sharing a row asked twice", async () => {
		const { broker, shown } = presented();
		const first = broker.ask({
			requester: "Reviewer",
			items: [folder("/a"), folder("/b")],
		});
		const second = broker.ask({
			requester: "Writer",
			items: [folder("/b"), folder("/c")],
		});
		expect(shown.map((each) => each.kind)).toEqual(["open", "update"]);
		const review = broker.current();
		expect(review?.entries.map((entry) => entry.item.folder)).toEqual([
			"/a",
			"/b",
			"/c",
		]);
		expect(review?.entries[1]?.requesters).toEqual(["Reviewer", "Writer"]);
		broker.answer("batch-1", [
			{ key: "folder\0local\0/b" },
			{ key: "folder\0local\0/c", parent: "/srv" },
		]);
		expect(await first).toEqual([NO, YES]);
		expect(await second).toEqual([YES, { trusted: true, parent: "/srv" }]);
		expect(shown.at(-1)?.kind).toBe("close");
		expect(broker.current()).toBeUndefined();
	});

	it("answers no to everything when the question is cancelled, and opens a new one after", async () => {
		const { broker, shown } = presented();
		const first = broker.ask({ requester: "x", items: [folder("/a")] });
		broker.cancelled("batch-1");
		expect(await first).toEqual([NO]);
		void broker.ask({ requester: "x", items: [folder("/a")] });
		expect(shown.filter((each) => each.kind === "open")).toHaveLength(2);
		expect(broker.current()?.batchId).toBe("batch-2");
		// The close that follows an answer is no second answer.
		broker.cancelled("batch-1");
		expect(broker.current()?.batchId).toBe("batch-2");
	});

	it("refuses an answer to a question not open, or naming a row it does not have", () => {
		const { broker } = presented();
		void broker.ask({ requester: "x", items: [folder("/a")] });
		expect(() => broker.answer("batch-9", [])).toThrow(/not the one open/);
		expect(() =>
			broker.answer("batch-1", [{ key: "folder\0local\0/z" }]),
		).toThrow(/no row/);
		expect(() =>
			broker.answer("batch-1", [{ key: "folder\0local\0/a", parent: "/etc" }]),
		).toThrow(/not a folder the row/);
		expect(broker.current()).toBeDefined();
	});

	it("marks a shared server required when any Agent waiting on it cannot start without it", () => {
		const { broker } = presented();
		void broker.ask({ requester: "Claude", items: [server("docs", false)] });
		void broker.ask({ requester: "Cursor", items: [server("docs", true)] });
		const entry = broker.current()?.entries[0];
		expect(entry?.requesters).toEqual(["Claude", "Cursor"]);
		expect(entry?.item).toMatchObject({ required: true });
	});

	it("fails every waiter when there is nowhere to ask", async () => {
		const broker = new TrustBroker(
			{
				open: () => {
					throw new Error("no window");
				},
				update: () => undefined,
				close: () => undefined,
			},
			() => "batch",
		);
		await expect(
			broker.ask({ requester: "x", items: [folder("/a")] }),
		).rejects.toThrow("no window");
		expect(broker.current()).toBeUndefined();
	});
});

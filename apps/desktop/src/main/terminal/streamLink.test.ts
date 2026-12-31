import type { EventPort } from "../../ipc/eventPort.js";
import { describe, expect, it } from "vitest";

import { encodeLinkFrame, LinkFrameReader } from "../../ipc/frames.js";
import { StreamLink } from "./streamLink.js";

/** A link port whose far end is this test. */
function fakePort() {
	const posted: unknown[] = [];
	let onMessage: (event: { data: unknown }) => void = () => undefined;
	let onClose: () => void = () => undefined;
	let closed = false;
	const port: EventPort = {
		postMessage: (message) => posted.push(message),
		on(event: "message" | "close", listener: (event: never) => void) {
			if (event === "message")
				onMessage = listener as (event: { data: unknown }) => void;
			else onClose = listener as () => void;
			return port;
		},
		start: () => undefined,
		close: () => {
			if (closed) return;
			closed = true;
			onClose();
		},
	};
	return {
		port,
		posted,
		closed: () => closed,
		send: (data: unknown) => onMessage({ data }),
	};
}

function fakeStdin() {
	const reader = new LinkFrameReader();
	const frames: unknown[] = [];
	let ended = false;
	return {
		frames,
		ended: () => ended,
		stdin: {
			write: (bytes: Uint8Array) => {
				expect(ended).toBe(false);
				frames.push(...reader.push(bytes));
			},
			end: () => {
				ended = true;
			},
		},
	};
}

function linked(numbers: readonly number[]) {
	const ports = new Map(numbers.map((number) => [number, fakePort()]));
	const stdin = fakeStdin();
	const faults: string[] = [];
	const link = new StreamLink(
		new Map([...ports].map(([number, fake]) => [number, fake.port])),
		stdin.stdin,
		(reason) => faults.push(reason),
	);
	return { link, ports, stdin, faults };
}

describe("a stream's link", () => {
	it("frames each port's messages onto stdin, and stdout's frames to their ports", () => {
		const { link, ports, stdin } = linked([1, 2]);
		ports.get(2)?.send({ a: 1 });
		ports.get(1)?.send("b");
		expect(stdin.frames).toEqual([
			{ kind: "message", port: 2, message: { a: 1 } },
			{ kind: "message", port: 1, message: "b" },
		]);
		const bytes = encodeLinkFrame({
			kind: "message",
			port: 1,
			message: [true],
		});
		link.received(bytes.subarray(0, 5));
		expect(ports.get(1)?.posted).toEqual([]);
		link.received(bytes.subarray(5));
		expect(ports.get(1)?.posted).toEqual([[true]]);
	});

	it("says a port's close here as its end, and ends stdin once every port is closed", () => {
		const { link, ports, stdin } = linked([1, 2]);
		ports.get(1)?.port.close();
		expect(stdin.frames).toEqual([{ kind: "end", port: 1 }]);
		expect(stdin.ended()).toBe(false);
		// The program's end of port 2.
		link.received(encodeLinkFrame({ kind: "end", port: 2 }));
		expect(ports.get(2)?.closed()).toBe(true);
		expect(stdin.frames).toEqual([{ kind: "end", port: 1 }]);
		expect(stdin.ended()).toBe(true);
	});

	it("drops a frame for a port closed here, which crossed its end", () => {
		const { link, ports, faults } = linked([1, 2]);
		ports.get(1)?.port.close();
		link.received(
			encodeLinkFrame({ kind: "message", port: 1, message: "late" }),
		);
		expect(ports.get(1)?.posted).toEqual([]);
		expect(faults).toEqual([]);
	});

	it("closes every port when stdout is over", () => {
		const { link, ports, stdin, faults } = linked([1, 2]);
		link.finished();
		expect(ports.get(1)?.closed()).toBe(true);
		expect(ports.get(2)?.closed()).toBe(true);
		expect(stdin.ended()).toBe(true);
		expect(faults).toEqual([]);
	});

	it("is a fault when the program names a port the link does not have", () => {
		const { link, ports, faults } = linked([1]);
		link.received(encodeLinkFrame({ kind: "message", port: 9, message: 1 }));
		expect(faults).toEqual([
			"the program wrote to link port 9, which the link does not have",
		]);
		expect(ports.get(1)?.closed()).toBe(true);
	});

	it("is a fault when the program breaks the framing", () => {
		const { link, faults } = linked([1]);
		link.received(new TextEncoder().encode("\0\0\0\x02{]"));
		expect(faults).toHaveLength(1);
		expect(faults[0]).toMatch(/^the program broke the link's framing: /u);
	});

	it("says when stdout ended inside a frame, for the stream to weigh", () => {
		const { link, faults, ports } = linked([1]);
		link.received(
			encodeLinkFrame({ kind: "message", port: 1, message: 1 }).subarray(0, 7),
		);
		expect(link.finished()).toBe(
			"the program's stdout ended inside a link frame (7 bytes of it)",
		);
		expect(faults).toEqual([]);
		expect(ports.get(1)?.closed()).toBe(true);
	});

	it("is a fault when a port sends what JSON cannot carry", () => {
		const { ports, faults, stdin } = linked([1]);
		ports.get(1)?.send(undefined);
		expect(faults).toHaveLength(1);
		expect(stdin.frames).toEqual([]);
		expect(stdin.ended()).toBe(true);
	});

	it("ends stdin at once when it has no ports", () => {
		const { stdin } = linked([]);
		expect(stdin.ended()).toBe(true);
	});
});

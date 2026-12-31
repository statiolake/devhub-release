/**
 * The server half of RFC 6455, as much of it as the CDP endpoint uses. Written
 * here rather than taken as a dependency because it is small and the main
 * process is not bundled: a package is a tree the app would carry for a hundred
 * lines.
 *
 * Deliberately not here: extensions (no `permessage-deflate`), binary messages
 * (CDP is text), subprotocols.
 */

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** No message an Agent sends is near this; a screenshot answer goes the other way. */
const MAX_INCOMING = 64 * 1024 * 1024;

export interface WebSocketConnection {
	send(text: string): void;
	close(code?: number, reason?: string): void;
	onMessage(listener: (text: string) => void): void;
	onClose(listener: () => void): void;
	readonly open: boolean;
}

/** The `Sec-WebSocket-Accept` for a key. */
export function acceptKey(key: string): string {
	return createHash("sha1").update(`${key}${GUID}`).digest("base64");
}

/** Unmasked, FIN set. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
	const length = payload.length;
	let header: Buffer;
	if (length < 126) {
		header = Buffer.from([0x80 | opcode, length]);
	} else if (length < 65_536) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | opcode;
		header[1] = 126;
		header.writeUInt16BE(length, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | opcode;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(length), 2);
	}
	return Buffer.concat([header, payload]);
}

interface Frame {
	readonly fin: boolean;
	readonly opcode: number;
	readonly payload: Buffer;
	/** Of the buffer, taken by this frame. */
	readonly size: number;
}

/** What stands at the front of a buffer; `partial`: more is to arrive. */
type FrameRead =
	| { readonly kind: "frame"; readonly frame: Frame }
	| { readonly kind: "partial" }
	| { readonly kind: "too-big" };

export function decodeFrame(buffer: Buffer): FrameRead {
	if (buffer.length < 2) return { kind: "partial" };
	const fin = (buffer[0]! & 0x80) !== 0;
	const opcode = buffer[0]! & 0x0f;
	const masked = (buffer[1]! & 0x80) !== 0;
	let length = buffer[1]! & 0x7f;
	let offset = 2;
	if (length === 126) {
		if (buffer.length < 4) return { kind: "partial" };
		length = buffer.readUInt16BE(2);
		offset = 4;
	} else if (length === 127) {
		if (buffer.length < 10) return { kind: "partial" };
		const big = buffer.readBigUInt64BE(2);
		if (big > BigInt(MAX_INCOMING)) return { kind: "too-big" };
		length = Number(big);
		offset = 10;
	}
	const maskOffset = offset;
	if (masked) offset += 4;
	if (buffer.length < offset + length) return { kind: "partial" };
	const payload = Buffer.from(buffer.subarray(offset, offset + length));
	if (masked) {
		for (let index = 0; index < payload.length; index += 1) {
			payload[index]! ^= buffer[maskOffset + (index % 4)]!;
		}
	}
	return {
		kind: "frame",
		frame: { fin, opcode, payload, size: offset + length },
	};
}

/**
 * Answer an upgrade the caller has decided to accept. Undefined: it was no
 * WebSocket's, and is answered 400.
 */
export function acceptWebSocket(
	request: IncomingMessage,
	socket: Duplex,
	head: Buffer,
): WebSocketConnection | undefined {
	const key = request.headers["sec-websocket-key"];
	if (
		typeof key !== "string" ||
		request.headers["upgrade"]?.toLowerCase() !== "websocket"
	) {
		socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
		return undefined;
	}
	socket.write(
		[
			"HTTP/1.1 101 Switching Protocols",
			"Upgrade: websocket",
			"Connection: Upgrade",
			`Sec-WebSocket-Accept: ${acceptKey(key)}`,
			"",
			"",
		].join("\r\n"),
	);
	let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
	let fragments: Buffer[] = [];
	/** A message is bounded as a frame is. */
	let held = 0;
	let open = true;
	const messageListeners: Array<(text: string) => void> = [];
	const closeListeners: Array<() => void> = [];
	const closed = (): void => {
		if (!open) return;
		open = false;
		for (const listener of closeListeners) listener();
	};
	const close = (code = 1000, reason = ""): void => {
		if (!open) return;
		const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
		payload.writeUInt16BE(code, 0);
		payload.write(reason, 2);
		socket.write(encodeFrame(0x8, payload));
		socket.end();
		closed();
	};
	const tooBig = (): void => {
		close(1009, "message too big");
	};
	/** Once closed, nothing is read or kept: what comes after is nobody's. */
	const drain = (): void => {
		while (open) {
			const read = decodeFrame(buffer);
			if (read.kind === "partial") return;
			if (read.kind === "too-big") {
				tooBig();
				return;
			}
			const { frame } = read;
			buffer = buffer.subarray(frame.size);
			switch (frame.opcode) {
				case 0x0:
				case 0x1:
					fragments.push(frame.payload);
					held += frame.payload.length;
					if (held > MAX_INCOMING) {
						tooBig();
						return;
					}
					if (frame.fin) {
						const text = Buffer.concat(fragments).toString("utf8");
						fragments = [];
						held = 0;
						for (const listener of messageListeners) listener(text);
					}
					break;
				case 0x2:
					close(1003, "text only");
					return;
				case 0x8:
					close(1000);
					return;
				case 0x9:
					socket.write(encodeFrame(0xa, frame.payload));
					break;
				default:
					break;
			}
		}
	};
	socket.on("data", (chunk: Buffer) => {
		if (!open) return;
		buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
		drain();
	});
	socket.on("close", closed);
	socket.on("error", closed);
	queueMicrotask(drain);
	return {
		send: (text) => {
			if (open) socket.write(encodeFrame(0x1, Buffer.from(text, "utf8")));
		},
		close,
		onMessage: (listener) => {
			messageListeners.push(listener);
		},
		onClose: (listener) => {
			closeListeners.push(listener);
		},
		get open() {
			return open;
		},
	};
}

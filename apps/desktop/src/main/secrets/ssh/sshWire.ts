/** The SSH wire encoding (RFC 4251, section 5). */

function withoutLeadingZeros(bytes: Buffer): Buffer {
	let start = 0;
	while (start < bytes.length && bytes[start] === 0) start += 1;
	return bytes.subarray(start);
}

/** Every read past the message's end throws. */
export class WireReader {
	readonly #bytes: Buffer;
	#at = 0;

	constructor(bytes: Buffer) {
		this.#bytes = bytes;
	}

	get left(): number {
		return this.#bytes.length - this.#at;
	}

	#take(count: number): Buffer {
		if (count < 0 || this.#at + count > this.#bytes.length)
			throw new Error("the message ends before what it says it holds");
		const part = this.#bytes.subarray(this.#at, this.#at + count);
		this.#at += count;
		return part;
	}

	byte(): number {
		return this.#take(1)[0]!;
	}

	boolean(): boolean {
		return this.byte() !== 0;
	}

	uint32(): number {
		return this.#take(4).readUInt32BE(0);
	}

	string(): Buffer {
		return this.#take(this.uint32());
	}

	text(): string {
		return this.string().toString("utf8");
	}

	/** The unsigned big-endian bytes of a non-negative integer. */
	mpint(): Buffer {
		return withoutLeadingZeros(this.string());
	}

	rest(): Buffer {
		return this.#take(this.left);
	}

	/** With no length before them. */
	raw(count: number): Buffer {
		return this.#take(count);
	}
}

export class WireWriter {
	readonly #parts: Buffer[] = [];

	byte(value: number): this {
		this.#parts.push(Buffer.from([value & 0xff]));
		return this;
	}

	boolean(value: boolean): this {
		return this.byte(value ? 1 : 0);
	}

	uint32(value: number): this {
		const part = Buffer.alloc(4);
		part.writeUInt32BE(value >>> 0, 0);
		this.#parts.push(part);
		return this;
	}

	string(value: Buffer | string): this {
		const bytes =
			typeof value === "string" ? Buffer.from(value, "utf8") : value;
		this.uint32(bytes.length);
		this.#parts.push(bytes);
		return this;
	}

	/** `value`: unsigned big-endian. */
	mpint(value: Buffer): this {
		const trimmed = withoutLeadingZeros(value);
		return this.string(
			trimmed.length > 0 && (trimmed[0]! & 0x80) !== 0
				? Buffer.concat([Buffer.from([0]), trimmed])
				: trimmed,
		);
	}

	raw(bytes: Buffer): this {
		this.#parts.push(bytes);
		return this;
	}

	bytes(): Buffer {
		return Buffer.concat(this.#parts);
	}
}

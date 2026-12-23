/**
 * The fields of one message of app-server's, read by the type each has to have.
 */

import { type SessionId, isSessionId } from "../../../../model/ids.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import { ProtocolMismatch } from "../protocolAdapter.js";
import type { RequestId as RpcId } from "./protocol/RequestId.js";

/**
 * Where a reader reports what it read past: the path, and what it expected
 * there and got instead.
 */
export type Drift = (path: string, detail: string) => void;

/** Reads fields of one message, failing with that message's path and the CLI's version. */
export class Reader {
	constructor(
		/** The CLI's version, once the handshake has said it. */
		readonly version: string | undefined,
		/** Told of each value a newer Codex may send that a reader read past. */
		private readonly drifted: Drift = () => undefined,
	) {}

	fail(path: string, expected: string): never {
		throw new ProtocolMismatch(path, expected, this.version);
	}

	/** Reports something read past, at `path`. */
	drift(path: string, detail: string): void {
		this.drifted(path, detail);
	}

	/**
	 * One of a set of words a newer Codex may add to (a status, a kind): a word
	 * DevHub does not know, or none, is reported and reads as `fallback`.
	 */
	known<const T extends string, F>(
		o: UnreadFields,
		key: string,
		path: string,
		values: readonly T[],
		fallback: F,
	): T | F {
		const value = o[key];
		if (
			typeof value === "string" &&
			(values as readonly string[]).includes(value)
		) {
			return value as T;
		}
		this.drift(
			`${path}.${key}`,
			`one of ${values.join(" | ")}, got ${typeof value === "string" ? JSON.stringify(value) : describe(value)}`,
		);
		return fallback;
	}

	/**
	 * `read`, or — when what it reads does not have the shape it expects —
	 * that mismatch reported and `fallback` made of it.
	 */
	tolerant<T, F>(
		read: () => T,
		fallback: (mismatch: ProtocolMismatch) => F,
	): T | F {
		try {
			return read();
		} catch (error) {
			if (!(error instanceof ProtocolMismatch)) throw error;
			this.drift(error.path, error.expected);
			return fallback(error);
		}
	}

	private mismatch(path: string, expected: string, value: unknown): never {
		return this.fail(path, `${expected}, got ${describe(value)}`);
	}

	fields(value: unknown, path: string): UnreadFields {
		if (!isJsonObject(value)) {
			return this.mismatch(path, "an object", value);
		}
		return value as UnreadFields;
	}

	sessionId(o: UnreadFields, key: string, path: string): SessionId {
		const id = this.string(o, key, path);
		return isSessionId(id) ? id : this.fail(`${path}.${key}`, "a thread's id");
	}

	string(o: UnreadFields, key: string, path: string): string {
		const value = o[key];
		return typeof value === "string"
			? value
			: this.mismatch(`${path}.${key}`, "a string", value);
	}

	nullableString(o: UnreadFields, key: string, path: string): string | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return typeof value === "string"
			? value
			: this.mismatch(`${path}.${key}`, "a string or null", value);
	}

	number(o: UnreadFields, key: string, path: string): number {
		const value = o[key];
		return typeof value === "number"
			? value
			: this.mismatch(`${path}.${key}`, "a number", value);
	}

	nullableNumber(o: UnreadFields, key: string, path: string): number | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return typeof value === "number"
			? value
			: this.mismatch(`${path}.${key}`, "a number or null", value);
	}

	boolean(o: UnreadFields, key: string, path: string): boolean {
		const value = o[key];
		return typeof value === "boolean"
			? value
			: this.mismatch(`${path}.${key}`, "a boolean", value);
	}

	nullableBoolean(o: UnreadFields, key: string, path: string): boolean | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return typeof value === "boolean"
			? value
			: this.mismatch(`${path}.${key}`, "a boolean or null", value);
	}

	oneOf<const T extends string>(
		o: UnreadFields,
		key: string,
		path: string,
		values: readonly T[],
	): T {
		const value = o[key];
		if (
			typeof value === "string" &&
			(values as readonly string[]).includes(value)
		) {
			return value as T;
		}
		return this.mismatch(
			`${path}.${key}`,
			`one of ${values.join(" | ")}`,
			value,
		);
	}

	array<T>(
		o: UnreadFields,
		key: string,
		path: string,
		each: (value: unknown, path: string) => T,
	): T[] {
		const value = o[key];
		if (!Array.isArray(value)) {
			return this.mismatch(`${path}.${key}`, "an array", value);
		}
		return value.map((item, index) => each(item, `${path}.${key}[${index}]`));
	}

	nullableArray<T>(
		o: UnreadFields,
		key: string,
		path: string,
		each: (value: unknown, path: string) => T,
	): T[] | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return this.array(o, key, path, each);
	}

	readonly stringItem = (value: unknown, path: string): string =>
		typeof value === "string" ? value : this.mismatch(path, "a string", value);

	/** Any JSON: what the adapter keeps only to show. */
	json(o: UnreadFields, key: string): JsonValue {
		const value = o[key];
		return value === undefined ? null : (value as JsonValue);
	}

	rpcId(o: UnreadFields, key: string, path: string): RpcId {
		const value = o[key];
		if (typeof value === "string" || typeof value === "number") return value;
		return this.mismatch(`${path}.${key}`, "a string or number id", value);
	}
}

export type UnreadFields = Readonly<Record<string, unknown>>;

function describe(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "an array";
	return `a ${typeof value}`;
}

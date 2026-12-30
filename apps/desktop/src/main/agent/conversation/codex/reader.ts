import { Place } from "../../../../model/place.js";
import { isOneOf } from "../../../../model/oneOf.js";
import { type SessionId, isSessionId } from "../../../../model/ids.js";
import type { JsonValue } from "../../../../model/jsonValue.js";
import { describe, FieldReader, type UnreadFields } from "../fieldReader.js";
import { ProtocolMismatch } from "../protocolAdapter.js";
import type { RequestId as RpcId } from "./protocol/RequestId.js";

/** `detail`: what was expected at `path`, and what came instead. */
export type Drift = (path: Place, detail: string) => void;

export class Reader extends FieldReader {
	constructor(
		/** The CLI's version, once the handshake has said it. */
		readonly version: string | undefined,
		private readonly drifted: Drift = () => undefined,
	) {
		super();
	}

	fail(path: Place, expected: string): never {
		throw new ProtocolMismatch(path, expected, this.version);
	}

	drift(path: Place, detail: string): void {
		this.drifted(path, detail);
	}

	/**
	 * One of a set of words a newer Codex may add to (a status, a kind): a word
	 * DevHub does not know, or none, is reported and reads as `fallback`.
	 */
	known<const T extends string, F>(
		o: UnreadFields,
		key: string,
		path: Place,
		values: readonly T[],
		fallback: F,
	): T | F {
		const value = o[key];
		if (typeof value === "string" && isOneOf(values, value)) {
			return value as T;
		}
		this.drift(
			path.at(key),
			`one of ${values.join(" | ")}, got ${typeof value === "string" ? JSON.stringify(value) : describe(value)}`,
		);
		return fallback;
	}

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

	sessionId(o: UnreadFields, key: string, path: Place): SessionId {
		const id = this.string(o, key, path);
		return isSessionId(id) ? id : this.fail(path.at(key), "a thread's id");
	}

	/** Any JSON: what the adapter keeps only to show. */
	json(o: UnreadFields, key: string): JsonValue {
		const value = o[key];
		return value === undefined ? null : (value as JsonValue);
	}

	rpcId(o: UnreadFields, key: string, path: Place): RpcId {
		const value = o[key];
		if (typeof value === "string" || typeof value === "number") return value;
		return this.mismatch(path.at(key), "a string or number id", value);
	}
}

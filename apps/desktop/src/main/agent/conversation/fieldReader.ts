/**
 * The fields of an unread JSON value, read by the type each has to have. One
 * that is absent and one that is `null` read the same where either may be; a
 * field of the wrong type fails, saying where and what it got.
 */

import { Place } from "../../../model/place.js";
import { isOneOf } from "../../../model/oneOf.js";
import { isJsonObject } from "../../../model/jsonValue.js";

export abstract class FieldReader {
	/** Fails with the message's own path and the CLI's version. */
	abstract fail(path: Place, expected: string): never;

	protected mismatch(path: Place, expected: string, value: unknown): never {
		return this.fail(path, `${expected}, got ${describe(value)}`);
	}

	fields(value: unknown, path: Place): UnreadFields {
		if (!isJsonObject(value)) {
			return this.mismatch(path, "an object", value);
		}
		return value as UnreadFields;
	}

	string(o: UnreadFields, key: string, path: Place): string {
		const value = o[key];
		return typeof value === "string"
			? value
			: this.mismatch(path.at(key), "a string", value);
	}

	nullableString(o: UnreadFields, key: string, path: Place): string | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return typeof value === "string"
			? value
			: this.mismatch(path.at(key), "a string or null", value);
	}

	number(o: UnreadFields, key: string, path: Place): number {
		const value = o[key];
		return typeof value === "number"
			? value
			: this.mismatch(path.at(key), "a number", value);
	}

	nullableNumber(o: UnreadFields, key: string, path: Place): number | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return typeof value === "number"
			? value
			: this.mismatch(path.at(key), "a number or null", value);
	}

	boolean(o: UnreadFields, key: string, path: Place): boolean {
		const value = o[key];
		return typeof value === "boolean"
			? value
			: this.mismatch(path.at(key), "a boolean", value);
	}

	nullableBoolean(o: UnreadFields, key: string, path: Place): boolean | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return typeof value === "boolean"
			? value
			: this.mismatch(path.at(key), "a boolean or null", value);
	}

	oneOf<const T extends string>(
		o: UnreadFields,
		key: string,
		path: Place,
		values: readonly T[],
	): T {
		const value = o[key];
		if (typeof value === "string" && isOneOf(values, value)) {
			return value as T;
		}
		return this.mismatch(path.at(key), `one of ${values.join(" | ")}`, value);
	}

	array<T>(
		o: UnreadFields,
		key: string,
		path: Place,
		each: (value: unknown, path: Place) => T,
	): T[] {
		const value = o[key];
		if (!Array.isArray(value)) {
			return this.mismatch(path.at(key), "an array", value);
		}
		return value.map((item, index) => each(item, path.at(key).item(index)));
	}

	nullableArray<T>(
		o: UnreadFields,
		key: string,
		path: Place,
		each: (value: unknown, path: Place) => T,
	): T[] | null {
		const value = o[key];
		if (value === undefined || value === null) return null;
		return this.array(o, key, path, each);
	}

	readonly stringItem = (value: unknown, path: Place): string =>
		typeof value === "string" ? value : this.mismatch(path, "a string", value);
}

export type UnreadFields = Readonly<Record<string, unknown>>;

/** What `value` is, as a mismatch says it. */
export function describe(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "an array";
	return `a ${typeof value}`;
}

/**
 * The fields of one JSON object of the CLI's, read by the type each has to have:
 * a field of another shape is a mismatch that says where, and in which version.
 */

import { Place } from "../../../../model/place.js";
import { listIn } from "../../../../model/record.js";
import { momentIn } from "../../../../model/clockTime.js";
import { type SessionId, isSessionId } from "../../../../model/ids.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../../model/jsonValue.js";
import { ProtocolMismatch } from "../protocolAdapter.js";

/** Reads fields of one line, failing with that line's path and the CLI's version. */
export class Fields {
	constructor(private readonly version: string | undefined) {}

	fail(path: Place, expected: string): never {
		throw new ProtocolMismatch(path, expected, this.version);
	}

	object(value: JsonValue | undefined, path: Place): JsonObject {
		if (!isJsonObject(value)) {
			return this.fail(path, "an object");
		}
		return value;
	}

	array(value: JsonValue | undefined, path: Place): readonly JsonValue[] {
		if (!Array.isArray(value)) return this.fail(path, "an array");
		return value;
	}

	strings(value: JsonValue | undefined, path: Place): readonly string[] {
		return this.array(value, path).map((each, index) =>
			this.string(each, path.item(index)),
		);
	}

	/** The same, and none for a field that is not there. */
	optionalStrings(
		value: JsonValue | undefined,
		path: Place,
	): readonly string[] {
		return value === undefined ? [] : this.strings(value, path);
	}

	string(value: JsonValue | undefined, path: Place): string {
		if (typeof value !== "string") return this.fail(path, "a string");
		return value;
	}

	/** Each object of an array, read with its own path. */
	objects<Read>(
		value: JsonValue | undefined,
		path: Place,
		read: (each: JsonObject, path: Place) => Read,
	): readonly Read[] {
		return this.array(value, path).map((each, index) => {
			const at = path.item(index);
			return read(this.object(each, at), at);
		});
	}

	/** The same, and none for a field that is not there. */
	optionalObjects<Read>(
		value: JsonValue | undefined,
		path: Place,
		read: (each: JsonObject, path: Place) => Read,
	): readonly Read[] {
		return value === undefined ? [] : this.objects(value, path, read);
	}

	optionalObject(
		value: JsonValue | undefined,
		path: Place,
	): JsonObject | undefined {
		return value === undefined || value === null
			? undefined
			: this.object(value, path);
	}

	sessionId(value: JsonValue | undefined, path: Place): SessionId {
		const id = this.string(value, path);
		return isSessionId(id) ? id : this.fail(path, "a session's id");
	}

	number(value: JsonValue | undefined, path: Place): number {
		if (typeof value !== "number") return this.fail(path, "a number");
		return value;
	}

	boolean(value: JsonValue | undefined, path: Place): boolean {
		if (typeof value !== "boolean") return this.fail(path, "a boolean");
		return value;
	}

	/** An ISO 8601 time, as ms since the epoch. */
	optionalTime(value: JsonValue | undefined, path: Place): number | undefined {
		const text = this.optionalString(value, path);
		if (text === undefined) return undefined;
		return momentIn(text) ?? this.fail(path, "an ISO 8601 time");
	}

	optionalString(
		value: JsonValue | undefined,
		path: Place,
	): string | undefined {
		return value === undefined || value === null
			? undefined
			: this.string(value, path);
	}

	optionalNumber(
		value: JsonValue | undefined,
		path: Place,
	): number | undefined {
		return value === undefined || value === null
			? undefined
			: this.number(value, path);
	}

	/** `parent_tool_use_id`: present on every message, null at the top level. */
	parent(line: JsonObject, type: string): string | null {
		const value = line.parent_tool_use_id;
		return value === undefined || value === null
			? null
			: this.string(value, Place.of(`${type}.parent_tool_use_id`));
	}
}

/** What `SoftFields` gives for a string that is not there. */
export const UNREADABLE = "(unreadable)";

/**
 * The same reads of a line that has already failed to read: a field that is
 * not what it should be is given as nothing of its type, so that the rest of
 * the line is still had.
 */
export class SoftFields extends Fields {
	override object(value: JsonValue | undefined): JsonObject {
		return isJsonObject(value) ? value : {};
	}

	override array(value: JsonValue | undefined): readonly JsonValue[] {
		return listIn(value);
	}

	override string(value: JsonValue | undefined): string {
		return typeof value === "string" ? value : UNREADABLE;
	}

	override number(value: JsonValue | undefined): number {
		return typeof value === "number" ? value : 0;
	}

	override boolean(value: JsonValue | undefined): boolean {
		return value === true;
	}

	override optionalString(value: JsonValue | undefined): string | undefined {
		return typeof value === "string" ? value : undefined;
	}

	override optionalNumber(value: JsonValue | undefined): number | undefined {
		return typeof value === "number" ? value : undefined;
	}
}

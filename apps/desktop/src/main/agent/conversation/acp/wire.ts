/**
 * What an ACP agent sends, read by hand: a field at a time, each by the type
 * the protocol gives it.
 */

import { Place } from "../../../../model/place.js";
import { recordsIn, asString } from "../../../../model/record.js";
import { imageOfBytes, type ImageRef } from "../../../../model/conversation.js";
import { programSaid } from "../../../../model/programSaid.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
	finiteNumber,
} from "../../../../model/jsonValue.js";
import { ProtocolMismatch } from "../protocolAdapter.js";

/** What every line to an ACP agent begins with. */
export const RPC = { jsonrpc: "2.0" } as const;

/** `message` as the line DevHub writes. */
export const rpcLine = (message: Readonly<Record<string, unknown>>): string =>
	JSON.stringify({ ...RPC, ...message });

export function field(object: JsonObject, key: string): JsonValue | undefined {
	return Object.hasOwn(object, key) ? object[key] : undefined;
}

/** The objects of a list under `key`, what else is in it left out; of what is no list, none. */
export function objectsField(
	object: JsonObject,
	key: string,
): readonly JsonObject[] {
	return recordsIn(field(object, key)).filter(isJsonObject);
}

export function stringField(
	object: JsonObject,
	key: string,
): string | undefined {
	return asString(field(object, key));
}

export function needText(
	object: JsonObject,
	key: string,
	where: Place,
): string {
	const value = stringField(object, key);
	if (value === undefined)
		throw new ProtocolMismatch(where.at(key), "a string", undefined);
	return value;
}

export function countField(
	object: JsonObject,
	key: string,
): number | undefined {
	return finiteNumber(field(object, key));
}

/** What a JSON-RPC error says. */
export function rpcErrorWords(error: JsonValue): string {
	return programSaid(
		(isJsonObject(error) ? stringField(error, "message") : undefined) ??
			JSON.stringify(error),
	);
}

/** The session what is said with `params` is about; undefined for what names none. */
export function sessionOf(params: JsonValue | undefined): string | undefined {
	return isJsonObject(params) ? stringField(params, "sessionId") : undefined;
}

/** The session a reply to `method` made. */
export const sessionMade = (reply: JsonObject, method: string): string =>
	needText(reply, "sessionId", Place.of(method));

/** Why a prompt ended, by the reply to it. */
export const stopReason = (reply: JsonObject): string | undefined =>
	stringField(reply, "stopReason");

/** A `session/update`: what changed, and which kind of change it is. */
export function sessionUpdate(params: JsonValue | undefined): {
	readonly kind: string;
	readonly update: JsonObject;
} {
	if (!isJsonObject(params))
		throw new ProtocolMismatch(
			Place.of("session/update.params"),
			"an object",
			undefined,
		);
	const update = field(params, "update");
	if (!isJsonObject(update))
		throw new ProtocolMismatch(
			Place.of("session/update.params.update"),
			"an object",
			undefined,
		);
	return {
		kind: needText(update, "sessionUpdate", Place.of("update")),
		update,
	};
}

/** The text of an ACP content block, or nothing for a block that carries none. */
export function contentText(block: JsonValue | undefined): string | undefined {
	if (!isJsonObject(block)) return undefined;
	if (stringField(block, "type") === "text") return stringField(block, "text");
	if (stringField(block, "type") === "resource_link")
		return stringField(block, "uri");
	return undefined;
}

/** The picture of an ACP content block, or nothing for a block that is none. */
export function contentImage(
	block: JsonValue | undefined,
): ImageRef | undefined {
	if (!isJsonObject(block) || stringField(block, "type") !== "image")
		return undefined;
	return imageOfBytes(
		stringField(block, "mimeType") ?? "image/png",
		stringField(block, "data") ?? "",
	);
}

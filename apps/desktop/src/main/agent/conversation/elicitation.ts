/**
 * An MCP elicitation, as both CLIs pass one on: a server asking the person
 * something through the Agent. Each adapter reads its CLI's request into an
 * `Elicitation` and writes an `ElicitationReply` back in its CLI's words;
 * everything between is decided here, once, so a Claude elicitation and a Codex
 * one are the same card answered by the same rule.
 *
 * It is accepted by submitting its form, whatever fields it has: none makes it
 * a plain confirmation, accepted with nothing filled in, and a page to visit is
 * accepted with no content at all. The form's schema is MCP's
 * `requestedSchema`, the same for both CLIs.
 */

import { Place } from "../../../model/place.js";
import { FieldReader, type UnreadFields } from "./fieldReader.js";
import { CANCEL, DENY } from "../../../model/requestChoices.js";
import { type JsonObject } from "../../../model/jsonValue.js";
import type {
	RequestAnswer,
	RequestChoice,
	RequestSubject,
	ElicitationAsked,
} from "../../../model/conversation.js";
import {
	formContent,
	type FormField,
	type FormInput,
	type FormOption,
	TEXT_FORMATS,
} from "../../../model/elicitationForm.js";

/** How long an acceptance may be remembered, as MCP tool approvals name it, in the order it is offered. */
export const REMEMBERS = ["session", "always"] as const;
export type Remember = (typeof REMEMBERS)[number];

export interface Elicitation extends ElicitationAsked {
	/** Only a plain confirmation (a form of no fields) is offered any. */
	readonly remember: readonly Remember[];
}

export function elicited(
	asked: Omit<ElicitationAsked, "fields"> & {
		readonly fields: () => readonly FormField[];
		readonly remember: () => readonly Remember[];
	},
): Elicitation {
	const { server, message, url } = asked;
	const fields = url === undefined ? asked.fields() : [];
	return {
		server,
		message,
		url,
		fields,
		remember: url === undefined && fields.length === 0 ? asked.remember() : [],
	};
}

export interface ElicitationReply {
	readonly action: "accept" | "decline" | "cancel";
	/** What was filled in, for an accepted form; undefined for a page to visit, a decline, a cancel. */
	readonly content: JsonObject | undefined;
	readonly remember: Remember | undefined;
}

const REMEMBER_CHOICES: Readonly<Record<Remember, RequestChoice>> = {
	session: {
		id: "remember:session",
		label: "このセッションで承認",
		tone: "allow",
		takesText: false,
	},
	always: {
		id: "remember:always",
		label: "いつも承認",
		tone: "allow",
		takesText: false,
	},
};

const DECLINE: RequestChoice = { id: "decline", ...DENY };

const CANCELLED: RequestChoice = { id: "cancel", ...CANCEL };

export function elicitationSubject(
	elicitation: Elicitation,
): Extract<RequestSubject, { kind: "elicitation" }> {
	return {
		kind: "elicitation",
		server: elicitation.server,
		message: elicitation.message,
		url: elicitation.url,
		fields: elicitation.fields,
	};
}

/** The answers beside the form's own Accept, which the card puts first. */
export function elicitationChoices(
	elicitation: Elicitation,
): readonly RequestChoice[] {
	return [
		...elicitation.remember.map((remember) => REMEMBER_CHOICES[remember]),
		DECLINE,
		CANCELLED,
	];
}

/**
 * What an answer to the card means. An answer the card could not have given
 * — a choice it did not offer, a form sent unfinished — is the caller's
 * mistake, and throws.
 */
export function elicitationReply(
	elicitation: Elicitation,
	answer: RequestAnswer,
	request: string,
): ElicitationReply {
	if (answer.kind === "answers") {
		const { content, problems } = formContent(
			elicitation.fields,
			answer.values,
		);
		if (Object.keys(problems).length > 0)
			throw new Error(
				`the form of elicitation ${request} was sent unfinished: ${JSON.stringify(problems)}`,
			);
		return {
			action: "accept",
			content: elicitation.url === undefined ? content : undefined,
			remember: undefined,
		};
	}
	if (answer.text !== undefined)
		throw new Error(
			`choice ${answer.choiceId} of elicitation ${request} takes no text`,
		);
	const remember = elicitation.remember.find(
		(each) => REMEMBER_CHOICES[each].id === answer.choiceId,
	);
	if (remember !== undefined) {
		if (elicitation.fields.length > 0 || elicitation.url !== undefined)
			throw new Error(
				`elicitation ${request} offers to remember an acceptance, but is not a plain confirmation`,
			);
		return { action: "accept", content: {}, remember };
	}
	switch (answer.choiceId) {
		case DECLINE.id:
			return { action: "decline", content: undefined, remember: undefined };
		case CANCELLED.id:
			return { action: "cancel", content: undefined, remember: undefined };
		default:
			throw new Error(
				`elicitation ${request} has no choice ${JSON.stringify(answer.choiceId)}`,
			);
	}
}

/**
 * What a mismatch in the schema fails through: the adapter's own reader, which
 * names the CLI's version.
 */
export interface SchemaReader {
	fail(path: Place, expected: string): never;
}

export function formFields(
	reader: SchemaReader,
	value: unknown,
	path: Place,
): FormField[] {
	const r = new Read(reader);
	const schema = r.fields(value, path);
	r.oneOf(schema, "type", path, ["object"]);
	const required = new Set(
		r.nullableArray(schema, "required", path, r.stringItem) ?? [],
	);
	const properties = r.fields(schema.properties, path.at("properties"));
	return Object.entries(properties).map(([key, property]) => {
		const at = path.at("properties").at(key);
		const p = r.fields(property, at);
		return {
			key,
			label: r.nullableString(p, "title", at) ?? key,
			description: r.nullableString(p, "description", at) ?? undefined,
			required: required.has(key),
			input: formInput(r, p, at),
		};
	});
}

function formInput(r: Read, p: UnreadFields, at: Place): FormInput {
	const type = r.oneOf(p, "type", at, [
		"string",
		"number",
		"integer",
		"boolean",
		"array",
	]);
	switch (type) {
		case "string": {
			const byDefault = r.nullableString(p, "default", at) ?? undefined;
			const chosen = byDefault === undefined ? [] : [byDefault];
			if (p.oneOf !== undefined)
				return choice(
					false,
					constOptions(r, p, "oneOf", at),
					chosen,
					undefined,
					undefined,
				);
			if (p.enum !== undefined) {
				const names = r.nullableArray(p, "enumNames", at, r.stringItem);
				const options = r
					.array(p, "enum", at, r.stringItem)
					.map((value, index) => ({ value, label: names?.[index] ?? value }));
				return choice(false, options, chosen, undefined, undefined);
			}
			return {
				kind: "text",
				format:
					p.format === undefined || p.format === null
						? undefined
						: r.oneOf(p, "format", at, TEXT_FORMATS),
				minLength: r.nullableNumber(p, "minLength", at) ?? undefined,
				maxLength: r.nullableNumber(p, "maxLength", at) ?? undefined,
				default: byDefault,
			};
		}
		case "number":
		case "integer":
			return {
				kind: "number",
				integer: type === "integer",
				minimum: r.nullableNumber(p, "minimum", at) ?? undefined,
				maximum: r.nullableNumber(p, "maximum", at) ?? undefined,
				default: r.nullableNumber(p, "default", at) ?? undefined,
			};
		case "boolean":
			return {
				kind: "boolean",
				default: r.nullableBoolean(p, "default", at) ?? undefined,
			};
		case "array": {
			const items = r.fields(p.items, at.at("items"));
			const options =
				items.anyOf !== undefined
					? constOptions(r, items, "anyOf", at.at("items"))
					: r
							.array(items, "enum", at.at("items"), r.stringItem)
							.map((value) => ({ value, label: value }));
			return choice(
				true,
				options,
				r.nullableArray(p, "default", at, r.stringItem) ?? [],
				r.nullableNumber(p, "minItems", at) ?? undefined,
				r.nullableNumber(p, "maxItems", at) ?? undefined,
			);
		}
	}
}

function choice(
	multiple: boolean,
	options: readonly FormOption[],
	chosen: readonly string[],
	minItems: number | undefined,
	maxItems: number | undefined,
): FormInput {
	return {
		kind: "choice",
		multiple,
		options,
		minItems,
		maxItems,
		default: chosen,
	};
}

function constOptions(
	r: Read,
	o: UnreadFields,
	key: string,
	path: Place,
): FormOption[] {
	return r.array(o, key, path, (option, at) => {
		const c = r.fields(option, at);
		return {
			value: r.stringItem(c.const, at.at("const")),
			label: r.stringItem(c.title, at.at("title")),
		};
	});
}

class Read extends FieldReader {
	constructor(private readonly reader: SchemaReader) {
		super();
	}

	fail(path: Place, expected: string): never {
		return this.reader.fail(path, expected);
	}
}

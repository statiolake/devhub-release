/**
 * mason-registry's `{{…}}` templates
 * (`mason-core/installer/compiler/expr.lua`). mason evaluates Lua; DevHub reads
 * the forms the registry uses (`docs/language-servers.md`, "The recipe") and
 * refuses any other. A value that is absent is `""`, as mason's is.
 */

import { isRecord } from "../../model/record.js";
import { targetHolds, type PlaceTarget } from "./target.js";

export type ExprContext = { readonly [key: string]: unknown };

const QUOTED = /^(["'])(.*)\1$/su;

function literal(text: string): string | undefined {
	const match = QUOTED.exec(text.trim());
	return match === null ? undefined : (match[2] ?? "");
}

function lookup(path: string, context: ExprContext): unknown {
	let value: unknown = context;
	for (const key of path.split(".")) {
		if (value === null || typeof value !== "object") return undefined;
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

const notRead = (expression: string) =>
	new Error(
		`the registry's expression {{${expression}}} is not one DevHub reads`,
	);

function applyFilter(
	filter: string,
	value: string | undefined,
	place: PlaceTarget,
	whole: string,
): string | undefined {
	const call = /^([a-z_]+)\s*(?:\((.*)\)|(.*))$/su.exec(filter.trim());
	const name = call?.[1];
	const argument = (call?.[2] ?? call?.[3] ?? "").trim();
	const refuse = (): never => {
		throw notRead(whole);
	};
	if (name === undefined) return refuse();
	if (value === undefined) return undefined;
	switch (name) {
		case "to_lower":
			return value.toLowerCase();
		case "to_upper":
			return value.toUpperCase();
		case "strip_prefix": {
			const prefix = literal(argument) ?? refuse();
			return value.startsWith(prefix) ? value.slice(prefix.length) : value;
		}
		case "strip_suffix": {
			const suffix = literal(argument) ?? refuse();
			return value.endsWith(suffix)
				? value.slice(0, value.length - suffix.length)
				: value;
		}
		case "take_if":
		case "take_if_not": {
			const platform = /^is_platform\s*\(\s*(["'])([a-z0-9_]+)\1\s*\)$/u.exec(
				argument,
			);
			if (platform === null) return refuse();
			const holds = targetHolds(platform[2] ?? "", place);
			return (name === "take_if") === holds ? value : undefined;
		}
		default:
			return refuse();
	}
}

export function interpolate(
	text: string,
	context: ExprContext,
	place: PlaceTarget,
): string {
	return text.replace(/\{\{([^}]+)\}\}/gu, (_all, inner: string) => {
		const parts = inner
			.split("|")
			.map((part) => part.trim())
			.filter((part) => part !== "");
		const [head = "", ...filters] = parts;
		const start = head.replace(/^\{\s*/u, "");
		let value: string | undefined;
		const quoted = literal(start);
		// `take_if_not(is_platform("win"), ".py")`: the filter called whole.
		const called =
			/^(take_if|take_if_not)\s*\(\s*(is_platform\s*\([^)]*\))\s*,\s*(["'][^"']*["'])\s*\)$/u.exec(
				start,
			);
		if (quoted !== undefined) value = quoted;
		else if (called !== null)
			value = applyFilter(
				`${called[1] ?? ""}(${called[2] ?? ""})`,
				literal(called[3] ?? ""),
				place,
				inner,
			);
		else if (/^[A-Za-z_][\w.]*$/u.test(start)) {
			const found = lookup(start, context);
			value =
				found === undefined || found === null
					? undefined
					: typeof found === "string" || typeof found === "number"
						? String(found)
						: undefined;
		} else {
			throw notRead(inner);
		}
		for (const filter of filters) {
			value = applyFilter(filter, value, place, inner);
		}
		return value ?? "";
	});
}

/** Keys included, as mason's `tbl_interpolate` does. */
export function interpolateAll<T>(
	value: T,
	context: ExprContext,
	place: PlaceTarget,
): T {
	if (typeof value === "string") return interpolate(value, context, place) as T;
	if (Array.isArray(value))
		return value.map((one: unknown) =>
			interpolateAll(one, context, place),
		) as T;
	if (isRecord(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, one]) => [
				interpolate(key, context, place),
				interpolateAll(one, context, place),
			]),
		) as T;
	}
	return value;
}

/**
 * The usage windows of a Claude plan: every one by the key Claude names it by,
 * and the reading of `get_usage` that says how full each is.
 */

import { Place } from "../../../../model/place.js";
import type { JsonObject, JsonValue } from "../../../../model/jsonValue.js";
import { Fields } from "./fields.js";
import {
	FIVE_HOUR_MINUTES,
	usageWindow,
	WEEK_MINUTES,
	type ExtraUsage,
	type PlanLimitWindow,
	type UsageWindow,
	type UsageReading,
	type WordedWindow,
} from "../../../../model/usage.js";

/**
 * Every window Claude names by a key — the stream's `unifiedWindows` and
 * `rateLimitType`, `get_usage`'s `rate_limits` — with its length, as the
 * Agent SDK's types (`SDKRateLimitInfo`, `SDKControlGetUsageResponse`) and
 * the CLI's schema describe it, in the order DevHub shows them: the
 * five-hour session window, the account's week, then the weeks that count
 * one model's or one surface's use. The one table both decoders read.
 *
 * One with no `of` counts every use of the plan, so a full one stops every
 * Agent. A per-model week full stops only that model.
 *
 * `overage` (a `rateLimitType` only, with no length documented) and any key
 * not here are shown under their own key, with no length, after these.
 */
const CLAUDE_WINDOWS: Readonly<Record<string, PlanLimitWindow>> = {
	five_hour: usageWindow(FIVE_HOUR_MINUTES),
	seven_day: usageWindow(WEEK_MINUTES),
	seven_day_opus: usageWindow(WEEK_MINUTES, "Opus"),
	seven_day_sonnet: usageWindow(WEEK_MINUTES, "Sonnet"),
	seven_day_overage_included: usageWindow(
		WEEK_MINUTES,
		"overage-included" satisfies WordedWindow,
	),
	seven_day_oauth_apps: usageWindow(
		WEEK_MINUTES,
		"OAuth apps" satisfies WordedWindow,
	),
};

const CLAUDE_WINDOW_KEYS = Object.keys(CLAUDE_WINDOWS);

/** Keyed windows in the table's order, any key it does not know after them as given. */
export function inWindowOrder<T>(
	entries: readonly (readonly [string, T])[],
): (readonly [string, T])[] {
	const rank = (key: string) => {
		const index = CLAUDE_WINDOW_KEYS.indexOf(key);
		return index === -1 ? CLAUDE_WINDOW_KEYS.length : index;
	};
	return [...entries].sort(([a], [b]) => rank(a) - rank(b));
}

/**
 * Which window Claude's key names (`usageWindow`): one not in the table is
 * known by its key alone, so it is never taken for the account's own.
 */
export function claudeWindow(key: string): PlanLimitWindow {
	return (
		CLAUDE_WINDOWS[key] ?? usageWindow(undefined, key.replaceAll("_", " "))
	);
}

/**
 * The payload of the CLI's success response to `get_usage`
 * (`SDKControlGetUsageResponse`, marked experimental by the SDK).
 *
 * `rate_limits_available: false` is a sign-in with no plan limits — an API
 * key, Bedrock — and says so. Otherwise every window the types name is read
 * — the table's keys, and `model_scoped`'s per-model weeks named by their
 * `display_name` — and none is required: a plan without a five-hour limit
 * (Ultra) answers with the windows it has. A window that is null, or whose
 * `utilization` is null, is one the plan does not have or has not started:
 * not reported, as the CLI's own `/usage` leaves it out. The rest are read
 * strictly, because the request is experimental: a shape other than the one
 * decoded here is a mismatch that says where, never a guess. Other keys of
 * `rate_limits` (the endpoint's body is passed through: `limits`, …) are not
 * read. Unlike the stream's event, utilization is already 0–100 here and the
 * reset an ISO time.
 */
export function decodeUsage(
	payload: JsonObject | undefined,
	version: string | undefined,
): UsageReading | undefined {
	const f = new Fields(version);
	const at = Place.of("control_response(get_usage).response.response");
	const body = f.object(payload, at);
	if (!f.boolean(body.rate_limits_available, at.at("rate_limits_available"))) {
		return { kind: "no_plan_limits" };
	}
	// The plan has limits but the CLI could not fetch them this time (the
	// usage endpoint rate-limited it, or was unreachable): `rate_limits` is
	// null. That is no reading, not a mismatch — the next request may have one.
	if (body.rate_limits === null) return undefined;
	const limits = f.object(body.rate_limits, at.at("rate_limits"));
	const extraUsage = decodeExtraUsage(
		limits.extra_usage,
		at.at("rate_limits").at("extra_usage"),
		f,
	);
	const window = (
		value: JsonValue | undefined,
		path: Place,
		name: ReturnType<typeof claudeWindow>,
	): UsageWindow[] => {
		if (value === undefined || value === null) return [];
		const window = f.object(value, path);
		if (window.utilization === null) return [];
		return [
			{
				...name,
				usedPercent: f.number(window.utilization, path.at("utilization")),
				resetsAt: f.optionalTime(window.resets_at, path.at("resets_at")),
			},
		];
	};
	const keyed = CLAUDE_WINDOW_KEYS.flatMap((key) =>
		window(limits[key], at.at("rate_limits").at(key), claudeWindow(key)),
	);
	const scoped =
		limits.model_scoped === undefined
			? []
			: f
					.array(limits.model_scoped, at.at("rate_limits").at("model_scoped"))
					.flatMap((each, index) => {
						const path = at.at("rate_limits").at("model_scoped").item(index);
						const name = f.string(
							f.object(each, path).display_name,
							path.at("display_name"),
						);
						return window(each, path, usageWindow(WEEK_MINUTES, name));
					})
					// The same model's week under its key too: one window, read once.
					.filter((one) => !keyed.some((known) => known.window === one.window));
	return {
		kind: "windows",
		...(extraUsage === undefined ? {} : { extraUsage }),
		windows: [...keyed, ...scoped],
	};
}

/**
 * `get_usage`'s `rate_limits.extra_usage` (the usage endpoint's
 * `extra_usage`): the plan's extra usage, amounts in minor units of
 * `currency`. Absent or null: the plan has none, or it was not said.
 */
function decodeExtraUsage(
	value: JsonValue | undefined,
	at: Place,
	f: Fields,
): ExtraUsage | undefined {
	if (value === undefined || value === null) return undefined;
	const extra = f.object(value, at);
	const optional = (key: string): number | undefined =>
		f.optionalNumber(extra[key], at.at(key));
	return {
		enabled: f.boolean(extra.is_enabled, at.at("is_enabled")),
		monthlyLimit: optional("monthly_limit"),
		used: optional("used_credits"),
		utilization: optional("utilization"),
		currency: f.optionalString(extra.currency, at.at("currency")),
	};
}

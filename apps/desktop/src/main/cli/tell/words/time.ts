/**
 * Moments in an answer.
 */

import { timeLength } from "../../../../model/amounts.js";
import { dateTime } from "../../../../model/clockTime.js";

export function iso(ms: number | undefined): string | null {
	return ms === undefined ? null : new Date(ms).toISOString();
}

/** `11-20 18:00` (local), and how far from now. */
export function whenWords(at: number, now: number): string {
	const ms = at - now;
	const far = timeLength(Math.abs(ms));
	return `${dateTime(at)} (${ms >= 0 ? `あと ${far}` : `${far}前`})`;
}

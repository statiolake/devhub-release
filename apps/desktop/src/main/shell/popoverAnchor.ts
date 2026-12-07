/**
 * A page's word for where a control is (`PopoverAnchorWire`), as main takes
 * it: a rectangle of finite numbers with a size, or `null` for "there is none
 * now". Anything else is a page that is wrong about what it sends, and is
 * refused as such rather than read as "no anchor".
 */

import type { PopoverAnchorWire } from "../../ipc/contract.js";

export function popoverAnchorOf(value: unknown): PopoverAnchorWire | undefined {
	if (value === null) return undefined;
	const wire = value as Partial<Record<string, unknown>> | undefined;
	const numbers = [wire?.["x"], wire?.["y"], wire?.["width"], wire?.["height"]];
	if (
		typeof value !== "object" ||
		!numbers.every(
			(number) => typeof number === "number" && Number.isFinite(number),
		)
	)
		throw new Error(
			`A control's area is a rectangle or null, not ${JSON.stringify(value)}.`,
		);
	const [x, y, width, height] = numbers as number[];
	if (width! <= 0 || height! <= 0)
		throw new Error(
			`A control's area has a size; ${String(width)}×${String(height)} has none.`,
		);
	return { x: x!, y: y!, width: width!, height: height! };
}

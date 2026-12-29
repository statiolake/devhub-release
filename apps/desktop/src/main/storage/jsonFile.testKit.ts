import type { LeaveOut } from "./jsonFile.js";

/** For a reader every record of a file is to read by. */
export const nothingLeftOut: LeaveOut = (record, why) => {
	throw new Error(`${record} was left out: ${why}`);
};

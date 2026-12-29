/** The marks there are. */

/** Every mark, in the order `:marks` lists them. */
export const MARKS: readonly string[] = [
  "'",
  ..."abcdefghijklmnopqrstuvwxyz",
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  ..."[]^.<>",
];

/** Those only edits and mode changes set; `.` is the change list's newest (`jumps.ts`). */
export const KEPT_MARKS: ReadonlySet<string> = new Set([".", "^"]);

/** The marks a command may set that are no letters, as they are typed. */
export const SETTABLE_SIGNS: readonly string[] = [
  "`",
  ...MARKS.filter((one) => !/[a-z]/iu.test(one) && !KEPT_MARKS.has(one)),
];

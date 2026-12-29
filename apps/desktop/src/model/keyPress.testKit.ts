import { hostPlatform } from "./keyNotation.js";

/** The platform's own chord key, held: what a test presses a command with. */
export const COMMAND_HELD: { metaKey?: true; ctrlKey?: true } =
  hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

/**
 * The pty host's ring of the last keys (`docs/terminal-mode.md`, "When keys
 * stop reaching a terminal").
 */

import { KeyTrace } from "../../model/keyTrace.js";

export const hostKeyTrace = new KeyTrace(300);

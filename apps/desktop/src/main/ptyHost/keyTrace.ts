/**
 * The pty host's ring of the last keys (`model/keyTrace.ts`): what each view
 * did with a key or a wheel its page sent. Asked for by main (`key-trace`).
 */

import { KeyTrace } from "../../model/keyTrace.js";

export const hostKeyTrace = new KeyTrace(300);

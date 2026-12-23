/**
 * Every secret value DevHub's main process has read for use: each is added as
 * it becomes a `SecretValue`, and nowhere else.
 *
 * One set, as the process is one, so that a value is masked on every road out
 * of it, whoever read it (`docs/secrets.md`, "Masking"). Each place something
 * leaves for a reader sends it through `handedOut.masked`: the answer or the
 * failure as a whole, never a field of it by name.
 */

import { Redactions } from "../../model/redactions.js";

export const handedOut = new Redactions();

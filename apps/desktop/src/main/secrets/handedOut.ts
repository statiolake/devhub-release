/**
 * Every secret value DevHub's main process has read for use (`docs/secrets.md`,
 * "Masking"): one set, as the process is one, so that a value is masked on
 * every road out of it, whoever read it.
 */

import { Redactions } from "../../model/redactions.js";

export const handedOut = new Redactions();

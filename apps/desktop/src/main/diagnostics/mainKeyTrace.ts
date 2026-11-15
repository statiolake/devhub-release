/**
 * Main's ring of the last keys (`model/keyTrace.ts`): which way main sent a
 * key typed over a Neovim or a terminal (to the overlay or to tmux), and
 * every change of who has a terminal's keys. Merged with the pages' and the
 * pty host's by `devhub --tell debug keys`.
 */

import { KeyTrace } from "../../model/keyTrace.js";

export const mainKeyTrace = new KeyTrace(200);

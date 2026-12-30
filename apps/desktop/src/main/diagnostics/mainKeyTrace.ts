/**
 * Main's ring of the last keys: which way main sent a key typed over a Neovim
 * or a terminal (to the overlay or to tmux), and every change of who has a
 * terminal's keys.
 */

import { KeyTrace } from "../../model/keyTrace.js";

export const mainKeyTrace = new KeyTrace();

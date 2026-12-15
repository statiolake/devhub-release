/**
 * Vim's own keys for the window and tab actions: the Editor binds none by
 * default (`docs/keybindings.md`, "The prefix"), so a test that types
 * `<C-w>s` or `gt` takes these entries, each the action with Vim's keys
 * (`VimOptions.entries`, `Registry.with`), as a person's binding gives an
 * action a key.
 */

import { definitionSplit } from "../actions/definition";
import { nextTabPage, previousTabPage } from "../actions/tabsBuffers";
import {
  bottomWindow,
  closeThisWindow,
  decreaseHeight,
  decreaseWidth,
  equalWindows,
  exchangeWindows,
  increaseHeight,
  increaseWidth,
  lastAccessedWindow,
  newWindow,
  nextWindow,
  previousWindow,
  quitThisWindow,
  rotateWindowsDown,
  rotateWindowsUp,
  setHeight,
  setWidth,
  splitHorizontally,
  splitVertically,
  topWindow,
  windowDown,
  windowLeft,
  windowRight,
  windowToBottom,
  windowToLeft,
  windowToNewTab,
  windowToRight,
  windowToTop,
  windowUp,
} from "../actions/windows";
import type { Entry } from "../registry";

export const VIM_WINDOW_ENTRIES: readonly Entry[] = [
  { ...nextWindow, keys: ["<C-w>w", "<C-w><C-w>"] },
  { ...previousWindow, keys: ["<C-w>W"] },
  { ...lastAccessedWindow, keys: ["<C-w>p"] },
  { ...topWindow, keys: ["<C-w>t"] },
  { ...bottomWindow, keys: ["<C-w>b"] },
  { ...windowLeft, keys: ["<C-w>h"] },
  { ...windowDown, keys: ["<C-w>j"] },
  { ...windowUp, keys: ["<C-w>k"] },
  { ...windowRight, keys: ["<C-w>l"] },
  { ...windowToLeft, keys: ["<C-w>H"] },
  { ...windowToBottom, keys: ["<C-w>J"] },
  { ...windowToTop, keys: ["<C-w>K"] },
  { ...windowToRight, keys: ["<C-w>L"] },
  { ...windowToNewTab, keys: ["<C-w>T"] },
  { ...exchangeWindows, keys: ["<C-w>x"] },
  { ...rotateWindowsDown, keys: ["<C-w>r"] },
  { ...rotateWindowsUp, keys: ["<C-w>R"] },
  { ...equalWindows, keys: ["<C-w>="] },
  { ...increaseHeight, keys: ["<C-w>+"] },
  { ...decreaseHeight, keys: ["<C-w>-"] },
  { ...setHeight, keys: ["<C-w>_"] },
  { ...increaseWidth, keys: ["<C-w>>"] },
  { ...decreaseWidth, keys: ["<C-w><lt>"] },
  { ...setWidth, keys: ["<C-w>|"] },
  { ...splitHorizontally, keys: ["<C-w>s"] },
  { ...splitVertically, keys: ["<C-w>v"] },
  { ...newWindow, keys: ["<C-w>n"] },
  { ...closeThisWindow, keys: ["<C-w>c"] },
  { ...quitThisWindow, keys: ["<C-w>q"] },
  { ...definitionSplit, keys: ["<C-w>]"] },
  { ...nextTabPage, keys: ["gt"] },
  { ...previousTabPage, keys: ["gT"] },
];

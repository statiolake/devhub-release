/**
 * What a browser tab's page is given by DevHub's preload
 * (`preload/tabPage.ts`), named once for the preload and for main, which
 * keeps the world it makes from the Agents (`main/browser/worlds.ts`).
 */

/**
 * The isolated world the preload borrows the page's own `prompt` from:
 * one Electron never sets up (neither the main world, 0, nor its own, 999,
 * nor its extensions', from 1 << 20), so Chromium's `prompt` is whole in
 * it.
 */
export const PROMPT_WORLD_ID = 1000;

/** That world's name, as the debugger tells its contexts. */
export const PROMPT_WORLD_NAME = "DevHub Page Prompt";

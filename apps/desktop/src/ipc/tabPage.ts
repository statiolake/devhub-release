/**
 * What a browser tab's page is given by DevHub's preload
 * (`preload/tabPage.ts`), named once for the preload and for main, which
 * keeps the world it makes from the Agents (`main/browser/worlds.ts`).
 */

/**
 * One Electron never sets up (`docs/browser.md`, "A page's `prompt`"): neither
 * the main world, 0, nor its own, 999, nor its extensions', from 1 << 20.
 */
export const PROMPT_WORLD_ID = 1000;

/** That world's name, as the debugger tells its contexts. */
export const PROMPT_WORLD_NAME = "DevHub Page Prompt";

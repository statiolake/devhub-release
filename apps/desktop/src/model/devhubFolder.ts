/**
 * The Workspace's own DevHub folder: its settings file, which is the
 * repository's (its layer in `SETTINGS_LAYERS`), and what DevHub writes there
 * for itself (an Agent's downloads, the files dropped on an Agent's tab), kept
 * out of git by the folder's own `.gitignore` (`main/shell/devhubFolder.ts`).
 */

/** Relative to the Workspace's folder. */
export const DEVHUB_FOLDER = ".devhub";

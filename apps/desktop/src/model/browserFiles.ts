/**
 * Files between an Agent and a page in DevHub's browser (`docs/browser.md`,
 * "Files: downloads and uploads"): where an Agent's downloads are kept.
 * Whether a file it names for a page is sent without the person confirming
 * it is one of its grants (`send_files`, `model/browserAccess.ts`).
 */

import { DEVHUB_FOLDER } from "./devhubFolder.js";

/**
 * Where a download of an Agent's act is saved, relative to its Workspace's
 * folder: beside the Workspace's own DevHub files (`model/devhubFolder.ts`:
 * kept out of git).
 */
export const AGENT_DOWNLOADS = `${DEVHUB_FOLDER}/downloads`;

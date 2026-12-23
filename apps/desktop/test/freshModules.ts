/**
 * The modules a worker's earlier files imported, forgotten before the next.
 *
 * The first setup file of the projects whose files start from modules of
 * their own (`vite.config.ts`: `mocked`, `page`): it runs before each file,
 * before the setup file after it imports anything of the app's. The mocks are
 * vitest's to forget; it does so when each file ends. A library is not one of
 * these modules (Node imports it, not vitest), so it stays, loaded once for
 * every file.
 */

import { vi } from "vitest";

vi.resetModules();

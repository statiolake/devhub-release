import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach } from "vitest";
import { JsonStateStore } from "../main/storage/stateStore.js";
import type { AgentProfile } from "./agentProfile.js";
import { makeTempDir } from "./temp.testKit.js";

/** A place for a `state.json`, another for each test, gone after it. */
export function scratchStateFile() {
  let directory = "";
  beforeEach(() => {
    directory = makeTempDir("state-");
  });
  const file = {
    get directory() {
      return directory;
    },
    get path() {
      return join(directory, "state.json");
    },
    write: (text: string) => writeFile(file.path, text, { mode: 0o600 }),
    store: (profiles: readonly AgentProfile[] = []) =>
      new JsonStateStore(file.path, profiles),
    /** `document` as the file, read. */
    loadedFrom: async (
      document: unknown,
      profiles?: readonly AgentProfile[],
    ) => {
      await file.write(JSON.stringify(document));
      return file.store(profiles).loadState();
    },
  };
  return file;
}

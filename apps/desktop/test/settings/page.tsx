/**
 * The Settings window's page as the baseline test draws it: `SettingsApp` on
 * the settings the unit tests use (`testHarness.ts`), opened on the screen
 * the query names (`?section=Terminal`), with a Trust screen that has one
 * decision of each kind to inspect.
 */

import { createRoot } from "react-dom/client";
import type { TrustGrantWire } from "../../src/ipc/trust";
import { SettingsApp } from "../../src/settings/SettingsApp";
import { testClient, testConfig } from "../../src/settings/testHarness";

const GRANTS: readonly TrustGrantWire[] = [
  {
    kind: "unit",
    id: "repository",
    unit: {
      kind: "repository",
      machine: "local",
      commonDir: "/Users/me/src/app/.git",
      worktree: "/Users/me/src/app",
    },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
];

const { client } = testClient(testConfig());
const trust = {
  list: () => Promise.resolve(GRANTS),
  revoke: () => Promise.resolve(GRANTS),
  onChanged: () => () => undefined,
  machines: () =>
    Promise.resolve([{ id: "local" as const, label: "This Mac" }]),
  browse: () => Promise.resolve({ path: "/", parent: null, folders: [] }),
  trustParent: () => Promise.resolve(GRANTS),
};
createRoot(document.getElementById("root")!).render(
  <SettingsApp client={{ ...client, trust }} />,
);
const wanted = new URLSearchParams(location.search).get("section") ?? "General";
const pick = () => {
  const tab = document.getElementById(`settings-tab-${wanted}`);
  if (tab === null) {
    setTimeout(pick, 20);
    return;
  }
  tab.click();
  document.body.dataset["ready"] = wanted;
};
pick();

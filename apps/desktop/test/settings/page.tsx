/**
 * The Settings window's page as the baseline test draws it: `SettingsApp` on
 * the settings the unit tests use (`settings.testKit.ts`), opened on the screen
 * the query names (`?section=Terminal`), with a Trust screen that has one
 * decision of each kind to inspect. The test tells it more of the settings'
 * state through `window.tellSettings`.
 */

import { createRoot } from "react-dom/client";
import type { SecretsWire } from "../../src/ipc/secrets";
import type { TrustGrantWire } from "../../src/ipc/trust";
import { SettingsApp } from "../../src/settings/SettingsApp";
import { testClient, testConfig } from "../../src/settings/settings.testKit";
import { THIS_MACHINE } from "../../src/model/machineId";

const GRANTS: readonly TrustGrantWire[] = [
  {
    kind: "unit",
    id: "repository",
    unit: {
      kind: "repository",
      machine: THIS_MACHINE,
      commonDir: "/Users/me/src/app/.git",
      worktree: "/Users/me/src/app",
    },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
];

const { client } = testClient(testConfig());
type Told = Parameters<Parameters<typeof client.onSnapshot>[0]>[0];
declare global {
  interface Window {
    /** Main says the settings again, with `more` of their state. */
    tellSettings: (more: object) => void;
  }
}
const onSnapshot: typeof client.onSnapshot = (listener) => {
  let last: Told | undefined;
  window.tellSettings = (more) => {
    if (last === undefined || !("value" in last))
      throw new Error("nothing was told yet");
    listener({ ...last, value: { ...last.value, ...more } });
  };
  return client.onSnapshot((told) => {
    last = told;
    listener(told);
  });
};
/** A state that stays as it is. */
const stands =
  <T,>(value: T) =>
  (listener: (value: T) => void) => {
    queueMicrotask(() => {
      listener(value);
    });
    return () => undefined;
  };
const trust = {
  onGrants: stands(GRANTS),
  revoke: () => Promise.resolve(),
  machines: () => Promise.resolve([{ id: THIS_MACHINE, label: "This Mac" }]),
  browse: () => Promise.resolve({ path: "/", parent: null, folders: [] }),
  trustParent: () => Promise.resolve(),
  onUntrusted: stands([]),
  trustWaiting: () => Promise.resolve(),
  onGitFolders: stands([]),
  askGitFolder: () => Promise.resolve(),
};
const SECRETS: SecretsWire = {
  store: "macOS のキーチェーン",
  rows: [
    {
      ref: "devhub://local/anthropic-api-key",
      kind: "key",
      title: "Claude の API キー",
      uses: ["Claude の API キー"],
      without: ["API キーには切り替わりません"],
      stored: true,
      makeAt: {
        label: "Claude Console で API キーを作る",
        url: "https://example.com/keys",
      },
      removable: true,
    },
  ],
};
const secrets = {
  onSecrets: stands({ value: SECRETS }),
  readAgain: () => Promise.resolve(),
  save: () => Promise.resolve("devhub://local/anthropic-api-key"),
  remove: () => Promise.resolve(),
  register: () => Promise.resolve(),
  dismiss: () => Promise.resolve(),
  readApiKeyAgain: () => Promise.resolve(),
  openMakeAt: () => Promise.resolve(),
};
createRoot(document.getElementById("root")!).render(
  <SettingsApp client={{ ...client, onSnapshot, trust, secrets }} />,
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

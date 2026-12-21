/**
 * A Settings window with a transport that answers, for the tests.
 *
 * The saves are the whole point: what leaves the window is what DevHub is being
 * asked to write, so a keystroke that never becomes a save can never be
 * refused, and a control that saves something the person did not choose is a
 * bug no screenshot would show.
 *
 * The transport keeps the config it was last asked to save, so the window sees
 * what a real one would — a snapshot that reflects the write, with a sequence
 * that moves forward.
 */

import { BUILT_IN_CLI_DEFAULTS } from "../model/cliDefaults";
import type { SettingsConfig, SettingsSnapshot } from "../ipc/settings";
import { SETTINGS_SCHEMA_VERSION } from "../ipc/settings";
import {
  DEFAULT_ACTION_ID,
  DEFAULT_ACTION_NAME,
  DEFAULT_ACTION_TEMPLATE,
} from "../model/agentActions";
import type { SettingsClient } from "./client";
import { DEFAULT_ORCHESTRATOR_EVENTS } from "../model/orchestratorSettings";
import { DEFAULT_ORCHESTRATOR_PERMISSIONS } from "../model/orchestratorPermissions";

export function testConfig(
  patch: Partial<SettingsConfig> = {},
): SettingsConfig {
  return {
    version: 1,
    general: {
      importLoginEnvironment: true,
      notifyOnIdle: true,
      notifySound: true,
      noticeSeconds: 8,
      terminalIdleSeconds: 5,
    },
    scratch: { daily: "~/junk/YYYYMMDD" },
    projects: { directory: undefined },
    orchestrator: {
      root: "~/orchestrator",
      model: undefined,
      effort: undefined,
      env: {},
      secretEnv: {},
      purposes: {},
      usageLimitPercent: 90,
      eventPrompt:
        "このイベントが発生したのでハンドリングしてください。{EVENT}",
      initPrompt: undefined,
      workerGuide: undefined,
      texts: {},
      events: [...DEFAULT_ORCHESTRATOR_EVENTS],
      permissions: [...DEFAULT_ORCHESTRATOR_PERMISSIONS],
      savingThreshold: 80,
      maxRunning: 5,
      autoOff: { enabled: true, from: "20:00", until: "05:00" },
      forkDeliveries: true,
      githubProjects: [],
      githubInterval: "90s",
      timers: [],
    },
    terminal: {
      macOptionIsMeta: false,
      remoteClipboardRead: true,
      agentAccess: "text",
    },
    editor: { settings: {}, languages: {}, languageServers: {} },
    extensions: {},
    voice: { enabled: false, model: "small" },
    browser: { agentAccess: [] },
    web: { enabled: false, host: "127.0.0.1", port: 8787 },
    claude: {
      api_switch: false,
      api_before_extra_usage: true,
      api_switch_weekly_percent: 100,
      api_switch_five_hour: "ask",
      api_monthly_limit_usd: 0,
      accounts: [],
      api_keys: [],
    },
    secrets: { forAgents: [], rememberUntilQuit: [], agentAccess: [] },
    credentials: { sources: ["devhub://web"] },
    ssh: { keys: [], agent: undefined },
    agents: {
      resumeAfterLimit: true,
      resumeAfterLimitMessage: "続けて",
      autoCompactBeforeCacheExpiry: true,
      autoCompactLeadSeconds: 60,
      autoCompactMinTokens: 100_000,
      sleepIdleAfterSeconds: 3600,
      groupBudget: 2,
      claude: BUILT_IN_CLI_DEFAULTS.claude,
      codex: BUILT_IN_CLI_DEFAULTS.codex,
    },
    runtimes: {
      shell: "/bin/zsh",
      git: "git",
      op: "op",
      tmuxSocketName: "devhub",
      tmuxArgs: [],
    },
    appearance: {
      mode: "auto",
      theme: "light:DevHub Light,dark:DevHub Dark",
      titleBar: "shown",
      sidebarDensity: "compact",
      terminalFontFamily: "SF Mono",
      terminalFontSize: 13,
      terminalLineHeight: 1.2,
      terminalFontThicken: false,
      terminalScrollSensitivity: 3,
      terminalMargin: 4,
    },
    themes: [],
    keybindings: [],
    workspaceSources: [],
    agentProfiles: [],
    // The one action DevHub ships, as a fresh config carries it.
    agentActions: [
      {
        id: DEFAULT_ACTION_ID,
        displayName: DEFAULT_ACTION_NAME,
        template: DEFAULT_ACTION_TEMPLATE,
        confirmBeforeSend: true,
        trigger: "issue",
        button: false,
        enabled: true,
      },
    ],
    ...patch,
  };
}

const RESOLVED = { kind: "command_name" as const, value: "x" };

export function testSnapshot(
  config: SettingsConfig,
  sequence: number,
): SettingsSnapshot {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    sequence,
    revision: "rev-1",
    config,
    runtime: {
      configured: config.runtimes,
      resolved: {
        shell: RESOLVED,
        git: RESOLVED,
        op: RESOLVED,
        tmux: RESOLVED,
      },
      effective: config.runtimes,
      health: {
        shell: "healthy",
        git: "healthy",
        tmux: "healthy",
        inspectionAvailable: true,
      },
      restartRequired: false,
      loginEnvironment: "Imported from /bin/zsh.",
    },
    diagnostics: {
      sessionId: "session",
      logDirectory: "logs",
      logLevel: "info",
      previousExit: "clean",
      health: "healthy",
      recentCodes: [],
    },
    leftOut: [],
  };
}

export function testClient(initial: SettingsConfig): {
  readonly saves: SettingsConfig[];
  /** Which keys each "reset this screen" asked main to drop. */
  readonly resets: (readonly string[])[];
  readonly client: SettingsClient;
} {
  const saves: SettingsConfig[] = [];
  const resets: (readonly string[])[] = [];
  let current = initial;
  const snapshot = () => testSnapshot(current, saves.length + 1);
  const client: SettingsClient = {
    getSnapshot: () => Promise.resolve(snapshot()),
    save: (request) => {
      saves.push(request.config);
      current = request.config;
      return Promise.resolve(snapshot());
    },
    // The page hands over names, not values: the defaults live in the model,
    // which only main has.
    resetScope: (request) => {
      resets.push(request.keys);
      return Promise.resolve(snapshot());
    },
    reload: () => Promise.resolve(snapshot()),
    recheck: () => Promise.resolve(snapshot()),
    openLogFolder: () => Promise.resolve(),
    copyDiagnostics: () => Promise.resolve(),
    socketPreflight: () =>
      Promise.resolve({
        requestedSocketName: "devhub-other",
        state: "target_absent" as const,
        ownedSessionCount: 0,
        unknownSessionCount: 0,
      }),
    socketApply: () => Promise.resolve(snapshot()),
    close: () => Promise.resolve(),
    subscribe: () => () => undefined,
  };
  return { saves, resets, client };
}

/**
 * The debounced save's delay under test, and how long a test waits to see
 * that nothing was saved: the window's own 400 ms, scaled down so a suite is
 * not a series of real debounces.
 */
export const TEST_SAVE_DELAY_MS = 50;
export const TEST_SAVE_QUIET_MS = 150;

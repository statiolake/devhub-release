import { ok } from "../../model/result";
import type { SettingValue } from "../../model/settingLayers";
import type {
  HookContext,
  HookEvent,
  OptionRef,
  StateRef,
  TextLines,
} from "./context";
import { Engine, type EngineOptions } from "./engine";
import type { EngineCore } from "./engineCore";
import { lastSearch, searchHistory } from "./search";
import type { CmdlineEnv } from "./cmdline";
import { OptionStore, type SettingsOwner } from "./optionStore";
import {
  noCompletionMenu,
  noSignaturePopup,
  noInlineSuggestions,
  noLanguageFeatures,
} from "./languageFeatures";
import { valueText, RegisterStore, type ClipboardPort } from "./registers";
import type { Keymap } from "./parser";
import {
  StateStore,
  EditorHub,
  type ExecutorServices,
  type SharedServices,
} from "./services";
import { execute } from "./execute";

function hookContext(
  core: EngineCore,
  services: ExecutorServices,
): HookContext {
  return {
    buffer: core.buffer,
    view: core.view,
    mode: core.mode,
    cursors: core.cursors,
    option: <T extends SettingValue>(ref: OptionRef<T>) =>
      services.options.get(ref.key, core.buffer, services.windowId) as T,
    get: <T>(ref: StateRef<T>) => services.state.get(ref, core.buffer.id),
    set: <T>(ref: StateRef<T>, value: T) =>
      services.state.set(ref, core.buffer.id, value),
    features: services.language?.features ?? noLanguageFeatures,
    menu: services.language?.menu ?? noCompletionMenu,
    signature: services.language?.signature ?? noSignaturePopup,
    inline: services.language?.inline ?? noInlineSuggestions,
  };
}

export interface CreateEngine
  extends Pick<
      EngineOptions,
      "buffer" | "view" | "cursors" | "arriving" | "mode" | "clock" | "wake"
    >,
    Omit<ExecutorServices, keyof SharedServices | "windowId">,
    Partial<Pick<ExecutorServices, "windowId">> {
  /** Default: the registry's. */
  readonly keymap?: Keymap;
  /** Main, whose the settings' global layers are, for a store of this engine's own (`shared` has its own): without it no value is set for the whole run. */
  readonly settings?: SettingsOwner;
  /** The system clipboard (`"+`, `"*`); without one those registers throw. */
  readonly clipboard?: ClipboardPort;
  readonly fileName?: () => string | undefined;
  /**
   * The stores the engines of one editor share. Without them, `clipboard` and
   * `fileName` make this engine's own.
   */
  readonly shared?: SharedServices;
}

export function cmdlineEnv(
  services: Pick<ExecutorServices, "registers" | "state" | "commandHistory">,
  buffer: TextLines,
): CmdlineEnv {
  return {
    history: (kind) =>
      kind === ":"
        ? (services.commandHistory?.() ?? [])
        : services.state.get(searchHistory, buffer.id),
    register: (name) => {
      if (!services.registers.isValid(name)) return undefined;
      const value = services.registers.get(name);
      return value && valueText(value);
    },
  };
}

export interface MadeEngine {
  readonly engine: Engine;
  readonly services: ExecutorServices;
}

export function createEngine(init: CreateEngine): MadeEngine {
  const wired: { core?: EngineCore } = {};
  const services: ExecutorServices = {
    registry: init.registry,
    commands: init.commands,
    ...(init.shared ?? {
      hub: new EditorHub(),
      registers: new RegisterStore(init.clipboard, {
        lastInserted: () => wired.core?.lastInserted,
        fileName: () => init.fileName?.(),
        lastSearch: () =>
          wired.core &&
          services.state.get(lastSearch, wired.core.buffer.id)?.pattern,
      }),
      options: new OptionStore(init.registry, init.settings),
      state: new StateStore(),
    }),
    session: init.session,
    shell: init.shell,
    gitLines: init.gitLines,
    lsp: init.lsp,
    elsewhere: init.elsewhere,
    windowId: init.windowId,
    language: init.language,
    readOnly: init.readOnly,
    devhub: init.devhub,
    commandHistory: init.commandHistory,
  };
  const hear = (event: HookEvent) => {
    const core = wired.core;
    if (!core) return;
    for (const hook of services.registry.hooks(event.type)) {
      hook.run(hookContext(core, services), event as never);
    }
  };
  const engine = new Engine({
    buffer: init.buffer,
    view: init.view,
    keymap: init.keymap ?? init.registry.keymap,
    execute: (command, c) =>
      services.hub.during(c, () => execute(command, c, services)),
    option: (name) =>
      services.options.has(name)
        ? services.options.get(name, init.buffer, services.windowId)
        : undefined,
    menuShown: () => services.language?.menu?.visible() ?? false,
    cursors: init.cursors,
    arriving: init.arriving,
    mode: init.mode,
    listener: hear,
    cmdlineEnv: cmdlineEnv(services, init.buffer),
    shared: services.hub.engines,
    elsewhere: () => {
      const there = init.elsewhere?.();
      return there?.kind === "ok" ? ok(there.value.core) : there;
    },
    clock: init.clock,
    wake: init.wake,
  });
  wired.core = engine;
  services.hub.attach(engine, hear);
  init.buffer.onDidChangeContent((change) => {
    services.hub.changed(engine, change);
  });
  return { engine, services };
}

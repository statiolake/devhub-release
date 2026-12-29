// @vitest-environment jsdom

/**
 * The settings in the composer's toolbar before and after the session names
 * them: a value the Agent has not named yet is said in words, never blank.
 * A picker is DevHub's own list, not a `<select>` whose menu macOS draws: the
 * closed picker is a line of the composer's words centred in its box, and the
 * open one is DevHub's list rows with a check the size of their words.
 */

import { anAgentProfileId } from "../../model/ids.testKit";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CliDefaults } from "../../model/cliDefaults";
import type { AgentProfileChoice } from "../../model/profileChoices";
import { EMPTY_SESSION, type SessionFacts } from "../../model/conversation";
import {
  draw,
  fakeActions,
  openSetting,
  settingPicker,
  settingValue,
} from "./surface.testKit";
import { foldedTranscript } from "./transcripts.fixture";
import { readSheet } from "../../../test/sheet";

beforeAll(() => {
  // jsdom lays nothing out to scroll.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const MODELS = [
  { id: "large", label: "Large" },
  { id: "small", label: "Small" },
];

function withSession(session: SessionFacts) {
  return foldedTranscript([{ type: "session", session }]);
}

const picked = settingValue;

describe("a session that has not named its settings yet", () => {
  it("names each setting there is something to choose for, and draws no other", () => {
    // Claude before its first turn: the handshake listed the choices, and
    // nothing has named the current ones.
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: undefined, choices: MODELS },
        mode: { current: undefined, choices: [{ id: "ask", label: "Ask" }] },
      }),
    );
    expect(picked("モデル")).toBe("モデル");
    expect(picked("権限")).toBe("権限");
    expect(document.querySelector('[data-setting="effort"]')).toBeNull();
  });

  it("names the effort's choices once the model is known", () => {
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "large", choices: MODELS },
        effort: {
          current: undefined,
          choices: [
            { id: "low", label: "low" },
            { id: "high", label: "high" },
          ],
        },
      }),
    );
    expect(picked("モデル")).toBe("Large");
    expect(picked("Effort")).toBe("Effort");
  });

  it("says a change that waits for the turn running, and to what, where it is Busy", () => {
    const session: SessionFacts = {
      ...EMPTY_SESSION,
      model: { current: "large", choices: MODELS },
      effort: {
        current: "low",
        choices: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
      },
    };
    const effort = () =>
      document.querySelector('[data-setting="effort"] button')!;
    const { unmount } = draw({
      ...withSession(session),
      asked: [{ control: "effort", afterTurn: "high" }],
    });
    const words = "今のターンが終わると High に変わる";
    expect(effort()).toHaveAttribute("data-busy");
    expect(effort()).toHaveAttribute("title", `Effort: Low — ${words}`);
    expect(effort()).toHaveAccessibleName(`Effort ${words}`);
    expect(picked(`Effort ${words}`)).toBe("Low");
    unmount();
    // Nothing in its way: Busy, and no more to say.
    draw({ ...withSession(session), asked: [{ control: "effort" }] });
    expect(effort()).toHaveAttribute("data-busy");
    expect(effort()).toHaveAttribute("title", "Effort: Low");
    expect(effort()).toHaveAccessibleName("Effort");
  });

  it("shows no effort for a known model that takes none", () => {
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "small", choices: MODELS },
      }),
    );
    expect(document.querySelector('[data-setting="effort"]')).toBeNull();
  });

  it("draws no effort when the Agent listed nothing for the session's model", () => {
    const why = "the model list does not name old-model";
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: {
          current: "old-model",
          choices: [{ id: "old-model", label: "old-model" }, ...MODELS],
        },
        effort: { current: undefined, choices: [], unchangeable: why },
      }),
    );
    expect(picked("モデル")).toBe("old-model");
    expect(document.querySelector('[data-setting="effort"]')).toBeNull();
  });

  it("calls an effort the Agent has not named yet by its own name, says why, and checks no level", () => {
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "large", choices: MODELS },
        effort: {
          current: undefined,
          choices: [{ id: "high", label: "high" }],
        },
      }),
    );
    expect(picked("Effort")).toBe("Effort");
    expect(settingPicker("Effort").getAttribute("title")).toMatch(
      /まだ応答していない/,
    );
    expect(
      openSetting("Effort").map((row) => row.getAttribute("aria-checked")),
    ).toEqual(["false"]);
  });

  it("reads the current model as its option reads, with the Agent's own words for it beside", () => {
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: {
          current: "opus",
          choices: [
            { id: "opus", label: "full-opus (opus)", detail: "Opus" },
            { id: "sonnet", label: "full-sonnet (sonnet)", detail: "Sonnet" },
          ],
        },
      }),
    );
    expect(picked("モデル")).toBe("full-opus (opus)");
    expect(settingPicker("モデル")).toHaveAttribute(
      "title",
      "モデル: full-opus (opus) — Opus",
    );
    expect(
      openSetting("モデル").map((row) => [row.textContent, row.title]),
    ).toEqual([
      ["full-opus (opus)", "Opus"],
      ["full-sonnet (sonnet)", "Sonnet"],
    ]);
  });

  it("shows the values once the session names them", () => {
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "small", choices: MODELS },
        effort: { current: "high", choices: [{ id: "high", label: "high" }] },
        mode: { current: "ask", choices: [{ id: "ask", label: "Ask" }] },
      }),
    );
    expect(picked("モデル")).toBe("Small");
    expect(picked("Effort")).toBe("high");
    expect(picked("権限")).toBe("Ask");
  });
});

const THREE = {
  ...EMPTY_SESSION,
  model: { current: "large", choices: MODELS },
  effort: {
    current: "medium",
    choices: ["low", "medium", "high"].map((id) => ({ id, label: id })),
  },
};

function key(name: string, keyName: string) {
  fireEvent.keyDown(settingPicker(name), { key: keyName });
}

function highlighted(name: string): string | null {
  const id = settingPicker(name).getAttribute("aria-activedescendant");
  return id === null ? null : document.getElementById(id)!.textContent;
}

describe("an open picker", () => {
  it("opens on the current value, walks with the arrows, and asks for the row Return is pressed on", () => {
    const { actions } = draw(withSession(THREE));
    settingPicker("Effort").focus();
    key("Effort", "ArrowDown");
    expect(settingPicker("Effort")).toHaveAttribute("aria-expanded", "true");
    expect(highlighted("Effort")).toBe("medium");
    key("Effort", "ArrowDown");
    expect(highlighted("Effort")).toBe("high");
    key("Effort", "ArrowDown");
    expect(highlighted("Effort")).toBe("low");
    key("Effort", "Enter");
    expect(actions.setSetting).toHaveBeenCalledWith("effort", "low");
    expect(screen.queryByRole("listbox")).toBeNull();
    // The keyboard stays on the picker, as it did on the platform's.
    expect(settingPicker("Effort")).toHaveFocus();
  });

  it("closes on Esc without stopping the running turn", () => {
    const { actions } = draw(
      foldedTranscript([
        { type: "session", session: THREE },
        { type: "state", state: { phase: "ready", turn: "running" } },
      ]),
    );
    openSetting("Effort");
    key("Effort", "Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(actions.interrupt).not.toHaveBeenCalled();
    // Closed, Esc is the pane's again.
    key("Effort", "Escape");
    expect(actions.interrupt).toHaveBeenCalled();
  });

  it("asks for nothing when the current value is chosen again", () => {
    const { actions } = draw(withSession(THREE));
    fireEvent.click(openSetting("Effort")[1]!);
    expect(actions.setSetting).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes when it can no longer take a change, and stays closed when it can again", () => {
    const { redraw } = draw(withSession(THREE));
    openSetting("モデル");
    const at = (turn: "rewinding" | "none") =>
      foldedTranscript([
        { type: "session", session: THREE },
        { type: "state", state: { phase: "ready", turn } },
      ]);
    redraw(at("rewinding"));
    expect(screen.queryByRole("listbox")).toBeNull();
    redraw(at("none"));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes when the keyboard leaves it", () => {
    draw(withSession(THREE));
    openSetting("モデル");
    fireEvent.blur(settingPicker("モデル"));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("marks the current value with a check drawn in the row's glyph column, and the pointer's row as the highlighted one", () => {
    draw(withSession(THREE));
    const rows = openSetting("Effort");
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    for (const row of rows) {
      expect(row).toHaveClass("mac-list-row");
      expect(row.firstElementChild).toHaveClass("mac-list-glyph");
    }
    // The check is the primitive's, drawn for the row that says it is the
    // chosen one.
    for (const row of rows) {
      expect(row.firstElementChild).toHaveClass("mac-menu-check");
    }
    fireEvent.mouseMove(rows[2]!);
    expect(rows[2]).toHaveAttribute("aria-selected", "true");
    // The panel is DevHub's list type (`.mac`), as the `/` list's is.
    expect(rows[0]!.closest(".conversation-setting-menu")).toHaveClass("mac");
  });
});

/** Every innermost rule of a stylesheet, comments dropped. */
function rules(path: string): readonly { selector: string; body: string }[] {
  const css = readSheet(new URL(path, import.meta.url)).replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector, body]) => ({
      selector: selector!.replace(/\s+/g, " ").trim(),
      body: body!,
    }),
  );
}

describe("how a picker is drawn", () => {
  const css = rules("./conversation.css");
  const of = (selector: string) =>
    css.filter((rule) => rule.selector.includes(selector));

  it("is no <select>: the platform's menu can't be set to DevHub's size", () => {
    draw(withSession(THREE));
    expect(document.querySelector(".conversation-settings select")).toBeNull();
    expect(settingPicker("モデル").tagName).toBe("BUTTON");
  });

  it("centres the closed picker's words and arrow on one line, a size under the composer's", () => {
    const face = css.find(
      (rule) => rule.selector === ".conversation-setting-face",
    );
    expect(face?.body).toMatch(/display:\s*inline-flex/);
    expect(face?.body).toMatch(/align-items:\s*center/);
    // A quiet button of the composer's bar: the small size, said once on
    // the face; no rule sizes its label or value.
    expect(face?.body).toMatch(/font-size:\s*var\(--text-small\)/);
    for (const part of [
      ".conversation-setting-label",
      ".conversation-setting-value",
    ]) {
      for (const rule of of(part)) {
        expect(rule.body, rule.selector).not.toMatch(/font-size/);
      }
    }
    // The arrow is drawn, centred by the box, not a text glyph on the baseline.
    draw(withSession(THREE));
    expect(
      settingPicker("モデル").querySelector(
        ".conversation-setting-chevron svg",
      ),
    ).not.toBeNull();
  });

  it("keeps the menu in the composer's bar, in a browser that knows no anchors too", () => {
    const sheet = readFileSync(
      join(__dirname, "settingPicker.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const [everywhere = "", anchored = ""] = sheet.split("@supports");
    // Its place without an anchor: whole, and no wider than the bar.
    const menu = /\.conversation-setting-menu \{([^}]*)\}/u;
    const place = menu.exec(everywhere)?.[1];
    const over = /\[data-over="control"\]\) \{([^}]*)\}/u.exec(
      readSheet("src/shell/styles/overControl.css"),
    )?.[1];
    expect(over).toMatch(/left: 0;/u);
    expect(over).toMatch(/bottom: calc\(100% \+/u);
    expect(place).toMatch(/max-width: min\(24em, 100%\);/u);
    expect(everywhere).not.toMatch(/anchor\(/u);
    // At its button, and in the bar where it would run past the bar's end.
    expect(menu.exec(anchored)?.[1]).toMatch(
      /position-try-fallbacks: --conversation-setting-within;/u,
    );
    expect(
      /@position-try --conversation-setting-within \{([^}]*)\}/u.exec(
        anchored,
      )?.[1],
    ).toMatch(/max-width: min\(24em, 100%\);/u);
    // What the percentages are of.
    expect(readFileSync(join(__dirname, "composer.css"), "utf8")).toMatch(
      /\.conversation-composer-toolbar \{\s*position: relative;/u,
    );
  });

  it("sizes the open list's rows as DevHub's list rows, never on its own", () => {
    for (const part of [
      ".conversation-setting-menu",
      ".conversation-setting-list",
      ".conversation-setting-choice",
    ]) {
      for (const rule of of(part)) {
        expect(rule.body, rule.selector).not.toMatch(/font-size/);
      }
    }
    // The composer's popups are the one float: none states a ground or a
    // shadow of its own.
    for (const part of [
      ".conversation-completions",
      ".conversation-setting-menu",
    ])
      for (const rule of of(part))
        expect(rule.body, rule.selector).not.toMatch(/box-shadow|background/);
    draw(withSession(THREE));
    fireEvent.click(settingPicker("モデル"));
    expect(
      document.querySelector(
        '.conversation-setting-menu.mac-float[data-over="control"]',
      ),
    ).not.toBeNull();
  });
});

describe("the defaults for new sessions", () => {
  const SESSION = {
    ...EMPTY_SESSION,
    model: {
      current: "opus",
      choices: [
        { id: "opus", label: "full-opus (opus)", resolved: "full-opus" },
        { id: "haiku", label: "full-haiku (haiku)", resolved: "full-haiku" },
      ],
    },
    effort: {
      current: "medium",
      choices: ["low", "medium", "max"].map((id) => ({ id, label: id })),
    },
  };

  const SETTINGS: CliDefaults = {
    cli: "claude",
    model: { value: "opus", source: "settings" },
    effort: { value: "medium", source: "settings" },
    mode: { value: "auto", source: "settings" },
  };

  function drawn(defaults: CliDefaults = SETTINGS) {
    const cliDefaults = vi.fn(() => Promise.resolve(defaults));
    const setCliDefault = vi.fn(() => Promise.resolve());
    const { settingsMoved } = draw(
      withSession(SESSION),
      fakeActions({ cliDefaults, setCliDefault }),
    );
    return { cliDefaults, setCliDefault, settingsMoved };
  }

  const marks = (rows: readonly HTMLElement[]) =>
    rows.map(
      (row) =>
        row.querySelector(".conversation-setting-default")?.textContent ?? "",
    );

  it("marks the default row and offers the others, saved in DevHub's settings", async () => {
    const { cliDefaults } = drawn();
    await waitFor(() => expect(cliDefaults).toHaveBeenCalled());
    const rows = openSetting("モデル");
    await waitFor(() => expect(marks(rows)).toEqual(["既定", "既定にする"]));
    expect(
      rows[1]!.querySelector("[data-make-default]")!.getAttribute("title"),
    ).toMatch(/DevHub の settings\.toml の \[agents\.claude\]/);
  });

  it("makes a row the default without changing the session, and reads the defaults again", async () => {
    const { cliDefaults, setCliDefault, settingsMoved } = drawn();
    await waitFor(() => expect(cliDefaults).toHaveBeenCalled());
    await act(async () => {});
    const rows = openSetting("Effort");
    expect(marks(rows)).toEqual(["既定にする", "既定", "既定にする"]);
    // max is a level like any other: DevHub names it on the command line.
    const max = rows[2]!.querySelector("[data-make-default]")!;
    expect(max).not.toHaveAttribute("aria-disabled");
    fireEvent.click(max);
    expect(setCliDefault).toHaveBeenCalledWith("effort", "max");
    settingsMoved("r2");
    await waitFor(() => expect(cliDefaults).toHaveBeenCalledTimes(2));
    expect(picked("Effort")).toBe("medium");
  });

  it("makes the highlighted row the default with Option-Return", async () => {
    const { cliDefaults, setCliDefault } = drawn();
    await waitFor(() => expect(cliDefaults).toHaveBeenCalled());
    await act(async () => {});
    settingPicker("モデル").focus();
    key("モデル", "ArrowDown");
    key("モデル", "ArrowDown");
    expect(highlighted("モデル")).toMatch(/^full-haiku/);
    fireEvent.keyDown(settingPicker("モデル"), { key: "Enter", altKey: true });
    expect(setCliDefault).toHaveBeenCalledWith("model", "haiku");
  });

  it("marks profile effort without offering to change its default", async () => {
    const { setCliDefault } = drawn({
      ...SETTINGS,
      effort: { value: "max", source: "profile" },
    });
    const rows = openSetting("Effort");
    await waitFor(() => expect(marks(rows)).toEqual(["", "", "既定"]));
    key("Effort", "Home");
    fireEvent.keyDown(settingPicker("Effort"), {
      key: "Enter",
      altKey: true,
    });
    expect(setCliDefault).not.toHaveBeenCalled();
  });

  it("makes a permission mode the default, and only marks a profile's own", async () => {
    const MODES = {
      ...SESSION,
      mode: {
        current: "default",
        choices: [
          { id: "default", label: "既定" },
          { id: "auto", label: "自動" },
        ],
      },
    };
    const cliDefaults = vi.fn(() => Promise.resolve(SETTINGS));
    const setCliDefault = vi.fn(() => Promise.resolve());
    draw(withSession(MODES), fakeActions({ cliDefaults, setCliDefault }));
    await waitFor(() => expect(cliDefaults).toHaveBeenCalled());
    await act(async () => {});
    const rows = openSetting("権限");
    expect(marks(rows)).toEqual(["既定にする", "既定"]);
    fireEvent.click(rows[0]!.querySelector("[data-make-default]")!);
    expect(setCliDefault).toHaveBeenCalledWith("mode", "default");
  });

  it("says when the profile's own arguments name the setting", async () => {
    const { cliDefaults } = drawn({
      ...SETTINGS,
      model: { value: "haiku", source: "profile" },
    });
    await waitFor(() => expect(cliDefaults).toHaveBeenCalled());
    await act(async () => {});
    const rows = openSetting("モデル");
    expect(marks(rows)).toEqual(["既定にする", "既定"]);
    expect(
      rows[1]!.querySelector("[data-default]")!.getAttribute("title"),
    ).toMatch(/エージェントプロファイル自身の引数/);
    expect(
      rows[0]!.querySelector("[data-make-default]")!.getAttribute("title"),
    ).toMatch(/引数で独自に指定している/);
  });

  it("reports defaults that cannot be read, and a default that cannot be saved", async () => {
    const reportFailure = vi.fn();
    const setCliDefault = vi.fn(() =>
      Promise.reject(new Error("settings.toml was changed underneath")),
    );
    draw(
      withSession(SESSION),
      fakeActions({
        cliDefaults: vi.fn(() => Promise.resolve(SETTINGS)),
        setCliDefault,
        reportFailure,
      }),
    );
    await act(async () => {});
    fireEvent.click(
      openSetting("モデル")[1]!.querySelector("[data-make-default]")!,
    );
    await waitFor(() =>
      expect(reportFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "settings.toml was changed underneath",
        }),
      ),
    );
    cleanup();
    const unreadable = vi.fn();
    draw(
      withSession(SESSION),
      fakeActions({
        cliDefaults: vi.fn(() =>
          Promise.reject(new Error("no Agent agent-1 is open")),
        ),
        reportFailure: unreadable,
      }),
    );
    await waitFor(() =>
      expect(unreadable).toHaveBeenCalledWith(
        expect.objectContaining({ message: "no Agent agent-1 is open" }),
      ),
    );
  });

  it("marks a Codex default by its value", async () => {
    const codex: SessionFacts = {
      ...EMPTY_SESSION,
      model: {
        current: "gpt-b",
        choices: [
          { id: "gpt-a", label: "gpt-a", builtInDefault: true },
          { id: "gpt-b", label: "gpt-b" },
        ],
      },
    };
    const cliDefaults = vi.fn(() =>
      Promise.resolve<CliDefaults>({
        cli: "codex",
        model: { value: "gpt-b", source: "settings" },
        effort: { value: "medium", source: "settings" },
        mode: { value: "auto", source: "settings" },
      }),
    );
    draw(withSession(codex), fakeActions({ cliDefaults }));
    await waitFor(() => expect(cliDefaults).toHaveBeenCalled());
    await act(async () => {});
    const rows = openSetting("モデル");
    expect(marks(rows)).toEqual(["既定にする", "既定"]);
    expect(
      rows[0]!.querySelector("[data-make-default]")!.getAttribute("title"),
    ).toMatch(/\[agents\.codex\]/);
  });
});

describe("the profile picker", () => {
  const choices = [
    {
      id: anAgentProfileId("claude"),
      label: "Claude",
      current: true,
      description: "ふだんの仕事",
      left: {
        left: {
          kind: "windows" as const,
          windows: [{ window: "5-hour", percent: 40, resetsAt: null }],
        },
      },
    },
    {
      id: anAgentProfileId("claude-work"),
      label: "Claude (仕事)",
      current: false,
      left: {},
    },
  ];

  it("lists the profiles of the Agent's CLI with what each is for and has left, and switches on a choice", async () => {
    const profileChoices = vi.fn(() => Promise.resolve(choices));
    const switchProfile = vi.fn(() => Promise.resolve());
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "large", choices: MODELS },
      }),
      fakeActions({ profileChoices, switchProfile }),
    );
    await waitFor(() => expect(picked("プロファイル")).toBe("Claude"));
    const rows = openSetting("プロファイル");
    expect(rows.map((row) => row.getAttribute("data-lines"))).toEqual([
      "2",
      "2",
    ]);
    expect(rows[0]!.querySelector(".mac-list-subtitle")!.textContent).toBe(
      "ふだんの仕事 — 5 時間枠 残り 40%",
    );
    expect(rows[1]!.querySelector(".mac-list-subtitle")!.textContent).toBe(
      "残りは未取得",
    );
    fireEvent.click(rows[1]!);
    expect(switchProfile).toHaveBeenCalledWith("claude-work");
  });

  it("is Busy from the choice until the profiles are read as they are after the switch", async () => {
    let read: readonly AgentProfileChoice[] = choices;
    let switched: () => void = () => undefined;
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "large", choices: MODELS },
      }),
      fakeActions({
        profileChoices: vi.fn(() => Promise.resolve(read)),
        switchProfile: vi.fn(
          () => new Promise<void>((resolve) => (switched = resolve)),
        ),
      }),
    );
    await waitFor(() => expect(picked("プロファイル")).toBe("Claude"));
    fireEvent.click(openSetting("プロファイル")[1]!);
    expect(settingPicker("プロファイル")).toHaveAttribute("data-busy");
    expect(picked("プロファイル")).toBe("Claude");
    read = choices.map((each) => ({
      ...each,
      current: each.id === "claude-work",
    }));
    await act(async () => switched());
    await waitFor(() =>
      expect(settingPicker("プロファイル")).not.toHaveAttribute("data-busy"),
    );
    expect(picked("プロファイル")).toBe("Claude (仕事)");
  });

  it("is there as soon as a mended settings file has another profile", async () => {
    let read: readonly AgentProfileChoice[] = [];
    const profileChoices = vi.fn(() => Promise.resolve(read));
    const { settingsMoved } = draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "large", choices: MODELS },
      }),
      fakeActions({ profileChoices }),
    );
    await waitFor(() => expect(profileChoices).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[data-setting="profile"]')).toBeNull();
    read = choices;
    settingsMoved("r2");
    await waitFor(() =>
      expect(document.querySelector('[data-setting="profile"]')).not.toBeNull(),
    );
  });

  it("is not shown with no other profile of the CLI to switch to", async () => {
    const profileChoices = vi.fn(() => Promise.resolve([choices[0]!]));
    draw(
      withSession({
        ...EMPTY_SESSION,
        model: { current: "large", choices: MODELS },
      }),
      fakeActions({ profileChoices }),
    );
    await waitFor(() => expect(profileChoices).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("combobox", { name: "プロファイル" })).toBeNull();
  });
});

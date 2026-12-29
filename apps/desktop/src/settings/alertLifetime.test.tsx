// @vitest-environment jsdom

/**
 * The Settings window's two rules about what an arriving snapshot may do.
 *
 * It used to have neither. `adopt` ended with `setDraft(...)` and
 * `setError(undefined)`, so a push caused by something else entirely — another
 * window saving, a file watcher firing — both erased the refusal the person was
 * reading and threw away the half-typed value that caused it. That is the named
 * anti-pattern: an unrelated event retiring an error is an error nobody sees.
 *
 * So there are two rules now, and they are the ones every other DevHub window
 * follows:
 *
 * - A refusal is retired by the person dismissing it, by the person starting
 *   another action, or by a *different* refusal. Never by an arrival.
 * - A snapshot becomes what is shown, unless the person is part-way through an
 *   edit. Edited fields are theirs until the edit is saved or reset.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsRead } from "../ipc/settings";
import type { SettingsApi } from "../ipc/settings";
import { SettingsApp } from "./SettingsApp";
import { reportUnhandled } from "../shell/failure";
import { testClient, testConfig, testSnapshot } from "./settings.testKit";
import { Refusal } from "../model/refusal";
import { ConfigError, type ConfigDiagnostic } from "../model/configError";
import { namedFailure } from "../model/failure";

Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

const REFUSAL: ConfigDiagnostic = {
  code: "invalid_socket_name",
  path: ["runtimes", "tmux_socket_name"],
};

/**
 * Settings with a transport that can be pushed to, and that refuses saves on
 * demand — the two things this file is about.
 */
function harness({ refuse = false }: { refuse?: boolean } = {}) {
  const base = testClient(testConfig());
  let attempts = 0;
  let told = 100;
  const attempted = () => attempts;
  let refusal: ConfigDiagnostic = REFUSAL;
  let push: ((read: SettingsRead) => void) | undefined;
  const client: SettingsApi = {
    ...base.client,
    change: async (change) => {
      attempts += 1;
      const answer = await base.client.change(change);
      return refuse
        ? { ...answer, refused: namedFailure(new ConfigError(refusal)).wire }
        : answer;
    },
    onSnapshot: (listener) => {
      push = listener;
      return base.client.onSnapshot(listener);
    },
  };
  render(<SettingsApp client={client} />);
  return {
    saves: base.saves,
    /** What the next save is refused with. */
    refuseWith: (next: ConfigDiagnostic) => {
      refusal = next;
    },
    /** Change a value and let its save land: the only way this window produces a refusal. */
    refuseASave: async ({
      expectAlert = true,
    }: { expectAlert?: boolean } = {}) => {
      const toggle = await screen.findByRole("switch", {
        name: /ログインシェル/u,
      });
      const before = base.saves.length;
      fireEvent.click(toggle);
      await waitFor(
        () => {
          if (expectAlert)
            expect(screen.getByRole("alert")).toBeInTheDocument();
          else expect(attempted()).toBeGreaterThan(before);
        },
        { timeout: 2_000 },
      );
    },
    /** DevHub says what it has, unasked. */
    push: async (socketName = "devhub-elsewhere") => {
      await act(async () => {
        push?.({
          revision: (told += 1),
          value: testSnapshot(
            testConfig({
              runtimes: {
                ...testConfig().runtimes,
                tmux_socket_name: socketName,
              },
            }),
          ),
        });
      });
    },
  };
}

/** The socket field on the Terminal screen — a plain value, typed in place. */
async function socketField(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("tab", { name: "ターミナル" }));
  return screen.findByRole("textbox", { name: /ソケット/u });
}

describe("what an arriving snapshot may do to the Settings window", () => {
  it("does not erase the refusal the person is reading", async () => {
    const { push, refuseASave } = harness({ refuse: true });
    await refuseASave();
    expect(screen.getByRole("alert")).toHaveTextContent(/ソケット/u);

    // Something else changed the file. The refusal is still the answer to what
    // this person did, and it stays.
    await push();
    expect(screen.getByRole("alert")).toHaveTextContent(/ソケット/u);
  });

  it("does not overwrite a field that is being edited", async () => {
    const { push } = harness();
    const field = await socketField();
    fireEvent.change(field, { target: { value: "devhub-mine" } });

    await push("devhub-elsewhere");

    expect(await socketField()).toHaveValue("devhub-mine");
  });

  it("does replace a field nobody is editing", async () => {
    const { push } = harness();
    await socketField();

    await push("devhub-elsewhere");

    const field = await socketField();
    await waitFor(() => {
      expect(field).toHaveValue("devhub-elsewhere");
    });
  });
});

describe("how long a refusal stays on the Settings window", () => {
  it("goes when the person puts it away", async () => {
    const { refuseASave } = harness({ refuse: true });
    await refuseASave();

    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("is still there after another change refused for the same reason", async () => {
    const { refuseASave } = harness({ refuse: true });
    await refuseASave();

    // The next change's answer retires what is on screen, which is why a
    // refusal never outlives the thing it was about. This one is still true,
    // so it is raised again by its own save.
    await refuseASave();
    expect(screen.getByRole("alert")).toHaveTextContent(/ソケット/u);
  });

  it("is replaced by a different refusal", async () => {
    const { refuseASave, refuseWith } = harness({ refuse: true });
    await refuseASave();
    expect(screen.getByRole("alert")).toHaveTextContent(/ソケット/u);

    refuseWith({ code: "conflict" });
    await refuseASave();
    // The first goes as the second change is answered.
    await waitFor(() => {
      expect(screen.getByRole("alert")).not.toHaveTextContent(/ソケット/u);
    });
  });
});

/**
 * Settings is its own window, and so is what it has to say.
 *
 * A request it made and was refused, that nothing in it answered in place,
 * reaches its root handler, and the window draws it there and then: a report
 * about the thing the person is looking at, drawn on the shell window's
 * notices, is a report nobody reads, and the shell window may not even be on
 * screen. It is not sent to main to be sent back: there is no bridge to main
 * in this test, and the window draws it all the same.
 */
describe("a failure that began in the Settings window", () => {
  it("is drawn in the Settings window, beside the refusals and not in them", async () => {
    const { client } = testClient(testConfig());
    render(<SettingsApp client={client} />);
    await screen.findByRole("tab", { name: "ターミナル" });

    act(() => {
      reportUnhandled(new Refusal("the tmux socket could not be opened"));
    });

    expect(
      screen.getByText("the tmux socket could not be opened"),
    ).toBeInTheDocument();
  });

  it("is the person's to put away, like every other alert DevHub draws", async () => {
    const { client } = testClient(testConfig());
    render(<SettingsApp client={client} />);
    await screen.findByRole("tab", { name: "ターミナル" });

    act(() => {
      reportUnhandled(new Refusal("the tmux socket could not be opened"));
    });
    await act(async () => {
      screen.getByRole("button", { name: "閉じる" }).click();
    });

    expect(
      screen.queryByText("the tmux socket could not be opened"),
    ).toBeNull();
  });
});

describe("the log's folder", () => {
  it("that cannot be opened says so and why, and offers no reading of the settings", async () => {
    const base = testClient(testConfig());
    const why = "/var/log/x を開けませんでした（権限がありません）。";
    render(
      <SettingsApp
        client={{
          ...base.client,
          openLogFolder: () =>
            Promise.reject(namedFailure(new Refusal("no", why))),
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "詳細" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "ログをファイルマネージャーで表示",
      }),
    );
    const said = await screen.findByRole("alert");
    expect(said).toHaveTextContent("ログのフォルダを開けませんでした。");
    expect(said).toHaveTextContent(why);
    expect(screen.queryByRole("button", { name: "再読み込み" })).toBeNull();
  });
});

// @vitest-environment jsdom

/**
 * Settings ▸ シークレット: what is not registered first, then what is, each
 * with what it is for, where it is used and when it last was; a masked field
 * that hands what was typed to main once and is empty after; removal asked
 * with what stops; 1Password's shown and not edited; and the way here from
 * something missing.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SecretRowWire,
  SecretSaveWire,
  SecretsSettingsApi,
  SecretsWire,
} from "../ipc/secrets";
import { DEFAULT_API_KEY, REGISTER_SECRET } from "../model/secretRef";
import { commandById } from "../model/commands";
import { SecretsSection } from "./SecretsSection";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";
import type { Readout } from "../model/appError";
import { errorWire } from "../model/failure";
import { Refusal } from "../model/refusal";

afterEach(cleanup);

/** A test value: no secret. */
const VALUE = "value-for-tests-only";
const KEY = "devhub://work/openai-api-key";

const run = vi.hoisted(() => vi.fn());
vi.mock("../shell/window/runCommandLine", () => ({ runCommandLine: run }));
const IMPORT = commandById("import_from_browser")!.title;

const CLAUDE: SecretRowWire = {
  ref: DEFAULT_API_KEY,
  kind: "key",
  title: "Claude の API キー",
  uses: ["サブスクリプションの枠が尽きたときの Claude"],
  without: ["API キーには切り替わりません"],
  stored: false,
  makeAt: {
    label: "Claude Console を開く",
    url: "https://example.com/keys",
  },
  removable: false,
};
const OPENAI: SecretRowWire = {
  ref: KEY,
  kind: "key",
  title: "OPENAI_API_KEY",
  note: "プロファイル「Codex」",
  uses: ["プロファイル「Codex」の OPENAI_API_KEY"],
  without: ["プロファイル「Codex」のエージェントを始められません"],
  stored: true,
  lastUsed: new Date(2026, 10, 30, 9, 5).getTime(),
  removable: true,
};
const LOGIN: SecretRowWire = {
  ref: "devhub://web/console",
  kind: "login",
  title: "console.example.com",
  note: "alice",
  uses: [],
  without: ["入力を頼めません"],
  stored: true,
  login: {
    origins: ["https://console.example.com"],
    user: "alice",
    hints: ["管理者"],
  },
  removable: true,
};
const PASSPHRASE: SecretRowWire = {
  ref: `devhub://ssh-passphrases/${"0".repeat(64)}`,
  kind: "passphrase",
  title: "~/.ssh/id_ed25519",
  uses: [],
  without: ["DevHub がパスフレーズをまた尋ねます"],
  stored: true,
  keyFiles: [{ file: "~/.ssh/id_ed25519", fingerprint: "SHA256:abc" }],
  removable: true,
};
const VAULT: SecretRowWire = {
  ref: "op://Private",
  kind: "onepassword",
  title: "保管庫 Private",
  note: "ログイン情報を探す場所",
  uses: ["ブラウザと SSH のログイン"],
  without: [],
  stored: true,
  fixed: "変更も削除も 1Password で行います。",
  removable: false,
};

function fakeSecrets(
  rows: readonly SecretRowWire[] = [VAULT, PASSPHRASE, LOGIN, OPENAI, CLAUDE],
  problem?: string,
) {
  let now: SecretsWire = {
    store: "macOS のキーチェーン",
    rows,
    ...(problem === undefined ? {} : { problem }),
  };
  let listener: ((read: Readout<SecretsWire>) => void) | undefined;
  const becomes = (next: SecretsWire) => {
    now = next;
    listener?.({ value: now });
  };
  const push = (next: Partial<SecretsWire>) => {
    act(() => becomes({ ...now, ...next }));
  };
  const fail = (why: string) => {
    act(() => listener?.({ unread: errorWire(new Refusal(why)) }));
  };
  const api = {
    save: vi.fn((request: SecretSaveWire) => {
      const added = "devhub://web/new";
      becomes({
        store: now.store,
        rows:
          request.kind === "row"
            ? now.rows.map((one) =>
                one.ref === request.ref
                  ? { ...one, stored: true, removable: true }
                  : one,
              )
            : [...now.rows, { ...OPENAI, ref: added, title: "新" }],
      });
      return Promise.resolve(request.kind === "row" ? request.ref : added);
    }),
    remove: vi.fn((ref: string) => {
      becomes({ ...now, rows: now.rows.filter((one) => one.ref !== ref) });
      return Promise.resolve();
    }),
    register: vi.fn(() => Promise.resolve()),
    dismiss: vi.fn(() => {
      becomes({ store: now.store, rows: now.rows });
      return Promise.resolve();
    }),
    readAgain: vi.fn(() => Promise.resolve()),
    readApiKeyAgain: vi.fn(() => Promise.resolve()),
    openMakeAt: vi.fn(() => Promise.resolve()),
    onSecrets: (next: (read: Readout<SecretsWire>) => void) => {
      listener = next;
      queueMicrotask(() => listener?.({ value: now }));
      return () => {
        listener = undefined;
      };
    },
  } satisfies SecretsSettingsApi;
  return { api, push, fail };
}

const options = () => screen.getAllByRole("option");

async function open(secrets = fakeSecrets()) {
  render(<SecretsSection secrets={secrets.api} />);
  await screen.findByRole("listbox");
  return secrets;
}

function choose(title: string) {
  fireEvent.click(
    options().find((one) => one.textContent?.startsWith(title) === true)!,
  );
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

describe("Settings ▸ シークレット", () => {
  it("lists what is missing first, then by what it is, with no value anywhere", async () => {
    await open();
    expect(
      screen.getAllByRole("presentation").map((heading) => heading.textContent),
    ).toEqual([
      "未登録",
      "API キーなど",
      "ログイン",
      "SSH の鍵のパスフレーズ",
      "1Password",
    ]);
    expect(options().map((option) => option.textContent)).toEqual([
      "Claude の API キー",
      "OPENAI_API_KEYプロファイル「Codex」",
      "console.example.comalice",
      "~/.ssh/id_ed25519",
      "保管庫 Privateログイン情報を探す場所",
    ]);
  });

  it("says a record that could not be read where nothing else is listed, never that nothing is registered", async () => {
    const problem = "logins.json を読めませんでした。";
    const secrets = fakeSecrets([], problem);
    render(<SecretsSection secrets={secrets.api} />);
    expect(await screen.findByText(problem)).toBeInTheDocument();
    expect(screen.queryByText("まだ何も登録していません")).toBeNull();
  });

  it("says one over the entry that is shown, too", async () => {
    const problem = "logins.json を読めませんでした。";
    const secrets = fakeSecrets([OPENAI], problem);
    render(<SecretsSection secrets={secrets.api} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(problem);
  });

  it("says a list that could not be read again over the one it has", async () => {
    const { fail } = await open();
    fail("キーチェーンが応答しません。");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "キーチェーンが応答しません。",
    );
    expect(options()).toHaveLength(5);
  });

  it("says where one is used, when it last was, and why its value is not shown", async () => {
    await open();
    choose("OPENAI_API_KEY");
    expect(screen.getByText(/2026.*9:05/u)).toBeInTheDocument();
    expect(screen.getByText(/保存した値は、ここにも表示しない/u)).toBeVisible();
    expect(screen.queryByRole("button", { name: /表示/u })).toBeNull();
    expect(
      screen.getByText("プロファイル「Codex」の OPENAI_API_KEY"),
    ).toBeVisible();
    expect(screen.getByText(KEY)).toBeVisible();
    choose("console");
    expect(screen.getByText("記録がない")).toBeInTheDocument();
    expect(screen.getByText(/あなたが承認したとき/u)).toBeVisible();
    // Not registered, and 1Password's: there is no use of it to look for.
    for (const title of ["Claude", "保管庫"]) {
      choose(title);
      expect(screen.queryByText("記録がない")).toBeNull();
    }
  });

  it("says why nothing uses one", async () => {
    const unused = "設定のどこにも書かれていないので、使われない。";
    await open(fakeSecrets([{ ...OPENAI, uses: [], unused }]));
    expect(screen.getByText(unused)).toBeVisible();
    expect(screen.queryByText("使う場所")).toBeNull();
  });

  it("hands what is typed to main once, masked, and keeps none of it", async () => {
    const { api } = await open();
    choose("OPENAI_API_KEY");
    const input = field("新しい値");
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: VALUE } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(field("新しい値").value).toBe("");
    });
    expect(api.save.mock.calls).toEqual([
      [{ kind: "row", ref: KEY, value: VALUE }],
    ]);
    expect(document.body.innerHTML).not.toContain(VALUE);
  });

  it("leaves what was typed to be corrected when it is refused, with why", async () => {
    const { api } = await open();
    api.save.mockRejectedValueOnce(new Refusal("この鍵を開けませんでした。"));
    choose("~/.ssh");
    fireEvent.change(field("新しいパスフレーズ"), { target: { value: VALUE } });
    field("新しいパスフレーズ").focus();
    fireEvent.keyDown(field("新しいパスフレーズ"), { key: "Enter" });
    expect(screen.getByRole("button", { name: "入れ替え" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "この鍵を開けませんでした。",
    );
    // To be corrected where it was typed: the keyboard never left it.
    expect(field("新しいパスフレーズ")).toHaveFocus();
    expect(field("新しいパスフレーズ").value).toBe(VALUE);
  });

  it("never hands over an empty field, nor a key typed for another entry", async () => {
    const { api } = await open();
    choose("OPENAI_API_KEY");
    fireEvent.click(screen.getByRole("button", { name: "入れ替え" }));
    expect(screen.getByRole("alert")).toHaveTextContent("値を入力");
    fireEvent.change(field("新しい値"), { target: { value: VALUE } });
    choose("console");
    expect(field("新しいパスワード").value).toBe("");
    expect(api.save).not.toHaveBeenCalled();
  });

  it("takes a value of several lines whole when it is pasted", async () => {
    const { api } = await open();
    choose("OPENAI_API_KEY");
    const text = "first line\nsecond line\n";
    fireEvent.paste(field("新しい値"), {
      clipboardData: { getData: () => text },
    });
    expect(field("新しい値").placeholder).toContain("複数行");
    expect(document.body.innerHTML).not.toContain("second line");
    fireEvent.click(screen.getByRole("button", { name: "入れ替え" }));
    await waitFor(() => {
      expect(api.save).toHaveBeenCalledWith({
        kind: "row",
        ref: KEY,
        value: text,
      });
    });
    await waitFor(() => {
      expect(field("新しい値").placeholder).toBe("");
    });
  });

  it("removes one only after saying what stops", async () => {
    const { api } = await open();
    choose("OPENAI_API_KEY");
    fireEvent.click(screen.getByRole("button", { name: "削除…" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("「OPENAI_API_KEY」を削除しますか？");
    expect(dialog).toHaveTextContent(
      "削除すると、プロファイル「Codex」のエージェントを始められません。",
    );
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "削除" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(api.remove.mock.calls).toEqual([[KEY]]);
    expect(options()).toHaveLength(4);
  });

  it("shows 1Password's without a field or a removal", async () => {
    await open();
    choose("保管庫");
    expect(screen.getByText(/1Password で行います/u)).toBeInTheDocument();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "削除…" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "選択したシークレットを削除…" }),
    ).toBeDisabled();
    // Why, by the button that would.
    expect(
      screen.getByRole("button", { name: "選択したシークレットを削除…" }).title,
    ).toMatch(/1Password で行います/u);
  });

  it("goes to what is missing when DevHub sends the person, with the keyboard in its field", async () => {
    const { api, push } = await open();
    choose("console");
    push({ asked: { serial: 1, ref: DEFAULT_API_KEY } });
    const input = field("値");
    expect(input).toHaveFocus();
    fireEvent.click(
      screen.getByRole("button", { name: "Claude Console を開く" }),
    );
    expect(api.openMakeAt).toHaveBeenCalledWith(DEFAULT_API_KEY);
    // Looked away from, it is not pulled back to by the next change.
    choose("console");
    push({});
    expect(field("新しいパスワード")).toBeInTheDocument();
    choose("Claude");
    fireEvent.click(screen.getByRole("button", { name: "今は登録しない" }));
    await waitFor(() => {
      expect(api.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  it("adds a login of an ssh host by its name alone", async () => {
    const { api } = await open();
    fireEvent.click(screen.getByRole("button", { name: REGISTER_SECRET }));
    fireEvent.change(screen.getByRole("combobox", { name: "種類" }), {
      target: { value: "ssh" },
    });
    fireEvent.change(field("ホスト名"), {
      target: { value: "build.example.com" },
    });
    fireEvent.change(field("ユーザー ID"), { target: { value: "alice" } });
    fireEvent.change(field("パスワード"), { target: { value: VALUE } });
    fireEvent.click(screen.getByRole("button", { name: "登録" }));
    await waitFor(() => {
      expect(api.save).toHaveBeenCalledWith({
        kind: "login",
        site: "ssh://build.example.com",
        user: "alice",
        hints: [],
        value: VALUE,
      });
    });
    // The new one is what is shown.
    await waitFor(() => {
      expect(
        options().find((one) => one.getAttribute("aria-selected") === "true"),
      ).toHaveTextContent("新");
    });
  });
});

describe("one being registered, in the window", () => {
  async function registering() {
    const secrets = fakeSecrets();
    const { client } = testClient(testConfig());
    render(<SettingsApp client={{ ...client, secrets: secrets.api }} />);
    fireEvent.click(await screen.findByRole("tab", { name: "シークレット" }));
    await screen.findByRole("listbox");
    fireEvent.click(screen.getByRole("button", { name: REGISTER_SECRET }));
    return secrets;
  }
  const typesValue = () =>
    fireEvent.change(field("値"), { target: { value: VALUE } });
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it("goes for another entry only once the person says so", async () => {
    await registering();
    typesValue();
    choose(LOGIN.title);
    expect(document.body.textContent).not.toContain(VALUE);
    press("移動しない");
    expect(field("値")).toHaveValue(VALUE);
    choose(LOGIN.title);
    press("捨てて移動");
    expect(screen.queryByText("新しいシークレット")).toBeNull();
    expect(screen.getByText("alice", { selector: ".sf-fact" })).toBeVisible();
  });

  it("is asked about by another section, and by the window closing", async () => {
    await registering();
    fireEvent.change(screen.getByRole("combobox", { name: "種類" }), {
      target: { value: "site" },
    });
    fireEvent.change(field("サイト"), { target: { value: "example.com" } });
    fireEvent.click(screen.getByRole("tab", { name: "一般" }));
    press("移動しない");
    expect(field("サイト")).toHaveValue("example.com");
    await act(async () => {
      window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    });
    press("閉じない");
    expect(field("サイト")).toHaveValue("example.com");
  });

  it("goes without a word while nothing is typed", async () => {
    await registering();
    choose(LOGIN.title);
    expect(screen.queryByText("新しいシークレット")).toBeNull();
  });
});

describe("a browser's saved passwords", () => {
  const press = () => {
    run.mockClear();
    // One button, wherever it stands.
    fireEvent.click(screen.getByRole("button", { name: IMPORT }));
    expect(run.mock.calls).toEqual([["import_from_browser"]]);
  };

  it("are brought in from the page, by the command and under its name", async () => {
    await open();
    press();
    // While a new one is typed, too: it may be what the person came for.
    fireEvent.click(screen.getByRole("button", { name: REGISTER_SECRET }));
    press();
  });

  it("are offered where nothing is registered yet", async () => {
    const { api } = fakeSecrets([]);
    render(<SecretsSection secrets={api} />);
    await screen.findByText("まだ何も登録していません");
    press();
  });
});

describe("the Claude API key's row in 一般", () => {
  it("goes to its field on the page, where it is not registered", async () => {
    const { api } = fakeSecrets();
    const { client } = testClient(testConfig());
    render(<SettingsApp client={{ ...client, secrets: api }} />);
    fireEvent.click(
      await screen.findByRole("button", { name: REGISTER_SECRET }),
    );
    expect(api.register).toHaveBeenCalledWith(DEFAULT_API_KEY);
  });
});

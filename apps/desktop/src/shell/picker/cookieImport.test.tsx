// @vitest-environment jsdom

/**
 * The import's sheet: a site's cookies and passwords checked apart,
 * sensitive sites with neither and saying why, the rest with each kind
 * they have, a filter that each column's header acts on, a password that
 * would replace DevHub's on a row of its own, and the answer what is checked.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CookieSiteRow, PasswordsKeptOut } from "../../model/cookieSites";
import { CookieImport } from "./CookieImport";
import { bothRead } from "../../model/refusal";

afterEach(cleanup);

const sites = [
  { site: "github.com", cookies: 12, passwords: 2 },
  { site: "gitlab.com", cookies: 3, passwords: 0 },
  {
    site: "google.com",
    cookies: 40,
    passwords: 1,
    sensitive: "identity" as const,
  },
];

const alice = {
  site: "github.com",
  cookies: 0,
  passwords: 1,
  replaces: {
    ref: "devhub://web/github.com-1",
    host: "github.com",
    user: "alice",
  },
};
const REPLACE_ALICE = "github.com の alice のパスワードを置き換える";

function sheet({
  rows = sites,
  same = 0,
  keptOut,
}: {
  rows?: readonly CookieSiteRow[];
  same?: number;
  keptOut?: PasswordsKeptOut;
} = {}) {
  const onImport = vi.fn();
  const onCancel = vi.fn();
  render(
    <CookieImport
      source="Google Chrome（仕事）"
      sites={rows}
      same={same}
      keptOut={keptOut}
      onImport={onImport}
      onCancel={onCancel}
    />,
  );
  return { onImport, onCancel };
}

describe("the cookie import sheet", () => {
  it("starts with neither kind for the sensitive sites and says why, and what Agents may do", () => {
    sheet();
    expect(
      screen.getByRole("checkbox", { name: "github.com の Cookie" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "github.com のパスワード" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "google.com の Cookie" }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "google.com のパスワード" }),
    ).not.toBeChecked();
    // A kind a site has none of has no box.
    expect(
      screen.queryByRole("checkbox", { name: "gitlab.com のパスワード" }),
    ).toBeNull();
    expect(
      screen.getByText(
        /ログイン・認証のサイトは、どちらも最初は選ばれていません/u,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("ログイン・認証")).toBeInTheDocument();
    const note = screen
      .getByText(/devhub:\/\/web/u)
      .closest(".mac-dialog-note")!;
    expect(note).toHaveTextContent(/Full Session/u);
    expect(note).toHaveTextContent(/devhub:\/\/web/u);
    expect(
      screen.getByRole("button", {
        name: "Cookie 15 件（2 サイト）とパスワード 2 件（1 サイト）を取り込む",
      }),
    ).toBeInTheDocument();
  });

  it("is of cookies alone where no password can be brought in, and says how many, why, and what to do", () => {
    const { onImport } = sheet({
      rows: [{ site: "github.com", cookies: 12, passwords: 0 }],
      keptOut: {
        count: 3,
        reason: bothRead(
          "logins.json を読めませんでした。このファイルを直してください。",
        ),
      },
    });
    expect(
      screen.getByText(
        /保存されたパスワード 3 件は取り込めません。logins\.json を読めませんでした。このファイルを直してください。/u,
      ),
    ).toBeInTheDocument();
    // No column for them: 「なし」 would say the site has none.
    expect(screen.queryByText("パスワード")).toBeNull();
    expect(screen.queryByText("なし")).toBeNull();
    expect(screen.queryByText(/devhub:\/\/web/u)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Cookie 12 件（1 サイト）を取り込む",
      }),
    );
    expect(onImport).toHaveBeenCalledWith({
      cookies: ["github.com"],
      passwords: [],
      replace: [],
    });
  });

  it("answers with the sites checked, each kind apart", () => {
    const { onImport } = sheet();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "google.com のパスワード" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "gitlab.com の Cookie" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "github.com の Cookie" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /を取り込む$/u }));
    expect(onImport).toHaveBeenCalledWith({
      cookies: [],
      passwords: ["github.com", "google.com"],
      replace: [],
    });
  });

  it("checks and clears a kind's column only on what the filter shows", () => {
    const { onImport } = sheet();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "gitlab" },
    });
    expect(
      screen.queryByRole("checkbox", { name: "github.com の Cookie" }),
    ).toBeNull();
    // gitlab.com's cookies were checked: the column's box clears them.
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "表示しているサイトすべての Cookie",
      }),
    );
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    // google.com's passwords were not: the column's box checks every one.
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "表示しているサイトすべてのパスワード",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /を取り込む$/u }));
    expect(onImport).toHaveBeenCalledWith({
      cookies: ["github.com"],
      passwords: ["github.com", "google.com"],
      replace: [],
    });
  });

  it("replaces DevHub's password only by its own box, and says whose it is", () => {
    const { onImport } = sheet({ rows: [...sites, alice] });
    expect(
      screen.getByText("DevHub にある alice のパスワードを置き換えます"),
    ).toBeInTheDocument();
    const box = screen.getByRole("checkbox", { name: REPLACE_ALICE });
    expect(box).not.toBeChecked();
    // Neither the column's box nor the site's own checks it.
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "表示しているサイトすべてのパスワード",
      }),
    );
    expect(
      screen.getByRole("checkbox", { name: "google.com のパスワード" }),
    ).toBeChecked();
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Cookie 15 件（2 サイト）とパスワード 4 件（2 サイト、うち 1 件は置き換え）を取り込む",
      }),
    );
    expect(onImport).toHaveBeenCalledWith({
      cookies: ["github.com", "gitlab.com"],
      passwords: ["github.com", "google.com"],
      replace: ["devhub://web/github.com-1"],
    });
  });

  it("is walked by the arrows to the row that replaces, and back to the column asked for", () => {
    sheet({
      rows: [
        sites[0]!,
        alice,
        { site: "gitlab.com", cookies: 1, passwords: 1 },
      ],
    });
    // An input method's list has the arrows first.
    fireEvent.keyDown(screen.getByRole("searchbox"), {
      key: "ArrowDown",
      isComposing: true,
    });
    expect(screen.getByRole("searchbox")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "ArrowDown" });
    const first = screen.getByRole("checkbox", {
      name: "github.com の Cookie",
    });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    const replace = screen.getByRole("checkbox", { name: REPLACE_ALICE });
    expect(replace).toHaveFocus();
    fireEvent.keyDown(replace, { key: "ArrowDown" });
    expect(
      screen.getByRole("checkbox", { name: "gitlab.com の Cookie" }),
    ).toHaveFocus();
  });

  it("says how many are the same in DevHub, of which it lists none", () => {
    sheet({ same: 3 });
    expect(
      screen.getByText(
        /DevHub にあるものと同じパスワード 3 件は、一覧に出していません/u,
      ),
    ).toBeInTheDocument();
  });

  it("can import nothing until some kind of some site is checked", () => {
    sheet();
    for (const name of [
      "github.com の Cookie",
      "gitlab.com の Cookie",
      "github.com のパスワード",
    ])
      fireEvent.click(screen.getByRole("checkbox", { name }));
    expect(
      screen.getByRole("button", { name: "取り込む" }),
    ).toBeInTheDocument();
  });
});

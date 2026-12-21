// @vitest-environment jsdom

/**
 * The import's sheet: a site's cookies and passwords checked apart,
 * sensitive sites with neither and saying why, the rest with each kind
 * they have, a filter that each column's header acts on, and the answer
 * the sites checked for each kind.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CookieImport } from "./CookieImport";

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

function sheet() {
  const onImport = vi.fn();
  const onCancel = vi.fn();
  render(
    <CookieImport
      source="Google Chrome（仕事）"
      sites={sites}
      keyNote="取り込むとき、macOS がキーチェーンの「Chrome Safe Storage」を使ってよいか尋ねます。"
      onImport={onImport}
      onCancel={onCancel}
    />,
  );
  return { onImport, onCancel };
}

describe("the cookie import sheet", () => {
  it("starts with neither kind for the sensitive sites and says why, what Agents may do, and what macOS asks", () => {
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
    expect(note).toHaveTextContent(/フルセッション/u);
    expect(note).toHaveTextContent(/devhub:\/\/web/u);
    expect(note).toHaveTextContent(/Chrome Safe Storage/u);
    expect(
      screen.getByRole("button", {
        name: "Cookie 15 件（2 サイト）とパスワード 2 件（1 サイト）を取り込む",
      }),
    ).toBeInTheDocument();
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
    });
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

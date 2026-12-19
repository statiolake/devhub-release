// @vitest-environment jsdom

/**
 * A page's notices (`registry.ts`): the page declares its whole set by
 * key, and the document tells it whole through its bridge. The same key
 * updates in place, a key no longer declared is resolved, a press runs the
 * page's latest closure, and a notice with nowhere to be said throws or is
 * reported rather than vanishing.
 */

import { cleanup, render } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PageNoticePressWire,
  PageNoticeSaidWire,
} from "../../ipc/contract";
import { subscribeToUnhandled } from "../failure";
import { StatusPage } from "../statusBar/registry";
import {
  connectPageNotices,
  pageNotices,
  resetPageNotices,
  usePageNotices,
  type PageNotice,
} from "./registry";

afterEach(() => {
  cleanup();
  resetPageNotices();
});

/** A document's bridge: what it was told, and a press from where it was said. */
function outlet() {
  const told: (readonly PageNoticeSaidWire[])[] = [];
  let pressed: ((press: PageNoticePressWire) => void) | undefined;
  connectPageNotices({
    tellPageNotices: (notices) => {
      told.push(notices);
    },
    onPageNoticePress: (listener) => {
      pressed = listener;
      return () => {
        pressed = undefined;
      };
    },
  });
  return {
    told,
    last: () => told.at(-1) ?? [],
    press: (press: PageNoticePressWire) => {
      pressed?.(press);
    },
  };
}

/** The microtask a render's declarations are told after. */
async function settled(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function Declares({
  part = "part",
  notices,
}: {
  readonly part?: string;
  readonly notices: readonly PageNotice[];
}) {
  usePageNotices(part, notices);
  return null;
}

function Page({
  page = "page:w:agent:a",
  children,
}: {
  readonly page?: string;
  readonly children: ReactNode;
}) {
  return <StatusPage.Provider value={page}>{children}</StatusPage.Provider>;
}

const failed = (summary: string): PageNotice => ({
  key: "read",
  level: "error",
  summary,
});

describe("a page's notices", () => {
  it("tells a notice under the same key updated in place, and none once no longer declared", async () => {
    const said = outlet();
    const { rerender } = render(
      <Page>
        <Declares notices={[failed("読み取れませんでした。")]} />
      </Page>,
    );
    await settled();
    expect(said.last()).toEqual([
      {
        page: "page:w:agent:a",
        key: "read",
        level: "error",
        summary: "読み取れませんでした。",
        actions: [],
        closable: false,
      },
    ]);
    rerender(
      <Page>
        <Declares notices={[failed("まだ読み取れません。")]} />
      </Page>,
    );
    await settled();
    expect(said.last().map((one) => one.summary)).toEqual([
      "まだ読み取れません。",
    ]);
    rerender(
      <Page>
        <Declares notices={[]} />
      </Page>,
    );
    await settled();
    expect(said.last()).toEqual([]);
  });

  it("resolves a part's notices when it unmounts, and keeps the other parts'", async () => {
    const said = outlet();
    const { rerender } = render(
      <Page>
        <Declares part="one" notices={[failed("一つ目")]} />
        <Declares
          part="two"
          notices={[{ key: "other", level: "info", summary: "二つ目" }]}
        />
      </Page>,
    );
    await settled();
    expect(said.last()).toHaveLength(2);
    rerender(
      <Page>
        <Declares
          part="two"
          notices={[{ key: "other", level: "info", summary: "二つ目" }]}
        />
      </Page>,
    );
    await settled();
    expect(said.last().map((one) => one.summary)).toEqual(["二つ目"]);
  });

  it("keeps each page's notices under its own key", async () => {
    const said = outlet();
    render(
      <>
        <Page page="page:w:agent:a">
          <Declares notices={[failed("a の不調")]} />
        </Page>
        <Page page="page:w:agent:b">{null}</Page>
      </>,
    );
    await settled();
    expect(said.last().map((one) => one.page)).toEqual(["page:w:agent:a"]);
    expect(pageNotices("page:w:agent:b")).toEqual([]);
  });

  it("runs an action's latest callback, and the close, on a press", async () => {
    const said = outlet();
    const first = vi.fn();
    const latest = vi.fn();
    const close = vi.fn();
    const notice = (run: () => void): PageNotice => ({
      key: "k",
      level: "info",
      summary: "止まっています。",
      actions: [{ label: "続ける", run }],
      close,
    });
    const { rerender } = render(
      <Page>
        <Declares notices={[notice(first)]} />
      </Page>,
    );
    rerender(
      <Page>
        <Declares notices={[notice(latest)]} />
      </Page>,
    );
    await settled();
    expect(said.last()[0]).toMatchObject({
      actions: ["続ける"],
      closable: true,
    });
    said.press({ page: "page:w:agent:a", key: "k", press: 0 });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    said.press({ page: "page:w:agent:a", key: "k", press: "close" });
    expect(close).toHaveBeenCalledTimes(1);
    // A press on a notice resolved since answers nothing.
    said.press({ page: "page:w:agent:a", key: "gone", press: 0 });
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it("throws for a notice declared where there is no page, and for two under one key", () => {
    outlet();
    const thrown: unknown[] = [];
    class Catch extends Component<{ readonly children: ReactNode }> {
      override state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      override componentDidCatch(error: unknown) {
        thrown.push(error);
      }
      override render() {
        return this.state.failed ? null : this.props.children;
      }
    }
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Catch>
        <Declares notices={[failed("どこにも")]} />
      </Catch>,
    );
    render(
      <Catch>
        <Page>
          <Declares notices={[failed("一"), failed("二")]} />
        </Page>
      </Catch>,
    );
    quiet.mockRestore();
    expect(String(thrown[0])).toMatch(/has no page/u);
    expect(String(thrown[1])).toMatch(/share a key/u);
  });

  it("says a notice declared in a document that connected nowhere as the window's failure", async () => {
    const reported: string[] = [];
    const stop = subscribeToUnhandled((error) => {
      reported.push(error.detail ?? error.summary);
    });
    render(
      <Page page="page:w:agent:alone">
        <Declares notices={[failed("誰にも言えない")]} />
      </Page>,
    );
    await settled();
    stop();
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatch(/page:w:agent:alone read have nowhere/u);
  });
});

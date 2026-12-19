/**
 * The Token Manager: who used how many tokens.
 *
 * The window is the toolbar, `TokensView`'s page under it, and the one place a
 * failure is said — a footer the person dismisses. It is the Task Manager's
 * Tokens tab, made a window of its own: the two share nothing at run time, so
 * showing one costs the other nothing, and there is no tab to switch.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { TokenManagerApi } from "../ipc/tokenManager";
import { TokensView } from "./TokensView";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "../taskManager/taskManager.css";
import "./tokenManager.css";
import { failureWords, subscribeToUnhandled } from "../shell/failure";
import { StatusPage } from "../shell/statusBar/registry";
import { usePageNotices } from "../shell/pageNotices/registry";
import { PageNoticesHere } from "../shell/pageNotices/PageNoticesHere";

/**
 * The window: one page, whose notices it says itself, at its top right
 * (`PageNoticesHere`).
 */
export function TokenManagerApp({ client }: { client: TokenManagerApi }) {
  return (
    <StatusPage.Provider value="token-manager">
      <TokenManagerWindow client={client} />
      <PageNoticesHere />
    </StatusPage.Provider>
  );
}

function TokenManagerWindow({ client }: { client: TokenManagerApi }) {
  const [message, setMessage] = useState<string>();
  // Anything this page let go of is said here too, where the person is
  // looking, and not on the shell window's notices.
  useEffect(
    () =>
      subscribeToUnhandled((error) => {
        setMessage(failureWords(error));
      }),
    [],
  );
  const onError = useCallback((error: unknown) => {
    setMessage(
      `トランスクリプトを読み取れませんでした: ${failureWords(error)}`,
    );
  }, []);
  const close = useCallback(() => {
    void client.close();
  }, [client]);
  usePageNotices(
    "token-manager",
    message === undefined
      ? []
      : [
          {
            key: "failed",
            level: "error",
            summary: message,
            close: () => {
              setMessage(undefined);
            },
          },
        ],
  );
  const toolbar = (tools: ReactNode) => (
    <header className="tm-toolbar">
      <h1 className="tm-title">Token Manager</h1>
      <div className="tm-tools">{tools}</div>
    </header>
  );
  return (
    <div className="tm-window">
      <TokensView
        client={client}
        onError={onError}
        onClose={close}
        toolbar={toolbar}
      />
    </div>
  );
}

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
import type { AppError } from "../ipc/appShell";
import { devhub } from "./client";
import { TokensView } from "./TokensView";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "../taskManager/taskManager.css";
import "./tokenManager.css";
import { failureWords } from "../shell/failure";

export function TokenManagerApp({ client }: { client: TokenManagerApi }) {
  const [message, setMessage] = useState<string>();
  const [failure, setFailure] = useState<AppError>();
  useEffect(() => devhub().onNativeError(setFailure), []);
  const onError = useCallback((error: unknown) => {
    setMessage(`Could not read the transcripts: ${failureWords(error)}`);
  }, []);
  const close = useCallback(() => {
    void client.close();
  }, [client]);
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
      {message === undefined && failure === undefined ? null : (
        <footer className="tm-message" role="status">
          <span>{message ?? failure?.summary}</span>
          <button
            type="button"
            className="mac-button plain"
            onClick={() => {
              setMessage(undefined);
              setFailure(undefined);
            }}
          >
            Dismiss
          </button>
        </footer>
      )}
    </div>
  );
}

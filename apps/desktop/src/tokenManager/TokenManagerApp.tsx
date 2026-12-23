/**
 * The Token Manager: who used how many tokens. A window of its own beside the
 * Task Manager's, which shares its table and nothing at run time: showing one
 * costs the other nothing.
 */

import { useCallback } from "react";
import type { TokenManagerApi } from "../ipc/tokenManager";
import { OwnWindow } from "../shell/pageNotices/OwnWindow";
import { TokensView } from "./TokensView";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "../taskManager/taskManager.css";
import "./tokenManager.css";

export function TokenManagerApp({ client }: { client: TokenManagerApi }) {
  const close = useCallback(() => {
    void client.close();
  }, [client]);
  return (
    <OwnWindow page="token-manager">
      {(say) => <TokensView client={client} onError={say} onClose={close} />}
    </OwnWindow>
  );
}

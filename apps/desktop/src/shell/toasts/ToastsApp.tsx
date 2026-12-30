/**
 * The toasts main's notice board holds, and what the person did with them, told
 * back (`docs/window-and-pages.md`).
 */

import { useEffect, useState } from "react";
import type { ToastWire } from "../../ipc/notices";
import { GENERAL } from "../../model/configTables/general";
import { shellBridge } from "../window/bridge";
import { useWindowLayout } from "../window/arrangement";
import { ToastStack } from "./ToastStack";

export function ToastsApp() {
  const [hideAfterSeconds, setHideAfterSeconds] = useState<number>(
    GENERAL.keys.notice_seconds.default,
  );
  useEffect(
    () =>
      shellBridge().notices.onNoticeSettings((settings) => {
        setHideAfterSeconds(settings.hideAfterSeconds);
      }),
    [],
  );

  // After how long they stay up: effects run in order, so it is there first.
  const [toasts, setToasts] = useState<readonly ToastWire[]>([]);
  useEffect(() => shellBridge().notices.onNotices(setToasts), []);

  const held = useWindowLayout((layout) => layout.modals.length > 0);

  const regions = useWindowLayout((layout) => layout.regions);

  return (
    <ToastStack
      toasts={toasts}
      hideAfterSeconds={hideAfterSeconds}
      held={held}
      regions={regions}
      onDismiss={(id) => {
        shellBridge().notices.hide(id, "person");
      }}
      onHide={(id) => {
        shellBridge().notices.hide(id, "timeout");
      }}
      onSeen={(id) => {
        shellBridge().notices.seen(id);
      }}
      onAct={(id, index, typed) => {
        shellBridge().notices.act(id, index, typed);
      }}
      onCopy={(text) => shellBridge().writeClipboard(text)}
    />
  );
}

/**
 * The sheets open on the phone (`phoneModals.ts`), drawn by the window's own
 * components in the window's float layer. There is no keyboard to place and no
 * page of a browser to still, which is what the window's layer does besides
 * (`shell/window/ShellDocument.tsx`).
 */

import { useState } from "react";
import { createPortal } from "react-dom";
import { FloatHost } from "../shell/components/shell/floatHost";
import { PageBoundary } from "../shell/PageBoundary";
import { useModel } from "../shell/model/documentModel";
import { PickerApp } from "../shell/picker/PickerApp";
import { floatLayer } from "../shell/window/floats";

export function PhoneSheets() {
  const modals = useModel(["modals"], (model) => model.modals);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  if (modals.length === 0) return null;
  return createPortal(
    <div ref={setElement} className="modal-layer">
      {element === null ? null : (
        <FloatHost.Provider value={element}>
          <PageBoundary>
            <PickerApp modals={modals} folderChooser={false} />
          </PageBoundary>
        </FloatHost.Provider>
      )}
    </div>,
    floatLayer(document),
  );
}

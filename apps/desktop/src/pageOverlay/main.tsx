/**
 * A browser page's overlay, and its entry point (`main/browser/tabViews.ts`,
 * rule e): DevHub's own page, laid by main over a browser page in boxes,
 * transparent but for what it draws. See `PageOverlayApp`.
 */

import { PageOverlayApp } from "./PageOverlayApp";
import { createPageOverlayClient } from "./client";
import { drawPage } from "../shell/drawPage";

drawPage(<PageOverlayApp client={createPageOverlayClient()} />);

/**
 * The Token Manager window's page, and its entry point.
 *
 * Its own entry, like Settings (`settings/main.tsx`), drawn as every
 * window's page is (`shell/drawPage.tsx`). See `TokenManagerApp` for what it draws.
 */

import { TokenManagerApp } from "./TokenManagerApp";
import { createTokenManagerClient } from "./client";
import { drawWindowPage } from "../shell/drawPage";
import { WINDOW_TITLES } from "../model/windowTitles";

drawWindowPage(
  WINDOW_TITLES.tokenManager,
  <TokenManagerApp client={createTokenManagerClient()} />,
);

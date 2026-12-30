import { TokenManagerApp } from "./TokenManagerApp";
import { createTokenManagerClient } from "./client";
import { drawWindowPage } from "../shell/drawPage";
import { WINDOW_TITLES } from "../model/windowTitles";

drawWindowPage(
  WINDOW_TITLES.tokenManager,
  <TokenManagerApp client={createTokenManagerClient()} />,
);

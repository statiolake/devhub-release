import { PageOverlayApp } from "./PageOverlayApp";
import { createPageOverlayClient } from "./client";
import { drawPage } from "../shell/drawPage";

drawPage(<PageOverlayApp client={createPageOverlayClient()} />);

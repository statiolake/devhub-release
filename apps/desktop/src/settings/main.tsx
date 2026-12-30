import { SettingsApp } from "./SettingsApp";
import { drawWindowPage } from "../shell/drawPage";
import { WINDOW_TITLES } from "../model/windowTitles";

drawWindowPage(WINDOW_TITLES.settings, <SettingsApp />);

/**
 * The Settings window's page, and its entry point.
 *
 * Its own entry, like every other page DevHub has: which page this is, is
 * which file main loaded, and a page carries exactly the contract its own
 * header states.
 *
 * What every window's page installs is `drawWindowPage`'s. Settings
 * draws what that handler catches in its own window (`SettingsApp`'s app
 * failure slot), and does not send it to main to be sent back: a report about
 * the thing the person is looking at, drawn on the shell window's notices, is
 * a report nobody reads.
 */

import { SettingsApp } from "./SettingsApp";
import { drawWindowPage } from "../shell/drawPage";
import { WINDOW_TITLES } from "../model/windowTitles";

drawWindowPage(WINDOW_TITLES.settings, <SettingsApp />);

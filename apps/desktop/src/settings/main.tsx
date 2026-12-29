/**
 * The Settings window's page, and its entry point.
 *
 * Its own entry, like every other page DevHub has. It was the last surface
 * that decided what it was at runtime: one `index.html` served both this
 * window and the shell window, and `?window=settings` was the switch. So this
 * page loaded the App Shell's code, took the App Shell's subscriptions, and
 * had to be told which of the two it was before it could render — and the
 * shell window had to refuse its own page's title, because the page could not
 * say which window it was in.
 *
 * None of that is a question any more. Which page this is, is which file main
 * loaded, and a page carries exactly the contract its own header states.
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

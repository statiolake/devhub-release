/**
 * The Task Manager window's page, and its entry point.
 *
 * Its own entry, like Settings (`settings/main.tsx`), drawn as every
 * window's page is (`shell/drawPage.tsx`). See `TaskManagerApp` for what it draws.
 */

import { TaskManagerApp } from "./TaskManagerApp";
import { createTaskManagerClient } from "./client";
import { drawWindowPage } from "../shell/drawPage";
import { WINDOW_TITLES } from "../model/windowTitles";

drawWindowPage(
  WINDOW_TITLES.taskManager,
  <TaskManagerApp client={createTaskManagerClient()} />,
);

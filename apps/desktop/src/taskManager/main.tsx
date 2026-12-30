import { TaskManagerApp } from "./TaskManagerApp";
import { createTaskManagerClient } from "./client";
import { drawWindowPage } from "../shell/drawPage";
import { WINDOW_TITLES } from "../model/windowTitles";

drawWindowPage(
  WINDOW_TITLES.taskManager,
  <TaskManagerApp client={createTaskManagerClient()} />,
);

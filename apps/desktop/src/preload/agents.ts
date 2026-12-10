/**
 * The Agents' bridge — `agents.html`.
 *
 * Every running Agent is mounted on one page, and the frames already arrive
 * per surface: `channelId` is the routing key, and the demux is per page. See
 * `AgentsBridge`, and `shell/agents/AgentsApp.tsx`.
 */

import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type AgentsBridge,
	type ContextMenuRequestWire,
	type OrchestratorFocusHalfWire,
	type OrchestratorModeWire,
	type PictureUpload,
	type RichClipboardWire,
	type SlideImagesRequestWire,
	type SlidesPdfRequestWire,
} from "../ipc/contract.js";
import {
	agentActionsBridge,
	appearanceBridge,
	on,
	openLink,
	openModal,
	orchestratorBoardBridge,
	previewLayout,
	pageBridge,
	projectionBridge,
	repositoryStatusBridge,
	writeClipboard,
	writeClipboardImage,
} from "./bridge.js";
import { conversationApi } from "./conversation.js";
import { terminalApi } from "./terminal.js";
import { voiceApi } from "./voice.js";

const api: AgentsBridge = {
	...pageBridge(),
	...projectionBridge(),
	...appearanceBridge(),
	...repositoryStatusBridge(),
	...agentActionsBridge(),
	...orchestratorBoardBridge(),
	previewLayout,
	popupOpen: (open: boolean) =>
		ipcRenderer.invoke(CHANNELS.popupOpen, open) as Promise<void>,
	lightboxOpen: (open: boolean) =>
		ipcRenderer.invoke(CHANNELS.lightboxOpen, open) as Promise<void>,
	onCloseLightbox: (listener) =>
		on<void>(CHANNELS.closeLightbox, () => {
			listener();
		}),
	answerEscalation: (
		id: number,
		markdown: string,
		choice?: string,
		pictures?: readonly PictureUpload[],
	) =>
		ipcRenderer.invoke(
			CHANNELS.answerEscalation,
			id,
			markdown,
			choice,
			pictures,
		) as Promise<void>,
	handleBugReport: (id: number, how: "retry" | "close" | "mute" | "separate") =>
		ipcRenderer.invoke(CHANNELS.handleBugReport, id, how) as Promise<void>,
	setEscalationDrafts: (ids: readonly number[]) =>
		ipcRenderer.invoke(CHANNELS.setEscalationDrafts, ids) as Promise<void>,
	setAgentDirect: (agentId: string, on: boolean) =>
		ipcRenderer.invoke(CHANNELS.setAgentDirect, agentId, on) as Promise<void>,
	resumeAgent: (agentId: string) =>
		ipcRenderer.invoke(CHANNELS.resumeAgent, agentId) as Promise<string>,
	startOrchestrator: () =>
		ipcRenderer.invoke(CHANNELS.startOrchestrator) as Promise<void>,
	setOrchestratorMode: (mode: OrchestratorModeWire) =>
		ipcRenderer.invoke(CHANNELS.setOrchestratorMode, mode) as Promise<void>,
	routeOrchestratorFork: (key: string) =>
		ipcRenderer.invoke(CHANNELS.routeOrchestratorFork, key) as Promise<void>,
	dropOrchestratorFork: (key: string) =>
		ipcRenderer.invoke(CHANNELS.dropOrchestratorFork, key) as Promise<void>,
	moveOrchestratorTask: (task: number, anchor: number, before: boolean) =>
		ipcRenderer.invoke(
			CHANNELS.moveOrchestratorTask,
			task,
			anchor,
			before,
		) as Promise<void>,
	setOrchestratorTaskPinned: (task: number, pinned: boolean) =>
		ipcRenderer.invoke(
			CHANNELS.setOrchestratorTaskPinned,
			task,
			pinned,
		) as Promise<void>,
	runTaskCommand: (task: number, repository: string, id: string) =>
		ipcRenderer.invoke(
			CHANNELS.runTaskCommand,
			task,
			repository,
			id,
		) as Promise<void>,
	sendOrchestratorRequest: (text: string) =>
		ipcRenderer.invoke(CHANNELS.sendOrchestratorRequest, text) as Promise<void>,
	sendOrchestratorInstruction: (
		task: number,
		text: string,
		pictures?: readonly PictureUpload[],
	) =>
		ipcRenderer.invoke(
			CHANNELS.sendOrchestratorInstruction,
			task,
			text,
			pictures,
		) as Promise<void>,
	onOpenOrchestratorRequest: (listener) =>
		on<void>(CHANNELS.openOrchestratorRequest, () => {
			listener();
		}),
	onFocusOrchestratorHalf: (listener) =>
		on<OrchestratorFocusHalfWire>(CHANNELS.focusOrchestratorHalf, listener),
	openOrchestratorFile: (path, range) =>
		ipcRenderer.invoke(
			CHANNELS.openOrchestratorFile,
			path,
			range,
		) as Promise<void>,
	openLinkedFile: (workspaceId, path, range) =>
		ipcRenderer.invoke(
			CHANNELS.openLinkedFile,
			workspaceId,
			path,
			range,
		) as Promise<void>,
	devhubSessionAgent: (session) =>
		ipcRenderer.invoke(CHANNELS.devhubSessionAgent, session) as Promise<
			string | null
		>,
	copyDevhubLink: (link, markdown) =>
		ipcRenderer.invoke(
			CHANNELS.copyDevhubLink,
			link,
			markdown,
		) as Promise<void>,
	copyText: (text) =>
		ipcRenderer.invoke(CHANNELS.copyText, text) as Promise<void>,
	openFileInBrowser: (path, where, target) =>
		ipcRenderer.invoke(
			CHANNELS.openFileInBrowser,
			path,
			where,
			target,
		) as Promise<void>,
	resolveEscalationPaths: (cwd, paths) =>
		ipcRenderer.invoke(CHANNELS.resolveEscalationPaths, cwd, paths) as Promise<
			readonly (string | null)[]
		>,
	readEscalationEmbed: (path) =>
		ipcRenderer.invoke(CHANNELS.readEscalationEmbed, path) as ReturnType<
			AgentsBridge["readEscalationEmbed"]
		>,
	escalationEmbedSignature: (path) =>
		ipcRenderer.invoke(CHANNELS.escalationEmbedSignature, path) as Promise<
			string | null
		>,

	openModal,
	openLink,
	writeClipboard,
	writeClipboardImage,
	writeClipboardRich: (content: RichClipboardWire) =>
		ipcRenderer.invoke(CHANNELS.writeClipboardRich, content) as Promise<void>,
	saveSlidesPdf: (request: SlidesPdfRequestWire) =>
		ipcRenderer.invoke(CHANNELS.saveSlidesPdf, request) as Promise<
			string | undefined
		>,
	saveSlideImages: (request: SlideImagesRequestWire) =>
		ipcRenderer.invoke(CHANNELS.saveSlideImages, request) as Promise<
			readonly string[]
		>,
	showContextMenu: (request: ContextMenuRequestWire) =>
		ipcRenderer.invoke(CHANNELS.showContextMenu, request) as Promise<
			string | undefined
		>,
	terminal: terminalApi,
	conversation: conversationApi,
	voice: voiceApi,
};

contextBridge.exposeInMainWorld("devhub", api);

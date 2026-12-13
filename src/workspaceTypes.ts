import type { LocalShell, TerminalConnection } from "./TerminalView";
import type { NetTool } from "./netShared";

export type PaneId = "left" | "right";

export interface WorkspaceHost {
  id: string;
  name: string;
  address: string;
  username: string;
  port: number;
  protocol: "ssh" | "telnet";
  authMethod: "agent" | "password" | "privateKey";
  privateKeyPath?: string;
}

interface WorkspaceTabBase {
  id: string;
  title: string;
  pinned?: boolean;
}

export interface TerminalTab extends WorkspaceTabBase {
  kind: "terminal";
  connection?: TerminalConnection;
  shell?: LocalShell;
  cwd?: string;
  /** SFTP side panel docked inside this terminal tab (SSH only). */
  sftpOpen?: boolean;
}

export type EditorOrigin = "local" | "remote" | "browser";

export interface EditorTab extends WorkspaceTabBase {
  kind: "editor";
  origin: EditorOrigin;
  path?: string;
  connection?: TerminalConnection;
  initialContent?: string;
  dirty: boolean;
}

export interface NetworkTab extends WorkspaceTabBase {
  kind: "network";
  tool: NetTool;
}

export type PageId = "home" | "sftp" | "monitor" | "find" | "folders" | "sessions";

export interface PageTab extends WorkspaceTabBase {
  kind: "page";
  page: PageId;
}

export type WorkspaceTab = TerminalTab | EditorTab | NetworkTab | PageTab;

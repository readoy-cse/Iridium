import type { LocalShell, TerminalConnection } from "./TerminalView";

export type PaneId = "left" | "right";

export interface WorkspaceHost {
  id: string;
  name: string;
  address: string;
  username: string;
  port: number;
  authMethod: "agent" | "password" | "privateKey";
  privateKeyPath?: string;
}

interface WorkspaceTabBase {
  id: string;
  title: string;
}

export interface TerminalTab extends WorkspaceTabBase {
  kind: "terminal";
  connection?: TerminalConnection;
  shell?: LocalShell;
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

export type WorkspaceTab = TerminalTab | EditorTab;

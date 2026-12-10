import type { Project } from "./model";
import type { Profile } from "./hardware";
export type Action =
  | "new"
  | "open"
  | "save"
  | "saveAs"
  | "music"
  | "undo"
  | "redo"
  | "hardware"
  | "calibrate";
export interface AudioFile {
  path: string;
  bytes: Uint8Array;
}
export interface StudioAPI {
  openProject(): Promise<{
    path: string;
    project: Project;
    audio: AudioFile | null;
  } | null>;
  saveProject(project: Project, as: boolean): Promise<string | null>;
  clearPath(): Promise<void>;
  pickAudio(): Promise<AudioFile | null>;
  profile(
    action: "load" | "import" | "export" | "remember",
    profile?: Profile,
  ): Promise<Profile | null>;
  discard(): Promise<boolean>;
  dirty(value: boolean): void;
  ports(): Promise<string[]>;
  connect(path: string, addresses: string): Promise<void>;
  disconnect(): Promise<void>;
  send(lines: string[]): Promise<void>;
  menu(cb: (a: Action) => void): () => void;
  log(cb: (s: string) => void): () => void;
  portStatus(cb: (s: string) => void): () => void;
}
declare global {
  interface Window {
    studio: StudioAPI;
  }
}

import type { Project } from "./model";
import type { BoardStatus, Profile, ProfileData } from "./hardware";
export type Action =
  | "new"
  | "open"
  | "save"
  | "exportArduino"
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
  saveProject(
    project: Project,
    as: boolean,
    targetPath: string | null,
  ): Promise<string | null>;
  reloadAudio(path: string): Promise<AudioFile>;
  exportArduino(suggestedName: string, content: string): Promise<string | null>;
  pickAudio(): Promise<AudioFile | null>;
  profile(
    action: "load" | "import" | "export" | "remember",
    profile?: Profile,
  ): Promise<ProfileData | null>;
  discard(): Promise<boolean>;
  dirty(value: boolean): void;
  ports(): Promise<string[]>;
  connect(path: string): Promise<void>;
  disconnect(): Promise<void>;
  setBench(enabled: boolean): Promise<void>;
  boards(cb: (status: BoardStatus) => void): () => void;
  commanded(cb: (angles: Record<string, number>) => void): () => void;
  send(lines: string[]): Promise<void>;
  menu(cb: (a: Action) => void): () => void;
  log(cb: (s: string) => void): () => void;
  emergency(cb: (locked: boolean) => void): () => void;
  portStatus(cb: (s: string) => void): () => void;
}
declare global {
  interface Window {
    studio: StudioAPI;
  }
}

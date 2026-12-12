import * as path from "node:path";

export function audioCandidates(projectPath: string, hint: string) {
  const dir = path.dirname(projectPath);
  const normalized = hint.replace(/\\/g, "/");
  return [
    ...new Set([
      path.resolve(dir, normalized),
      path.join(dir, path.basename(normalized)),
    ]),
  ];
}

export function absoluteAudioPath(projectPath: string, hint: string) {
  // Keep foreign absolute paths intact for a later move back to that platform.
  if (path.win32.isAbsolute(hint) || path.isAbsolute(hint)) return hint;
  return audioCandidates(projectPath, hint)[0];
}

export function savedAudioPath(projectPath: string, audioPath: string | null) {
  if (!audioPath || !path.isAbsolute(audioPath)) return audioPath;
  const relative = path.relative(path.dirname(projectPath), audioPath);
  // Keep adjacent and nested soundtracks portable when the project folder moves.
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
    return audioPath;
  return relative.split(path.sep).join("/");
}

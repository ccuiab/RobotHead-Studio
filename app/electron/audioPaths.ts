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

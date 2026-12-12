import { mkdir, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sketchName(suggestion: string) {
  const stem = suggestion
    .replace(/\.ino$/i, "")
    .replace(/[^a-z0-9_-]+/gi, "_")
    .replace(/^[^a-z0-9]+/i, "")
    .slice(0, 63)
    .replace(/[_-]+$/, "") || "robot_head";
  return (reserved.test(stem) ? "robot_" : "") + stem + ".ino";
}

export async function saveArduinoSketch(
  selected: string, content: string, write: (file: string, content: string) => Promise<void>,
) {
  const stem = basename(selected, ".ino");
  if (!selected.endsWith(".ino") || !/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(stem) || reserved.test(stem))
    throw Error("草图文件名须以英文字母或数字开头，最多 63 个字符（可用下划线、连字符），扩展名须为 .ino。");
  const parent = dirname(selected);
  if (basename(parent) === stem) {
    await write(selected, content);
    return selected;
  }

  const folder = join(parent, stem);
  try {
    await mkdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw Error("同名草图目录已存在。请选择其他名称，或在该目录内选择同名 .ino 文件。");
    throw error;
  }
  const sketch = join(folder, basename(selected));
  try {
    await write(sketch, content);
    return sketch;
  } catch (error) {
    await rmdir(folder).catch(() => {});
    throw error;
  }
}

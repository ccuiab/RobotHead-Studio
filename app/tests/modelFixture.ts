import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export const cadPath = "public/models/robot_head.glb";
export const hasCad = existsSync(cadPath);
export async function loadModel() {
  const bytes = await readFile(cadPath);
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  return scene;
}

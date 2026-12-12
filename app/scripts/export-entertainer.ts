// From app/: node --import tsx scripts/export-entertainer.ts <new directory>
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { demonstration, DEMO_AUDIO } from "../shared/demonstration";
import { validateProject } from "../shared/model";

if (!process.argv[2]) throw Error("Specify a new example directory.");
const folder = resolve(process.argv[2]);
const project = validateProject(demonstration());
mkdirSync(folder);
copyFileSync(join(__dirname, "../../examples/The Entertainer", DEMO_AUDIO), join(folder, DEMO_AUDIO));
writeFileSync(join(folder, "entertainer.json"), JSON.stringify(project, null, 2));

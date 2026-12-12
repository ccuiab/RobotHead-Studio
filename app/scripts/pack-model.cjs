// Compact only the Vite output. The CAD exporter writes one tightly packed
// bufferView per accessor, with uint32 indices even for small meshes.
const fs = require("node:fs");
const path = require("node:path");
const model = path.join(__dirname, "../dist/models/robot_head.glb");
if (!fs.existsSync(model)) return;
const source = fs.readFileSync(model);
const jsonEnd = 20 + source.readUInt32LE(12);
const doc = JSON.parse(source.toString("utf8", 20, jsonEnd));
const binary = source.subarray(jsonEnd + 8);

// Leave unfamiliar layouts intact (shared views, extensions, extra chunks).
if (source.toString("ascii", 0, 4) !== "glTF" || source.readUInt32LE(4) !== 2 ||
    source.toString("ascii", jsonEnd + 4, jsonEnd + 8) !== "BIN\0" ||
    doc.extensionsUsed?.length || doc.buffers.length !== 1 ||
    doc.buffers[0].byteLength !== binary.length ||
    doc.bufferViews.some((v, i, views) => {
      const prior = views[i - 1];
      const start = prior ? (prior.byteOffset ?? 0) + prior.byteLength : 0;
      return (v.byteOffset ?? 0) !== start || start + v.byteLength > binary.length ||
        v.byteLength % 4 !== 0;
    }) ||
    doc.accessors.length !== doc.bufferViews.length ||
    doc.accessors.some((a, i) => a.bufferView !== i || a.sparse)) {
  console.log("Skipping index packing for nonstandard GLB layout");
  return;
}

function fitsUint16(bytes) {
  for (let i = 0; i < bytes.length; i += 4)
    if (bytes.readUInt32LE(i) >= 65535) return false;
  return true;
}

const indices = new Set(doc.meshes.flatMap(m => m.primitives.map(p => p.indices)));
const packed = Buffer.alloc(binary.length);
let offset = 0;
for (const [i, view] of doc.bufferViews.entries()) {
  const a = doc.accessors[i];
  const start = view.byteOffset ?? 0;
  const bytes = binary.subarray(start, start + view.byteLength);
  view.byteOffset = offset;
  // 65535 is reserved for primitive restart. Check actual values, not metadata.
  if (indices.has(i) && a.componentType === 5125 && a.type === "SCALAR" &&
      !a.byteOffset && !view.byteStride && view.byteLength === a.count * 4 &&
      fitsUint16(bytes)) {
    for (let j = 0; j < a.count; j++)
      packed.writeUInt16LE(bytes.readUInt32LE(j * 4), offset + j * 2);
    a.componentType = 5123;
    view.byteLength = a.count * 2;
  } else {
    bytes.copy(packed, offset);
  }
  offset += Math.ceil(view.byteLength / 4) * 4;
}
doc.buffers[0].byteLength = offset;
const json = Buffer.from(JSON.stringify(doc));
const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20);
json.copy(padded);
const header = source.subarray(0, 20);
const binHeader = source.subarray(jsonEnd, jsonEnd + 8);
header.writeUInt32LE(28 + padded.length + offset, 8);
header.writeUInt32LE(padded.length, 12);
binHeader.writeUInt32LE(offset, 0);
fs.writeFileSync(model, Buffer.concat([header, padded, binHeader, packed.subarray(0, offset)]));

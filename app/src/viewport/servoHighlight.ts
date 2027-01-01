import * as T from "three";

// The CAD export puts the case directly under servo_<id>. The jaw cases
// retain their CAD names and have separate wire and shaft siblings.
export function servoCase(body: T.Object3D) {
  if (!body.name.startsWith("servo_") || body.name.startsWith("servo_shaft_")) return;
  return body.children.find((node): node is T.Mesh =>
    node instanceof T.Mesh && /^(?:SG90_case_|MG90S_case_|Component2_)/.test(node.name));
}

// Draw visible surfaces before obscured ones. The stencil limits the tint to
// one pass per pixel, even on the inside of a detailed CAD assembly.
function overlay(contact: boolean) {
  const options = {
    transparent: true, depthWrite: false, toneMapped: false,
    stencilWrite: true, stencilFunc: T.EqualStencilFunc, stencilZPass: T.IncrementStencilOp,
  };
  const visible = new T.MeshBasicMaterial({
    ...options, colorWrite: contact, color: 0xffde18, opacity: .82, depthFunc: T.EqualDepth,
  });
  const hidden = contact
    ? new T.MeshBasicMaterial({ ...options, color: 0xffdb00, opacity: .54, depthFunc: T.GreaterDepth })
    : new T.MeshLambertMaterial({
      ...options, color: 0x18b6aa, emissive: 0x16b8b7, opacity: .68, depthFunc: T.GreaterDepth,
    });
  const passes: T.Mesh[] = [];
  function clear() {
    for (const pass of passes) pass.removeFromParent();
    passes.length = 0;
  }
  return {
    select(meshes: T.Mesh[]) {
      if (passes.length === 2 * meshes.length && meshes.every((mesh, i) => passes[2 * i].parent === mesh)) return;
      clear();
      for (const mesh of meshes) for (const material of [visible, hidden]) {
        const pass = new T.Mesh(mesh.geometry, material);
        pass.layers.set(1); // camera only, excluded from picking
        pass.renderOrder = (contact ? 4 : 6) + Number(material === hidden);
        mesh.add(pass);
        passes.push(pass);
      }
    },
    dispose() {
      clear(); // the original GLB owns the shared geometry
      visible.dispose();
      hidden.dispose();
    },
  };
}

export const createContactHighlight = () => overlay(true);
export function createServoHighlight() {
  const tint = overlay(false);
  return {
    select(body?: T.Object3D) {
      const casing = body && servoCase(body);
      tint.select(casing ? [casing] : []);
    },
    dispose: tint.dispose,
  };
}

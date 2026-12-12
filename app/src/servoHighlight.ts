import * as T from "three";

// The CAD export puts the case directly under servo_<id>. The jaw cases
// retain their CAD names and have separate wire and shaft siblings.
export function servoCase(body: T.Object3D) {
  if (!body.name.startsWith("servo_") || body.name.startsWith("servo_shaft_")) return;
  return body.children.find((node): node is T.Mesh =>
    node instanceof T.Mesh && /^(?:SG90_case_|MG90S_case_|Component2_)/.test(node.name));
}

export function createServoHighlight() {
  // First reserve the visible case pixels, then tint only hidden pixels once.
  // This avoids bright patches from overlapping faces inside the CAD case.
  const options = {
    transparent: true, depthWrite: false, toneMapped: false,
    stencilWrite: true, stencilFunc: T.EqualStencilFunc, stencilZPass: T.IncrementStencilOp,
  };
  const visible = new T.MeshBasicMaterial({ ...options, colorWrite: false, depthFunc: T.EqualDepth });
  const hidden = new T.MeshLambertMaterial({
    ...options, color: 0x18b6aa, emissive: 0x16b8b7, opacity: 0.68, depthFunc: T.GreaterDepth,
  });
  const passes: T.Mesh[] = [];
  function clear() {
    for (const pass of passes) pass.removeFromParent();
    passes.length = 0;
  }
  return {
    select(body?: T.Object3D) {
      clear();
      const casing = body && servoCase(body);
      if (!casing) return;
      for (const material of [visible, hidden]) {
        const pass = new T.Mesh(casing.geometry, material);
        pass.layers.set(1); // camera only, excluded from picking
        pass.renderOrder = 6 + passes.length; // after shells, before pin and fan
        casing.add(pass);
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

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { angle, conflicts, endpoint, normalized, type Profile, type Servo } from "../shared/hardware";
import type { CalibrationReference } from "./hardwareDraft";
import {
  layoutCallouts,
  servoShaftDeltaRad,
  shortName,
  type ShaftInfo,
} from "./servoLayout";
import {
  applyRigKinematics,
  jointsFor,
  shaftRotationAtAngle,
} from "../shared/kinematics";
import { createServoHighlight } from "./servoHighlight";
import { servoSpecs } from "../shared/servoSpecs";
import { Box, RotateCcw, Focus } from "lucide-react";
import { type Pose, type Sparse, type Group, groupNames, gazeYaw, samePose, trackOf } from "../shared/model";
import {
  beginPartDrag, highlightedMeshesForGroup, resolvePartDragTarget, updatePartDrag, type PartDragSession,
} from "./partManipulator";

export function groupForNode(n: string): Group | undefined {
  if (Object.hasOwn(groupNames, n)) return n as Group;
  if (n.startsWith("link_") || n.startsWith("carrier_"))
    return groupForNode(n.slice(n.indexOf("_") + 1));
  if (n === "jaw_group") return "jaw";
  return (
    {
      eye: "gaze",
      gaze: "gaze",
      lid: "lids",
      brow: "brows",
      lip: "lips",
      cheek: "cheeks",
      tongue: "tongue",
    } as Record<string, Group>
  )[n.split("_")[0]];
}

export function defaultServoForHighlight(
  profile: Profile,
  highlight: string,
  preferredId?: string | null,
): string {
  const group = groupForNode(highlight);
  const match = group && profile.servos.find((servo) => trackOf(servo.dof) === group);
  return match?.id
    ?? profile.servos.find((servo) => servo.id === preferredId)?.id
    ?? profile.servos[0].id;
}

export function easeOutCubic(t: number) {
  return 1 - (1 - T.MathUtils.clamp(t, 0, 1)) ** 3;
}

export function nodeForDof(d: string) {
  const [prefix, a] = d.split("_");
  if (prefix === "gaze") return "eye_L";
  if (prefix === "jaw") return "jaw_group";
  if (prefix === "tongue") return "tongue";
  return prefix + "_" + a.toUpperCase();
}
function unitAxis(shaft: T.Object3D) {
  const axis = new T.Vector3().fromArray(shaft.userData.axis ?? [1, 0, 0]);
  return axis.lengthSq() > 0 ? axis.normalize() : axis.set(1, 0, 0);
}

const rigNodes = new WeakMap<T.Object3D, Map<string, T.Object3D>>();
function nodesFor(root: T.Object3D) {
  let nodes = rigNodes.get(root);
  if (!nodes) {
    nodes = new Map();
    root.traverse((o) => {
      if (o.name) nodes!.set(o.name, o);
    });
    rigNodes.set(root, nodes);
  }
  return nodes;
}
function basePosition(node: T.Object3D): T.Vector3 {
  return (node.userData.base ??= node.position.clone());
}
export function applyPose(root: T.Object3D, p: Pose, profile?: Profile, angles?: Record<string, number>, reference?: CalibrationReference) {
  // The displayed target replaces just its mechanical axis. The device and
  // the angle labels continue to use the original command values.
  if (reference) {
    p = { ...p, [reference.dof]: reference.value };
    if (profile && angles) {
      angles = { ...angles };
      for (const servo of profile.servos) {
        if (servo.dof === reference.dof) delete angles[endpoint(servo)];
      }
    }
  }
  if (applyRigKinematics(root, p, profile, angles)) return;
  if (profile && angles) {
    p = { ...p };
    for (const s of profile.servos) {
      const degrees = angles[endpoint(s)];
      if (degrees !== undefined) p[s.dof] = normalized(s, degrees);
    }
  }
  const nodes = nodesFor(root);
  for (const side of ["L", "R"] as const) {
    const s = side === "L" ? "l" : "r",
      sign = side === "L" ? 1 : -1;
    const eye = nodes.get("eye_" + side);
    eye?.rotation.set(T.MathUtils.degToRad((0.5 - p.gaze_ud) * servoSpecs.gaze_ud.mechSpanDeg), gazeYaw(p.gaze_lr), 0, "YXZ");
    for (const level of ["T", "B"] as const) {
      const id = `lid_${level === "T" ? "t" : "b"}${s}` as const;
      const spec = servoSpecs[id];
      const lid = nodes.get("lid_" + level + side);
      if (lid)
        lid.rotation.x =
          (level === "T" ? -1 : 1) *
          T.MathUtils.degToRad((p[id] - spec.cadZeroValue) * spec.mechSpanDeg);
    }
    const brow = nodes.get("brow_" + side);
    const h = p[`brow_${s}_head`],
      t = p[`brow_${s}_tail`];
    if (brow) {
      brow.position.y = basePosition(brow).y + (h + t - 1) * 0.105;
      brow.rotation.z = sign * (t - h) * 0.38;
    }
    for (const level of ["U", "L"] as const) {
      const suffix =
        level === "U" ? (s === "l" ? "ul" : "ur") : s === "l" ? "ll" : "lr";
      const lip = nodes.get("lip_" + level + side),
        cheek = nodes.get("cheek_" + level + side);
      const lift = p[`lip_${suffix}`] - 0.5,
        corner = p[`cheek_${suffix}`] - 0.5;
      if (cheek) {
        cheek.rotation.z = sign * corner * 0.45;
        cheek.position.y = basePosition(cheek).y + corner * 0.07;
      }
      if (!lip) continue;
      lip.rotation.set(
        -lift * 0.7,
        sign * corner * 0.25,
        -sign * corner * 0.27,
      );
      const neutral = basePosition(lip);
      lip.position
        .copy(neutral)
        .add(
          new T.Vector3(sign * corner * 0.115, corner * 0.11, -corner * 0.045),
        );
    }
  }
  const jaw = nodes.get("jaw_group"),
    tongue = nodes.get("tongue");
  if (jaw) jaw.rotation.x = T.MathUtils.degToRad(p.jaw_open * servoSpecs.JL.mechSpanDeg);
  if (tongue) tongue.rotation.x = (0.5 - p.tongue_ud) * 0.56;
  for (const s of profile?.servos ?? []) {
    const shaft = nodes.get("servo_shaft_" + s.id);
    if (!shaft) continue;
    const base = (shaft.userData.baseQuat ??= shaft.quaternion.clone());
    const axis = (shaft.userData.unitAxis ??= unitAxis(shaft));
    const degrees = angles?.[endpoint(s)];
    shaft.quaternion
      .setFromAxisAngle(axis, degrees === undefined ? servoShaftDeltaRad(s, p[s.dof]) : shaftRotationAtAngle(s, degrees))
      .premultiply(base);
  }
}

const shellName =
  /FrontPlate|RearPlate|FrontVent|RearVent|SkullFrame|FanBracket|CheekBone/i;
export function castsPartShadow(node: T.Object3D) {
  for (let p: T.Object3D | null = node; p; p = p.parent)
    if (/^(servo_|link_|horn_|carrier_)/.test(p.name)) return false;
  return true;
}

export function watchContextRestore(canvas: EventTarget, redraw: () => void) {
  canvas.addEventListener("webglcontextrestored", redraw);
  return () => canvas.removeEventListener("webglcontextrestored", redraw);
}
export function resetFrontView(camera: T.PerspectiveCamera, controls: OrbitControls) {
  // Consume residual orbit/pan damping before positioning the front camera.
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  camera.position.set(0, 0.05, 5.35);
  controls.target.set(0, -0.03, 0);
  controls.update();
  controls.enableDamping = damping;
}
function isShell(o: T.Object3D | null) {
  while (o) {
    if (o.userData.shell === true || shellName.test(o.name)) return true;
    o = o.parent;
  }
  return false;
}

// A neutral reference frame stays with the mount while the horn turns.
// Local +X points along the neutral horn and +Z is the positive shaft axis.
export function mountFor(root: T.Object3D, s: Servo) {
  const nodes = nodesFor(root);
  const shaft = nodes.get("servo_shaft_" + s.id);
  const body = nodes.get("servo_" + s.id);
  const mount = new T.Group();
  const parent = shaft?.parent ?? body ?? nodes.get(nodeForDof(s.dof)) ?? root;
  parent.add(mount);
  if (shaft) mount.position.copy(shaft.position);
  else if (!body) {
    const side =
      /_([a-z]*l|l_(head|tail))$/.test(s.id) || s.id === "JL" ? 1 : -1;
    if (s.dof === "jaw_open") mount.position.x = side * 0.46;
    else if (s.id.startsWith("brow"))
      mount.position.x = side * (s.id.endsWith("tail") ? 0.12 : -0.12);
    else if (s.id.startsWith("cheek")) mount.position.x = side * 0.1;
    else if (s.id.startsWith("lid"))
      mount.position.y = s.id.startsWith("lid_t") ? 0.08 : -0.08;
    else if (s.id.startsWith("gaze"))
      mount.position.set(-0.35, s.id === "gaze_lr" ? -0.12 : 0.08, -0.15);
  }
  const axis = shaft ? unitAxis(shaft) : new T.Vector3(1, 0, 0);
  const horn = new T.Vector3().fromArray(shaft?.userData.hornDir ?? [0, 1, 0]);
  horn.addScaledVector(axis, -horn.dot(axis));
  if (horn.lengthSq() < 1e-8) {
    horn.set(Math.abs(axis.x) < 0.9 ? 1 : 0, Math.abs(axis.x) < 0.9 ? 0 : 1, 0);
    horn.addScaledVector(axis, -horn.dot(axis));
  }
  horn.normalize();
  mount.quaternion.setFromRotationMatrix(
    new T.Matrix4().makeBasis(horn, axis.clone().cross(horn), axis),
  );
  if (shaft && !jointsFor(root))
    mount.quaternion.premultiply(shaft.userData.baseQuat ?? shaft.quaternion);
  const data = shaft?.userData;
  const info: ShaftInfo | undefined = data && {
    modelType: data.modelType,
    cadAxis: data.cadAxis,
    parentFrame: data.parentFrame,
    mountNote: servoSpecs[s.id]?.mountNote ?? data.mountNote,
  };
  return { mount, body: body ?? shaft ?? parent, info };
}

function overlayMesh(
  geometry: T.BufferGeometry,
  color: number,
  opacity: number,
  order: number,
) {
  const mesh = new T.Mesh(
    geometry,
    new T.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      side: T.DoubleSide,
      toneMapped: false,
    }),
  );
  mesh.renderOrder = order;
  mesh.layers.set(1);
  return mesh;
}

export function limitFan(servo: Servo) {
  const fan = new T.Group();
  const endpoints = [0, 1].map((v) => servoShaftDeltaRad(servo, v));
  const low = Math.min(...endpoints),
    high = Math.max(...endpoints);
  const radius = 0.24;
  fan.add(
    overlayMesh(
      new T.CircleGeometry(radius, 48, low, high - low),
      0x48d9d2,
      0.26,
      10,
    ),
  );
  fan.add(
    overlayMesh(
      new T.RingGeometry(radius - 0.005, radius, 48, 1, low, high - low),
      0x7ef4e9,
      0.95,
      11,
    ),
  );
  for (const theta of [low, 0, high]) {
    const tick = overlayMesh(
      new T.PlaneGeometry(radius, 0.0035).translate(radius / 2, 0, 0),
      0xffffff,
      0.9,
      12,
    );
    tick.rotation.z = theta;
    fan.add(tick);
  }
  const needle = overlayMesh(
    new T.PlaneGeometry(radius * 1.1, 0.008).translate(radius * 0.55, 0, 0),
    0x8dfff4,
    1,
    14,
  );
  needle.add(
    overlayMesh(
      new T.PlaneGeometry(radius * 1.1, 0.022).translate(radius * 0.55, 0, 0),
      0x8dfff4,
      0.28,
      13,
    ),
  );
  fan.add(needle);
  const layers: { material: T.MeshBasicMaterial; opacity: number }[] = [];
  fan.traverse(node => {
    if (node instanceof T.Mesh) layers.push({ material: node.material, opacity: node.material.opacity });
  });
  return { fan, needle, fade(mix: number) {
    for (const { material, opacity } of layers) material.opacity = opacity * mix;
  } };
}

// GLTF primitives can share geometry, materials and textures. This also
// handles a loader finishing after its viewport has already unmounted.
function disposeTree(
  root: T.Object3D,
  extraMaterials: Set<T.Material> = new Set(),
) {
  const geometries = new Set<T.BufferGeometry>(),
    textures = new Set<T.Texture>();
  root.traverse((o) => {
    if (!(o instanceof T.Mesh)) return;
    geometries.add(o.geometry);
    for (const m of Array.isArray(o.material) ? o.material : [o.material])
      extraMaterials.add(m);
  });
  for (const m of extraMaterials) {
    for (const v of Object.values(m))
      if (v instanceof T.Texture) textures.add(v);
    m.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    texture.source.data?.close?.();
  }
  for (const g of geometries) g.dispose();
  root.removeFromParent();
}

interface Props {
  pose: Pose;
  playbackPose?: { current: Pose | null };
  profile: Profile;
  profileReady: boolean;
  hardwareOpen: boolean;
  selectedServoId: string;
  angles?: Record<string, number>;
  reference?: CalibrationReference;
  connected: boolean;
  routingDraft: Profile | null;
  shortcutsDisabled: boolean;
  overLimitServoIds?: readonly string[];
  activeGroup: Group | null;
  onPick: (g: Group, name: string) => void;
  onManipulate: (patch: Sparse, field: string) => void;
  onSelectServo: (id: string) => void;
  onCloseHardware: () => void;
  onShaftInfo: (info: Record<string, ShaftInfo>) => void;
}

export default function Viewport(props: Props) {
  const viewport = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const tags = useRef(new Map<string, HTMLElement>());
  const leaders = useRef(new Map<string, SVGGElement>());
  const resetView = useRef<() => void>(() => {});
  const [status, setStatus] = useState<"Loading model…" | "Model failed to load" | null>("Loading model…");
  const [xray, setXray] = useState(false);
  const [showMotors, setShowMotors] = useState(false);
  const [fadingIds, setFadingIds] = useState(false);
  const showAngles = !props.hardwareOpen && showMotors;
  const idsVisible = (props.hardwareOpen || showMotors) && status === null;
  const overlaysMounted = idsVisible || fadingIds;
  const active = props.hardwareOpen && overlaysMounted ? props.selectedServoId : null;
  const activeGroup = props.hardwareOpen ? null : props.activeGroup;
  const dragGroup = props.shortcutsDisabled ? null : activeGroup;
  const state = { ...props, idsVisible, showAngles, xray, active, activeGroup, dragGroup };
  const live = useRef(state);
  useLayoutEffect(() => {
    live.current = state;
  });

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const field = e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest("input,select,textarea,[role=textbox],[role=spinbutton]"));
      if (
        live.current.shortcutsDisabled ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        field
      )
        return;
      if (key === "escape" && live.current.hardwareOpen) live.current.onCloseHardware();
      else if (key === "x") setXray((v) => !v);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    const cleanup: (() => void)[] = [];
    let disposed = false;
    function release() {
      disposed = true;
      while (cleanup.length) cleanup.pop()!();
      delete document.documentElement.dataset.modelReady;
    }
    function failed(e: unknown) {
      console.error(e);
      release();
      setStatus("Model failed to load");
    }
    try {
      const viewportEl = viewport.current!,
        el = host.current!,
        scene = new T.Scene();
      const camera = new T.PerspectiveCamera(32, 1, 0.02, 60);
      camera.layers.enable(1);
      const renderer = new T.WebGLRenderer({
        antialias: true,
        stencil: true,
        alpha: true,
        powerPreference: "high-performance",
      });
      cleanup.push(() => {
        renderer.dispose();
        renderer.domElement.remove();
      });
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.setClearColor(0, 0);
      renderer.toneMapping = T.ACESFilmicToneMapping;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFSoftShadowMap;
      el.appendChild(renderer.domElement);

      const room = new RoomEnvironment(),
        pmrem = new T.PMREMGenerator(renderer);
      try {
        const target = pmrem.fromScene(room, 0.04);
        scene.environment = target.texture;
        scene.environmentIntensity = 0.55;
        cleanup.push(() => {
          scene.environment = null;
          target.dispose();
        });
      } finally {
        room.dispose();
        pmrem.dispose();
      }

      let dirtyFrames = 2;
      let paintedRoot = false;
      const controls = new OrbitControls(camera, renderer.domElement);
      const markDirty = () => {
        dirtyFrames = 2;
      };
      controls.addEventListener("change", markDirty);
      cleanup.push(watchContextRestore(renderer.domElement, markDirty));
      cleanup.push(() => {
        controls.removeEventListener("change", markDirty);
        controls.dispose();
      });
      controls.enableDamping = true;
      controls.minDistance = 2;
      controls.maxDistance = 9;
      controls.maxPolarAngle = Math.PI * 0.89;
      resetView.current = () => resetFrontView(camera, controls);
      resetView.current();
      scene.add(new T.HemisphereLight(0xddefff, 0x554b46, 0.58));
      const key = new T.DirectionalLight(0xffe9d1, 2.45);
      key.position.set(3, 5, 4);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      Object.assign(key.shadow.camera, {
        left: -2,
        right: 2,
        top: 2,
        bottom: -2,
        near: 0.5,
        far: 13,
      });
      key.shadow.normalBias = 0.012;
      key.shadow.camera.updateProjectionMatrix();
      const rim = new T.DirectionalLight(0xa4ceff, 2.0),
        fill = new T.DirectionalLight(0xe7f3ff, 0.65);
      rim.position.set(-2, 2, -3);
      fill.position.set(-3, 1, 3);
      scene.add(key, rim, fill);
      cleanup.push(() => {
        key.dispose();
        rim.dispose();
        fill.dispose();
      });
      const grid = new T.GridHelper(12, 60, 0x46525d, 0x35404a);
      grid.position.y = -1.23;
      grid.material.transparent = true;
      grid.material.opacity = 0.35;
      const floor = new T.Mesh(
        new T.CircleGeometry(2.6, 72),
        new T.ShadowMaterial({ opacity: 0.26, depthWrite: false }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = grid.position.y + 0.002;
      floor.receiveShadow = true;
      scene.add(grid, floor);
      cleanup.push(() => {
        grid.dispose();
        disposeTree(floor);
      });
      let root: T.Object3D | undefined;
      const mounts = new Map<string, ReturnType<typeof mountFor>>();
      const pins: ReturnType<typeof overlayMesh>[] = [];
      const pinOpacity = 0.78;
      const originals = new Set<T.Material>();
      const shells: {
        mesh: T.Mesh;
        material: T.MeshStandardMaterial;
        original: T.MeshStandardMaterial;
      }[] = [];
      const tinted = new Map<T.MeshStandardMaterial, number>();
      let fan: ReturnType<typeof limitFan> | undefined;
      cleanup.push(() => {
        if (root) disposeTree(root, originals);
      });
      const highlight = createServoHighlight();
      cleanup.push(highlight.dispose);
      new GLTFLoader().load(
        "./models/robot_head.glb",
        (gltf) => {
          if (disposed) {
            disposeTree(gltf.scene);
            return;
          }
          root = gltf.scene;
          scene.add(root);
          dirtyFrames = 2;
          root.traverse((o) => {
            if (!(o instanceof T.Mesh)) return;
            o.castShadow = castsPartShadow(o);
            o.receiveShadow = true;
            const clone = (m: T.Material) => {
              originals.add(m);
              const copy = m.clone();
              if (
                copy instanceof T.MeshStandardMaterial &&
                m instanceof T.MeshStandardMaterial &&
                isShell(o)
              )
                shells.push({ mesh: o, material: copy, original: m });
              return copy;
            };
            o.material = Array.isArray(o.material)
              ? o.material.map(clone)
              : clone(o.material);
          });
          const pin = overlayMesh(
            new T.RingGeometry(0.024, 0.035, 28),
            0x83f3ed,
            pinOpacity,
            9,
          );
          const details: Record<string, ShaftInfo> = {};
          for (const s of live.current.profile.servos) {
            const mount = mountFor(root, s);
            mounts.set(s.id, mount);
            if (mount.info) details[s.id] = mount.info;
            const ring = pin.clone();
            ring.visible = false;
            mount.mount.add(ring);
            pins.push(ring);
          }
          live.current.onShaftInfo(details);
          setStatus(null);
        },
        undefined,
        (e) => {
          if (!disposed) {
            setStatus("Model failed to load");
            console.error(e);
          }
        },
      );

      let width = 1,
        height = 1;
      let resizePending = true;
      const resize = new ResizeObserver(() => { resizePending = true; });
      resize.observe(el);
      cleanup.push(() => resize.disconnect());
      const ray = new T.Raycaster();
      const ndc = new T.Vector2();
      function hitAt(e: PointerEvent) {
        if (!root) return;
        const b = el.getBoundingClientRect();
        if (e.clientX < b.left || e.clientX >= b.right || e.clientY < b.top || e.clientY >= b.bottom) return;
        ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2);
        ray.setFromCamera(ndc, camera);
        return ray
          .intersectObject(root, true)
          .find((h) => !(live.current.xray && isShell(h.object)));
      }
      function pick(e: PointerEvent) {
        const hit = hitAt(e);
        for (
          let node: T.Object3D | null = hit?.object ?? null;
          node;
          node = node.parent
        ) {
          const id = node.name.match(/^servo_(?:shaft_)?(.+)$/)?.[1];
          if (id && mounts.has(id)) {
            const state = live.current;
            const servo = state.profile.servos.find(s => s.id === id)!;
            if (state.hardwareOpen) state.onSelectServo(id);
            else state.onPick(trackOf(servo.dof), node.name);
            return;
          }
        }
        if (live.current.hardwareOpen) return;
        for (
          let node: T.Object3D | null = hit?.object ?? null;
          node;
          node = node.parent
        ) {
          const g = groupForNode(node.name);
          if (g) {
            live.current.onPick(g, node.name);
            return;
          }
        }
      }
      let down: PointerEvent | null = null, hoverPoint: PointerEvent | null = null;
      let drag: { session: PartDragSession; pointerId: number } | null = null;
      let gesture = 0;
      function refreshCursor() {
        const group = live.current.dragGroup;
        const hit = group && hoverPoint && hitAt(hoverPoint);
        el.dataset.partCursor = root && group && hit && resolvePartDragTarget(hit.object, hit.point, root, group)
          ? "grab" : "";
      }
      function start(e: PointerEvent) {
        if (drag) return;
        down = e.isPrimary && e.button === 0 ? e : null;
        hoverPoint = null;
        el.dataset.partCursor = "";
        const state = live.current;
        if (!down || !root || !state.dragGroup) return;
        const hit = hitAt(e);
        if (!hit) return;
        const session = beginPartDrag({
          root, camera, width, height, pose: state.playbackPose?.current ?? state.pose, profile: state.profile,
          hitObject: hit.object, hitWorldPoint: hit.point, activeGroup: state.dragGroup,
          clientX: e.clientX, clientY: e.clientY,
        });
        if (!session) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        down = null;
        drag = { session, pointerId: e.pointerId };
        gesture++;
        controls.enabled = false;
        el.setPointerCapture(e.pointerId);
        el.dataset.partCursor = "grabbing";
      }
      function move(e: PointerEvent) {
        if (drag) {
          if (drag.pointerId === e.pointerId && live.current.dragGroup === drag.session.target.group) {
            const { patch, field } = updatePartDrag(drag.session, e.clientX, e.clientY);
            // Each press owns one history entry, including pauses between moves.
            live.current.onManipulate(patch, field + "@" + gesture);
          }
        } else if (e.buttons === 0) {
          hoverPoint = e;
          refreshCursor();
        }
      }
      function endDrag() {
        if (!drag) return;
        const { pointerId } = drag;
        drag = null;
        controls.enabled = true;
        if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
      }
      function finish(e: PointerEvent) {
        if (drag?.pointerId === e.pointerId) {
          if (e.type === "lostpointercapture" && e.target !== el) return;
          endDrag();
        } else if (down?.pointerId === e.pointerId) {
          if (e.type === "pointerup" && e.button === 0 && !live.current.shortcutsDisabled &&
              Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) <= 5) pick(e);
          down = null;
        } else return;
        hoverPoint = e.buttons === 0 && e.pointerType !== "touch" ? e : null;
        refreshCursor();
      }
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      // The host captures before OrbitControls receives the press on its canvas.
      el.addEventListener("pointerdown", start, { ...options, capture: true });
      el.addEventListener("pointermove", move, options);
      el.addEventListener("pointerup", finish, options);
      el.addEventListener("pointercancel", finish, options);
      el.addEventListener("lostpointercapture", finish, options);
      el.addEventListener("pointerleave", () => {
        hoverPoint = null;
        if (!drag) el.dataset.partCursor = "";
      }, options);
      let frame = 0;
      cleanup.push(() => {
        cancelAnimationFrame(frame);
        listeners.abort();
        endDrag();
        delete el.dataset.partCursor;
        resetView.current = () => {};
      });

      let lastPose: Pose | undefined,
        lastProfile: Profile | undefined,
        lastAngles: Record<string, number> | undefined,
        lastReference: CalibrationReference | undefined,
        lastGroup: Group | null | undefined,
        lastDragGroup: Group | null | undefined;
      let lastHardwareOpen = false;
      let lastActive: string | null | undefined,
        lastIds: boolean | undefined,
        lastRoutingDraft: Profile | null = null,
        lastOverLimit: readonly string[] | undefined;
      let glass = 0,
        lastTime = performance.now();
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
      let inspectorMix = 0, mixFrom = 0, mixStarted = 0;
      const point = new T.Vector3();
      function projectCallouts(pose: Pose) {
        const { profile, angles, connected, routingDraft, hardwareOpen, showAngles, profileReady, activeGroup } = live.current;
        const inset = 8,
          top = showAngles && activeGroup ? 64 : height < 400 ? 34 : 48,
          bottom = height < 400 ? 42 : 52;
        const anchors = profile.servos.map((servo) => {
          const id = servo.id;
          const tag = tags.current.get(id);
          const route = routingDraft?.servos.find(s => s.id === id);
          // Never attribute an old physical channel's acknowledgement to its new assignment.
          const changed = route && (endpoint(route) !== endpoint(servo) || route.reverse !== servo.reverse ||
            routingDraft!.addresses[route.board] !== profile.addresses[servo.board]);
          const a = !hardwareOpen ? (profileReady ? angle(servo, pose[servo.dof]) : undefined)
            : connected ? (changed ? undefined : angles?.[endpoint(servo)])
              : angles?.[endpoint(servo)] ?? angle(servo, pose[servo.dof]);
          if (tag) {
            if (a === undefined) delete tag.dataset.commandAngle;
            else if (tag.dataset.commandAngle !== String(a)) tag.dataset.commandAngle = String(a);
            if (showAngles) {
              const output = tag.lastElementChild;
              const reading = a === undefined ? "—" : a + "°";
              if (output && output.textContent !== reading) output.textContent = reading;
            }
          }
          mounts.get(id)!.mount.getWorldPosition(point).project(camera);
          return {
            id,
            x: ((point.x + 1) * width) / 2,
            y: ((1 - point.y) * height) / 2,
          };
        });
        const byId = new Map(anchors.map((a) => [a.id, a]));
        const boxes = layoutCallouts(
          anchors,
          width - inset * 2,
          height - top - bottom,
          showAngles ? 180 : 146,
        );
        for (const box of boxes) {
          const tag = tags.current.get(box.id),
            leader = leaders.current.get(box.id);
          if (!tag || !leader) continue;
          const anchor = byId.get(box.id)!;
          const x = inset + box.x,
            y = top + box.y;
          tag.style.transform = `translate3d(${x}px,${y}px,0)`;
          tag.style.width = box.width + "px";
          tag.style.height = box.height + "px";
          const line = leader.firstElementChild!,
            dot = leader.lastElementChild!;
          line.setAttribute("x1", String(anchor.x));
          line.setAttribute("y1", String(anchor.y));
          line.setAttribute(
            "x2",
            String(Math.max(x, Math.min(x + box.width, anchor.x))),
          );
          line.setAttribute("y2", String(y + box.height / 2));
          dot.setAttribute("cx", String(anchor.x));
          dot.setAttribute("cy", String(anchor.y));
        }
      }

      function draw(now: number) {
        try {
          const state = live.current;
          const targetMix = state.idsVisible ? 1 : 0;
          if (lastIds !== state.idsVisible) {
            // A reversal starts from the position that was actually painted.
            mixFrom = inspectorMix;
            mixStarted = now;
            lastIds = state.idsVisible;
            resizePending = true;
          }
          if (resizePending) {
            // Resize the drawing buffer and paint it in the same frame as the camera update.
            width = Math.max(1, el.clientWidth);
            height = Math.max(1, el.clientHeight);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
            renderer.setSize(width, height, false);
            resizePending = false;
            dirtyFrames = 2;
          }
          const mixChanged = inspectorMix !== targetMix;
          if (mixChanged) {
            const t = reducedMotion.matches ? 1 : (now - mixStarted) / 190;
            const mix = T.MathUtils.lerp(mixFrom, targetMix, easeOutCubic(t));
            if ((mix > 0) !== (inspectorMix > 0)) {
              setFadingIds(mix > 0);
              for (const pin of pins) pin.visible = mix > 0;
            }
            if (pins.length) pins[0].material.opacity = pinOpacity * mix;
            viewportEl.style.setProperty("--servo-mix", String(mix));
            inspectorMix = mix;
            dirtyFrames = 2;
          }
          if (controls.enabled && controls.update()) dirtyFrames = 2;
          camera.updateMatrixWorld();
          if (root) {
            const pose = state.playbackPose?.current ?? state.pose;
            const poseChanged = !samePose(pose, lastPose) || state.angles !== lastAngles || state.reference !== lastReference;
            if (poseChanged || state.profile !== lastProfile) {
              applyPose(root, pose, state.profile, state.angles, state.reference);
              dirtyFrames = 2;
            }
            if (state.dragGroup !== lastDragGroup) {
              if (drag && drag.session.target.group !== state.dragGroup) endDrag();
              if (!drag) refreshCursor();
              lastDragGroup = state.dragGroup;
            }
            if (state.active !== lastActive || state.activeGroup !== lastGroup) {
              dirtyFrames = 2;
              for (const [m, color] of tinted) m.emissive.setHex(color);
              tinted.clear();
              const tint = (node: T.Object3D) => {
                if (!(node instanceof T.Mesh)) return;
                for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
                  if (!(m instanceof T.MeshStandardMaterial) || tinted.has(m)) continue;
                  tinted.set(m, m.emissive.getHex());
                  m.emissive.setHex(state.active ? 0x187479 : 0x22687e);
                }
              };
              if (state.active) mounts.get(state.active)?.body.traverse(tint);
              else if (state.activeGroup) highlightedMeshesForGroup(root, state.activeGroup).forEach(tint);
            }
            if (state.active !== lastActive || state.hardwareOpen !== lastHardwareOpen) {
              highlight.select(state.hardwareOpen && state.active ? mounts.get(state.active)?.body : undefined);
              lastHardwareOpen = state.hardwareOpen;
              dirtyFrames = 2;
            }
            const servo = state.profile.servos.find(
              (s) => s.id === state.active,
            );
            if (state.active !== lastActive || state.profile !== lastProfile) {
              dirtyFrames = 2;
              if (fan) disposeTree(fan.fan);
              fan = undefined;
              if (servo) {
                fan = limitFan(servo);
                mounts.get(servo.id)!.mount.add(fan.fan);
              }
            }
            if (fan && (mixChanged || state.active !== lastActive || state.profile !== lastProfile))
              fan.fade(inspectorMix);
            if (
              fan &&
              servo &&
              (poseChanged ||
                state.profile !== lastProfile ||
                state.active !== lastActive ||
                state.overLimitServoIds !== lastOverLimit)
            ) {
              dirtyFrames = 2;
              const degrees = state.angles?.[endpoint(servo)];
              const reference = state.reference?.dof === servo.dof ? state.reference.value : undefined;
              fan.needle.rotation.z = reference !== undefined ? servoShaftDeltaRad(servo, reference)
                : degrees === undefined ? servoShaftDeltaRad(servo, pose[servo.dof]) : shaftRotationAtAngle(servo, degrees);
              const color = state.overLimitServoIds?.includes(servo.id)
                ? 0xef6f6c
                : 0x8dfff4;
              fan.needle.material.color.setHex(color);
              (
                fan.needle.children[0] as typeof fan.needle
              ).material.color.setHex(color);
            }
            const next = T.MathUtils.clamp(
              reducedMotion.matches ? Number(state.xray) : glass + ((state.xray ? 1 : -1) * (now - lastTime)) / 200,
              0,
              1,
            );
            if (next !== glass) {
              dirtyFrames = 2;
              for (const { mesh, material, original } of shells) {
                mesh.castShadow = next < 0.5 && castsPartShadow(mesh);
                const blending = next > 0 || original.transparent;
                if (material.transparent !== blending) {
                  material.transparent = blending;
                  material.needsUpdate = true;
                }
                material.depthWrite = next > 0 ? false : original.depthWrite;
                material.opacity = T.MathUtils.lerp(
                  original.opacity,
                  0.22,
                  next,
                );
                material.roughness = T.MathUtils.lerp(
                  original.roughness,
                  0.2,
                  next,
                );
              }
              glass = next;
            }
            if (state.routingDraft !== lastRoutingDraft) dirtyFrames = 2;
            lastRoutingDraft = state.routingDraft;
            if ((state.idsVisible || inspectorMix > 0.001) && dirtyFrames > 0)
              projectCallouts(pose);
            lastPose = pose;
            lastAngles = state.angles;
            lastReference = state.reference;
            lastProfile = state.profile;
            lastGroup = state.activeGroup;
            lastActive = state.active;
            lastOverLimit = state.overLimitServoIds;
          }
          lastTime = now;
          if (dirtyFrames > 0) {
            renderer.render(scene, camera);
            dirtyFrames--;
            if (root && !paintedRoot) {
              paintedRoot = true;
              document.documentElement.dataset.modelReady = "yes";
            }
          }
          frame = requestAnimationFrame(draw);
        } catch (e) {
          failed(e);
        }
      }
      frame = requestAnimationFrame(draw);
    } catch (e) {
      failed(e);
    }
    return release;
  }, []);

  const routes = props.routingDraft ?? props.profile;
  const { onSelectServo } = props;
  // Camera and playback frames write to these DOM nodes without reconciling 21 buttons.
  const callouts = useMemo(() => {
    const editable = props.hardwareOpen;
    const Tag = editable ? "button" : "div";
    const invalid = new Set([
      ...conflicts(routes),
      ...(props.overLimitServoIds ?? []),
    ]);
    const boardColor = (s: Servo) =>
      invalid.has(s.id) ? "#ef6f6c" : s.board === 0 ? "#55c4d4" : "#e6a961";
    return (
      <div className="servo-overlay" data-mode={editable ? "hardware" : "studio"} inert={!idsVisible}>
        <svg aria-hidden="true">
          {routes.servos.map((s) => (
            <g
              key={s.id}
              stroke={boardColor(s)}
              fill={boardColor(s)}
              data-active={active === s.id}
              ref={(el) => {
                if (el) leaders.current.set(s.id, el);
                else leaders.current.delete(s.id);
              }}
            >
              <line />
              <circle r={active === s.id ? 4 : 2.5} />
            </g>
          ))}
        </svg>
        {routes.servos.map((s) => (
          <Tag
            key={s.id}
            className="servo-tag"
            data-servo-id={s.id}
            title={s.id + " · B" + s.board + " · " +
              (Number.isFinite(routes.addresses[s.board]) ? "0x" + routes.addresses[s.board].toString(16).toUpperCase() : "Invalid address") +
              " · CH" + s.ch}
            aria-pressed={editable ? active === s.id : undefined}
            data-active={active === s.id}
            style={{ "--board-color": boardColor(s) } as CSSProperties}
            ref={(el: HTMLElement | null) => {
              if (el) tags.current.set(s.id, el);
              else tags.current.delete(s.id);
            }}
            onClick={editable ? () => onSelectServo(s.id) : undefined}
          >
            <i />
            <code>
              B{s.board}·CH{s.ch}
            </code>
            <span>{shortName(s)}</span>
            {showAngles && <output />}
          </Tag>
        ))}
      </div>
    );
  }, [routes, props.overLimitServoIds, props.hardwareOpen, active, idsVisible, showAngles, onSelectServo]);
  return (
    <section className="viewport" ref={viewport} data-calibration-target={props.reference?.target}>
      <div className="viewport-stage">
        <div className="render-host" ref={host} />
        {overlaysMounted && callouts}

        <header className="viewtitle">
          <Box size={17} />
          <strong>{props.reference ? "Reference" : props.hardwareOpen ? "Motors" : "Model"}</strong>
          {props.hardwareOpen && <small>{props.connected ? "Connected" : "Offline"}</small>}
        </header>
        {status && <div className="model-state" role="status"><i className="dot" />{status}</div>}
        {activeGroup && (
          <div className="picked">
            <Focus size={13} />
            {groupNames[activeGroup]}
          </div>
        )}
      </div>
      <div className="view-actions">
        <button onClick={() => resetView.current()}>
          <RotateCcw size={13} /> Reset View
        </button>
        <button aria-pressed={xray} onClick={() => setXray((v) => !v)}>
          X-Ray (X)
        </button>
        <button className="motor-display" aria-pressed={showMotors} disabled={props.hardwareOpen}
          title="Show commanded angles for this pose" onClick={() => setShowMotors(value => !value)}>
          Show Motors
        </button>
      </div>
    </section>
  );
}

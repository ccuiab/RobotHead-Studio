import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Box, ScanFace, RotateCcw, Focus } from "lucide-react";
import { type Pose, type Group, groupNames } from "../shared/model";

export function groupForNode(n: string): Group | undefined {
  if (n === "jaw_group") return "jaw";
  return (
    {
      eye: "gaze",
      lid: "lids",
      brow: "brows",
      lip: "lips",
      cheek: "cheeks",
      tongue: "tongue",
    } as Record<string, Group>
  )[n.split("_")[0]];
}
export function nodeForDof(d: string) {
  const [prefix, a] = d.split("_");
  if (prefix === "gaze") return "eye_L";
  if (prefix === "jaw") return "jaw_group";
  if (prefix === "tongue") return "tongue";
  return prefix + "_" + a.toUpperCase();
}
function applyPose(root: T.Object3D, p: Pose) {
  for (const side of ["L", "R"] as const) {
    const s = side === "L" ? "l" : "r",
      sign = side === "L" ? 1 : -1;
    const eye = root.getObjectByName("eye_" + side)!;
    eye.rotation.set(
      (0.5 - p.gaze_ud) * 0.78,
      (0.5 - p.gaze_lr) * 1.1,
      0,
      "YXZ",
    );
    for (const level of ["T", "B"] as const) {
      const openness =
        p[
          level === "T"
            ? s === "l"
              ? "lid_tl"
              : "lid_tr"
            : s === "l"
              ? "lid_bl"
              : "lid_br"
        ];
      root.getObjectByName("lid_" + level + side)!.rotation.x =
        (level === "T" ? 1 : -1) *
        (0.322 - openness * (level === "T" ? 0.48 : 0.44));
    }
    const brow = root.getObjectByName("brow_" + side)!;
    const h = p[`brow_${s}_head`],
      t = p[`brow_${s}_tail`];
    brow.position.y = brow.userData.base.y + (h + t - 1) * 0.105;
    brow.rotation.z = sign * (t - h) * 0.38;
    for (const level of ["U", "L"] as const) {
      const suffix =
        level === "U" ? (s === "l" ? "ul" : "ur") : s === "l" ? "ll" : "lr";
      const lip = root.getObjectByName("lip_" + level + side)!,
        cheek = root.getObjectByName("cheek_" + level + side)!;
      const lift = p[`lip_${suffix}`] - 0.5,
        corner = p[`cheek_${suffix}`] - 0.5;
      cheek.rotation.z = sign * corner * 0.45;
      cheek.position.y = cheek.userData.base.y + corner * 0.07;
      lip.rotation.set(
        -lift * 0.7,
        sign * corner * 0.25,
        -sign * corner * 0.27,
      );
      lip.position
        .copy(lip.userData.base)
        .add(
          new T.Vector3(sign * corner * 0.115, corner * 0.11, -corner * 0.045),
        );
    }
  }
  root.getObjectByName("jaw_group")!.rotation.x = p.jaw_open * 0.42;
  root.getObjectByName("tongue")!.rotation.x = (0.5 - p.tongue_ud) * 0.56;
}
interface Props {
  pose: Pose;
  highlight: string;
  onPick: (g: Group, name: string) => void;
  onRest: () => void;
}
export default function Viewport(props: Props) {
  const host = useRef<HTMLDivElement>(null),
    live = useRef(props),
    view = useRef<(v: string) => void>(() => {});
  live.current = props;
  const [status, setStatus] = useState("正在载入模型"),
    [direction, setDirection] = useState("透视");
  useEffect(() => {
    const el = host.current!,
      scene = new T.Scene();
    const camera = new T.PerspectiveCamera(32, 1, 0.02, 60);
    const renderer = new T.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0, 0);
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    el.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.minDistance = 2;
    controls.maxDistance = 9;
    controls.maxPolarAngle = Math.PI * 0.89;
    const setView = (v: string) => {
      camera.position.set(
        ...((
          {
            正视: [0, 0.05, 5.35],
            左侧: [5.35, 0.08, 0.1],
            右侧: [-5.35, 0.08, 0.1],
          } as Record<string, [number, number, number]>
        )[v] ?? ([1.42, 0.53, 5.0] as [number, number, number])),
      );
      controls.target.set(0, -0.03, 0);
      controls.update();
      setDirection(v === "重置视角" ? "透视" : v);
    };
    view.current = setView;
    setView("重置视角");
    scene.add(new T.HemisphereLight(0xe2efff, 0x9d9392, 1.0));
    function light(
      color: number,
      intensity: number,
      pos: [number, number, number],
    ) {
      const l = new T.DirectionalLight(color, intensity);
      l.position.set(...pos);
      scene.add(l);
    }
    light(0xfff5e4, 2.2, [3, 4, 4]);
    light(0xc2dfff, 0.95, [-3, 1, 2]);
    light(0xcbdcff, 1.9, [1, 3, -3]);
    const grid = new T.GridHelper(12, 60, 0x46525d, 0x35404a);
    grid.position.y = -1.23;
    (grid.material as T.Material).transparent = true;
    (grid.material as T.Material).opacity = 0.35;
    scene.add(grid);
    let root: T.Object3D | undefined,
      disposed = false,
      frame = 0,
      lastPose: Pose | undefined,
      lastHighlight: string | undefined;
    const owned: T.Material[] = [];
    new GLTFLoader().load(
      "./models/robot_head.glb",
      (g) => {
        if (disposed) return;
        root = g.scene;
        scene.add(root);
        root.traverse((o) => {
          o.userData.base = o.position.clone();
          if (o instanceof T.Mesh) {
            o.material = o.material.clone();
            owned.push(o.material);
          }
        });
        setStatus("模型就绪");
      },
      undefined,
      (e) => {
        setStatus("模型加载失败");
        console.error(e);
      },
    );
    const resize = new ResizeObserver(() => {
      camera.aspect = el.clientWidth / Math.max(el.clientHeight, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    });
    resize.observe(el);
    const ray = new T.Raycaster();
    let down = [0, 0];
    function start(e: PointerEvent) {
      down = [e.clientX, e.clientY];
    }
    function pick(e: PointerEvent) {
      if (!root || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5)
        return;
      const b = el.getBoundingClientRect();
      ray.setFromCamera(
        new T.Vector2(
          ((e.clientX - b.left) / b.width) * 2 - 1,
          1 - ((e.clientY - b.top) / b.height) * 2,
        ),
        camera,
      );
      let o: T.Object3D | null =
        ray.intersectObject(root, true)[0]?.object ?? null;
      while (o) {
        const g = groupForNode(o.name);
        if (g) {
          live.current.onPick(g, o.name);
          break;
        }
        o = o.parent;
      }
    }
    el.addEventListener("pointerdown", start);
    el.addEventListener("pointerup", pick);
    function draw() {
      frame = requestAnimationFrame(draw);
      if (root) {
        const { pose, highlight } = live.current;
        if (pose !== lastPose) {
          applyPose(root, pose);
          lastPose = pose;
        }
        if (highlight !== lastHighlight) {
          for (const m of owned)
            (m as T.MeshStandardMaterial).emissive.setHex(0);
          if (highlight)
            root.getObjectByName(highlight)?.traverse((o) => {
              if (o instanceof T.Mesh) o.material.emissive.setHex(0x21526a);
            });
          lastHighlight = highlight;
        }
      }
      controls.update();
      renderer.render(scene, camera);
      if (root) document.documentElement.dataset.modelReady = "yes";
    }
    draw();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      controls.dispose();
      el.removeEventListener("pointerdown", start);
      el.removeEventListener("pointerup", pick);
      scene.traverse((o) => {
        if (o instanceof T.Mesh) o.geometry.dispose();
      });
      owned.forEach((m) => m.dispose());
      grid.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return (
    <section className="viewport">
      <div className="render-host" ref={host} />
      <header className="viewtitle">
        <Box size={17} />
        <strong>模型视口</strong>
        <span>{direction}</span>
      </header>
      <div className="model-state">
        <i className={status === "模型就绪" ? "dot green" : "dot"} />
        {status}
      </div>
      {props.highlight && (
        <div className="picked">
          <Focus size={13} />
          {groupNames[groupForNode(props.highlight)!]}
        </div>
      )}
      <div className="view-actions">
        {["正视", "左侧", "右侧", "重置视角"].map((v) => (
          <button key={v} onClick={() => view.current(v)}>
            {v === "重置视角" && <RotateCcw size={13} />} {v}
          </button>
        ))}
        <i />
        <button onClick={props.onRest}>
          <ScanFace size={14} />
          全归中位
        </button>
      </div>
    </section>
  );
}

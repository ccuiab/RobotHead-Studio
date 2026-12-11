"""Convert the Onshape assembly and Bambu print parts into a pivoted glTF."""
from collections import defaultdict
import ctypes
from ctypes.util import find_library
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import xml.etree.ElementTree as ET
import json
import os
import struct

import numpy as np
import trimesh
from scipy.optimize import brentq
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "app/public/models/robot_head.glb"
EXCLUDE = ("Hex socket", "M3 Shoulder", "M4", "Chamfered")
MG90 = "MG90s_servo_FIX v1(Mirror)"
BODY_NAMES = {"SG90": "SG90", MG90: "MG90S", "Component2": "MG996R"}
SHELL = {"FrontPlate", "RearPlate", "FrontVent", "RearVent", "SkullFrame", "FanBracket", "CheekBone"}
BROW_PARTS = {f"Part {i}" for i in (2, 3, 4, 8, 9, 11, 12, 13, 14)}
RAW = BROW_PARTS | {"CheekBone", "TopBase", "JawBase", "Component74", "LidTR", "LidBR",
       "EyeCorePivotHolder", "EyeAdaptor", "LateralFrame", "4xTopLidHorn",
       "2xTopLidLever", "2xBottomLidLever", "VerticalHorn", "VerticalLever",
       "CentralServoHorn", "ULLLinkA", "ULLLinkB", "UpperLeftLip", "LowerLeftLip",
       "JawLink", "Component1", "MG996R v6", "SnapEyemech v20", "Base",
       *(f"Part {i}" for i in (19, 20, 21, *range(27, 44)))}
BUDGET = {
    "FrontPlate": 16000, "FrontVent": 13000, "RearPlate": 15000, "RearVent": 16000,
    "SkullFrame": 24000, "FanBracket": 5500, "Part 1": 9500, "TongueSculpt": 7500,
}
SWATCH = {
    "alloy": ("CCD6DE", .42, .28), "frame": ("465159", .31, .52),
    "link": ("78848B", .45, .4), "lid": ("778F9B", .48, .35),
    "brow": ("566C76", .48, .34), "lip": ("9A746E", .28, .43),
    "teeth": ("FFF0D2", .03, .37), "gum": ("AD7878", .05, .55),
    "tongue": ("DD8F90", .03, .46), "white": ("F6F7F4", .07, .12),
    "iris": ("12ACD7", .22, .12), "pupil": ("101E29", .05, .12),
    "sg90_body": ("2374D8", .14, .28), "sg90_shaft": ("F1F4F8", .05, .25),
    "mg90s_body": ("2C3744", .24, .38), "mg996r_body": ("20262E", .22, .42),
    "servo_shaft_metal": ("D4AF6A", .85, .22), "servo_horn": ("9FB4C4", .52, .30),
    "wire_orange": ("FF6A33", .03, .5), "wire_red": ("FF1008", .03, .5),
    "wire_brown": ("974C16", .03, .5), "wire_grey": ("B4B4B4", .06, .44),
}
WIRE = {"1.000000_0.415686": "wire_orange", "1.000000_0.058824": "wire_red",
        "0.592157_0.298039": "wire_brown", "0.705882_0.705882": "wire_grey"}
AXES = {"+X": np.array([1, 0, 0]), "-X": np.array([-1, 0, 0]), "+Z": np.array([0, 0, 1])}
# Right-handed Onshape mm to renderer coordinates. All pivot nodes keep CAD/world-aligned axes.
BASIS = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]])
MIRROR = np.array([-1, 1, 1])


@dataclass(frozen=True)
class Mount:
    model: str
    body: tuple
    axis: str
    horn: str
    horn_center: tuple
    note: str
    frame: str = "skull_static"
    mirror_body: bool = False


# Bounding-box landmarks in CAD mm identify repeated group names without relying on OBJ order.
MOUNTS = {
    "lid_tl": Mount("SG90", (43.2,-23.4,-5.3), "+X", "4xTopLidHorn", (54.8,-23.4,10.7), "左上眼睑轴朝左，闭合端避开眼球。"),
    "lid_bl": Mount("SG90", (43.3,1.8,.2), "+X", "4xTopLidHorn", (54.8,6.6,-10.7), "左下眼睑轴朝左，抬升端避开上睑。"),
    "lid_tr": Mount("SG90", (-42.9,-23.5,-5.2), "-X", "4xTopLidHorn", (-54.8,-23.4,10.7), "右上眼睑轴朝右，闭合端避开眼球。"),
    "lid_br": Mount("SG90", (-43,1.9,.1), "-X", "4xTopLidHorn", (-54.8,6.6,-10.7), "右下眼睑轴朝右，抬升端避开上睑。"),
    "gaze_ud": Mount("SG90", (-1,-23.4,-4.4), "-X", "VerticalHorn", (-12.7,-23.4,8.7), "俯仰轴朝右，行程两端避免眼球连杆顶死。"),
    "gaze_lr": Mount("SG90", (0,-63.4,-1.8), "+Z", "CentralServoHorn", (0,-61,10.6), "水平扫视轴朝上，左右端避开眼眶。", "eye_pitch_yoke"),
    "brow_l_head": Mount("MG90S", (-29.1,-57.3,44.5), "-X", "Part 3", (14.8,-61.8,50.8), "左眉头轴朝内，抬眉端避免连杆顶死。", mirror_body=True),
    "brow_r_head": Mount("MG90S", (-29.1,-57.3,44.5), "+X", "Part 3", (-12.9,-63.2,49.6), "右眉头轴朝内，抬眉端避免连杆顶死。"),
    "brow_l_tail": Mount("MG90S", (-48,-22,44.7), "+X", "Part 3", (64.5,-28,50.2), "左眉尾轴朝外，下降端避开眼睑。", mirror_body=True),
    "brow_r_tail": Mount("MG90S", (-48,-22,44.7), "-X", "Part 3", (-64.2,-28,50.2), "右眉尾轴朝外，下降端避开眼睑。"),
    "JL": Mount("MG996R", (23,-4.1,-50.2), "+X", "Component1", (49,-2.4,-40.7), "左下颌轴朝外，开合端与右轴配合限位。"),
    "JR": Mount("MG996R", (-23,-4.1,-50.2), "-X", "Component1", (49,-2.4,-40.7), "右下颌轴朝外，开合端与左轴配合限位。"),
    "lip_ul": Mount("MG90S", (17.9,-47.5,-34.5), "+X", "ULLLinkA", (34,-59.4,-36.1), "左上唇轴朝外，下降端避开上齿。"),
    "lip_ur": Mount("MG90S", (-18.4,-47.5,-34.5), "-X", "Part 35", (-35,-59.4,-36.1), "右上唇轴朝外，下降端避开上齿。"),
    "lip_ll": Mount("MG90S", (18.3,-38.4,-96.9), "+X", "Part 27", (34.3,-50,-95.3), "左下唇轴随下颌朝外，抬升端避开下齿。", "jaw_group"),
    "lip_lr": Mount("MG90S", (-18.1,-38.4,-96.9), "-X", "Part 38", (-35.4,-49.5,-95.5), "右下唇轴随下颌朝外，抬升端避开下齿。", "jaw_group"),
    "cheek_ul": Mount("MG90S", (28,-19.3,-39.2), "+X", "Part 31", (44.3,-25.6,-39.5), "左上嘴角轴朝外，回收端避开颊骨。"),
    "cheek_ur": Mount("MG90S", (-28,-19.3,-39.2), "-X", "Part 42", (-44.3,-25.6,-39.5), "右上嘴角轴朝外，回收端避开颊骨。"),
    "cheek_ll": Mount("MG90S", (25.4,-24.2,-66.8), "+X", "Part 32", (41.7,-30.2,-67.9), "左下嘴角轴固定朝外，摆动端避开下颌。"),
    "cheek_lr": Mount("MG90S", (-25.7,-24.2,-66.8), "-X", "Part 43", (-41.7,-30.3,-67.8), "右下嘴角轴固定朝外，摆动端避开下颌。"),
    "tongue_ud": Mount("MG90S", (1.4,-11.8,-88), "-X", "Part 20", (-12.8,-7.7,-86.4), "舌轴随下颌朝右，抬舌端避开上齿。", "jaw_group"),
}


def obj_parts(path):
    # OBJ indices are global, including vertices shared between group boundaries.
    verts, faces, group, material = [], defaultdict(list), "", ""
    with path.open() as src:
        for line in src:
            if line.startswith("g "):
                if faces:
                    yield group, verts, faces
                faces, group = defaultdict(list), line[2:].strip()
            elif line.startswith("v "):
                verts.append(tuple(map(float, line.split()[1:4])))
            elif line.startswith("usemtl "):
                material = line.split()[1]
            elif line.startswith("f "):
                ids = [int(i.split("/")[0]) - 1 for i in line.split()[1:]]
                faces[material].extend(
                    (ids[0], ids[i], ids[i+1]) for i in range(1, len(ids)-1))
        if faces:
            yield group, verts, faces


def print_mesh(archive, name):
    settings = ET.fromstring(archive.read("Metadata/model_settings.config"))
    part = next(p for p in settings.iter("part") if any(
        m.get("key") == "name" and m.get("value") == name for m in p.findall("metadata")))
    meta = {m.get("key"): m.get("value") for m in part.findall("metadata")}
    doc = ET.fromstring(archive.read("3D/3dmodel.model"))
    comp = next(c for c in doc.findall(".//{*}component") if c.get("objectid") == part.get("id"))
    path = next(v for k, v in comp.attrib.items() if k.endswith("}path"))
    model = ET.fromstring(archive.read(path.lstrip("/")))
    mesh = next(o for o in model.findall(".//{*}object") if o.get("id") == part.get("id"))
    coords = [[float(v.get(k)) for k in "xyz"] for v in mesh.findall(".//{*}vertex")]
    faces = [[int(v.get(k)) for k in ("v1","v2","v3")] for v in mesh.findall(".//{*}triangle")]
    offset = [float(meta.get("source_offset_"+k, 0)) for k in "xyz"]
    return trimesh.Trimesh(np.array(coords) + offset, faces, process=False)


def classify(name, center, material):
    x, y, z = center
    side = "L" if x > 0 else "R"
    if name == "Component74":
        color = "pupil" if material.startswith("0.000") else "iris" if material.startswith("0.956") else "white"
        return "eye_"+side, color
    if name.startswith("Lid"):
        return "lid_"+("T" if z > 0 else "B")+side, "lid"
    if name == "Part 1":
        return ("jaw_group" if z < -72 else "skull_static"), ("teeth" if -81 < z < -62 else "gum")
    if name in ("JawBase","JawLink","Part 33"):
        return "jaw_group","frame"
    return "skull_static", ("alloy" if name in ("FrontPlate","RearPlate","FrontVent","RearVent") else
                            "frame" if name in ("SkullFrame","CheekBone","Base","TopBase") else "link")


def as_mesh(vertices, faces):
    indices, local = np.unique(faces, return_inverse=True)
    return trimesh.Trimesh(vertices[indices], local.reshape(-1, 3), process=False)


@cache
def mesh_simplifier():
    library = os.environ.get("MESHOPTIMIZER_LIBRARY") or find_library("meshoptimizer")
    if not library:
        bundled = Path("/Applications/Blender.app/Contents/Resources/lib/libmeshoptimizer.dylib")
        if bundled.is_file():
            library = str(bundled)
    guidance = ("Set MESHOPTIMIZER_LIBRARY to a meshoptimizer shared library built for "
                "this Python architecture and exporting meshopt_simplify.")
    if not library:
        raise RuntimeError("meshoptimizer was not found. " + guidance)
    try:
        simplify_indices = ctypes.CDLL(library).meshopt_simplify
    except (OSError, AttributeError) as exc:
        raise RuntimeError(f"Cannot use meshoptimizer library {library!r}. {guidance}") from exc
    indices = np.ctypeslib.ndpointer(np.uint32, flags="C_CONTIGUOUS")
    positions = np.ctypeslib.ndpointer(np.float32, flags="C_CONTIGUOUS")
    size = ctypes.c_size_t
    simplify_indices.argtypes = [indices, indices, size, positions, size, size, size,
                                 ctypes.c_float, ctypes.c_uint, ctypes.POINTER(ctypes.c_float)]
    simplify_indices.restype = size
    return simplify_indices


def simplify(mesh, budget, *, preserve_border=False):
    """Uniform QEM, selecting source vertices and preserving all three axes."""
    if len(mesh.faces) <= budget:
        return mesh
    # OBJ normal seams are duplicate positions, not geometric boundaries.
    vertices, remap = np.unique(mesh.vertices, axis=0, return_inverse=True)
    faces = np.ascontiguousarray(remap[mesh.faces], dtype=np.uint32)
    center = mesh.bounds.mean(axis=0)
    fn = mesh_simplifier()
    points = np.ascontiguousarray(vertices - center, dtype=np.float32)
    result = np.empty(faces.size, dtype=np.uint32)
    count = fn(result, faces, faces.size, points, len(points), points.strides[0],
               3*budget, .01, int(preserve_border), None)
    return as_mesh(vertices, result[:count].reshape(-1, 3))


@dataclass(eq=False)
class Part:
    name: str
    surfaces: dict
    center: np.ndarray


def read_parts():
    parts = []
    for name, verts, materials in obj_parts(next((ROOT / "CAD").glob("Reference Assembly*.obj"))):
        surfaces = {}
        for mat, faces in materials.items():
            ids, local = np.unique(faces, return_inverse=True)
            vertices = np.array([verts[i] for i in ids]) * 1000
            surfaces[mat] = trimesh.Trimesh(vertices, local.reshape(-1, 3), process=False)
        bounds = np.array([m.bounds for m in surfaces.values()])
        center = (bounds[:, 0].min(axis=0) + bounds[:, 1].max(axis=0)) / 2
        parts.append(Part(name, surfaces, center))
    return parts


def locate(parts, name, landmark):
    matches = [p for p in parts if p.name == name and np.linalg.norm(p.center - landmark) < 1]
    if len(matches) != 1:
        raise ValueError(f"Expected one {name} near {landmark} mm, found {len(matches)}")
    return matches[0]


def reflected(mesh, signs=MIRROR):
    return trimesh.Trimesh(mesh.vertices * signs, mesh.faces[:, [0, 2, 1]], process=False)


def cad_tip(mesh, axis):
    projection = mesh.vertices @ axis
    rim = mesh.vertices[np.isclose(projection, projection.max(), rtol=0, atol=.0001)]
    return (rim.min(axis=0) + rim.max(axis=0)) / 2


def body_and_spline(mesh, pivot, axis, model):
    # Split at existing CAD edges. The SG90 has a 4.9 mm diameter insert
    # recessed into the turret; the MG90S has a 3.3 mm high external spline.
    depth = (pivot - mesh.vertices) @ axis
    depths = depth[mesh.faces]
    if model == "SG90":
        radial = mesh.vertices - pivot + np.outer(depth, axis)
        rotating = ((np.linalg.norm(radial, axis=1)[mesh.faces].max(axis=1) < 2.46)
                    & (depths.max(axis=1) < 7.352))
    else:
        rotating = (depths.max(axis=1) <= 3.30015) & (depths.min(axis=1) < 3.29985)
    if not rotating.any() or rotating.all():
        raise ValueError(f"Missing {model} output spline at {pivot}")
    return (as_mesh(mesh.vertices, mesh.faces[~rotating]), as_mesh(mesh.vertices, mesh.faces[rotating]))


def marker(pivot, axis, direction, top, reach):
    # top is the CAD horn's outward face, projected onto the shaft axis in mm.
    base = pivot + axis * top
    pin = trimesh.creation.cylinder(radius=1.6, sections=12, segment=[pivot - axis*.3, base + axis*.45])
    cap = trimesh.creation.cylinder(radius=2.8, sections=16, segment=[base + axis*.45, base + axis*1.55])
    # Alternate the outer radius of the cap to give it machined spline teeth.
    relative = cap.vertices - base
    radial = relative - np.outer(relative @ axis, axis)
    angles = np.arctan2(radial @ np.cross(axis, direction), radial @ direction)
    # Use the cylinder's own first radial vertex as the angular datum.
    datum = angles[np.argmax(np.linalg.norm(radial, axis=1))]
    tooth = np.rint((angles - datum) * 8 / np.pi).astype(int) % 2
    cap.vertices -= radial * (.16 * tooth[:, None])
    transform = np.eye(4)
    transform[:3, :3] = np.column_stack((direction, np.cross(axis, direction), axis))
    transform[:3, 3] = base + direction * (reach / 2) + axis * 1.25
    pointer = trimesh.creation.box(extents=[reach, 1.4, .9], transform=transform)
    return trimesh.util.concatenate([pin, cap, pointer])


def mounting_frame(mesh, pivot, axis):
    # The rear cover is planar. Its area centroid and the off-centre output
    # spline recover the CAD roll, including the canted cheek and lip mounts.
    heights = mesh.vertices @ axis
    back = np.isclose(heights, heights.min(), atol=.0001, rtol=0)
    rear = mesh.triangles[back[mesh.faces].all(axis=1)]
    weights = np.linalg.norm(np.cross(rear[:,1] - rear[:,0], rear[:,2] - rear[:,0]), axis=1)
    along = pivot - np.average(rear.mean(axis=1), axis=0, weights=weights)
    along -= axis * (along @ axis)
    along /= np.linalg.norm(along)
    return np.column_stack((axis, along, np.cross(axis, along)))


class MicroMeshes:
    """Instance congruent CAD surfaces; different case variants retain their own mesh."""

    def __init__(self):
        self.samples = defaultdict(list)
        self.geometry = {}
        self.instances = []

    def register(self, name, color, mesh, frame, tip, budget=None):
        points = (mesh.vertices - tip) @ frame
        tree = cKDTree(points)
        # Onshape sometimes tessellates the same physical face differently
        # after rigid placement. Check both point sets in shaft-local mm.
        for key, other in self.samples[color, name]:
            if (tree.query(other.data)[0].max() < .065 and
                    other.query(points)[0].max() < .065):
                return key
        key = f"{name}_{len(self.samples[color, name])}"
        self.samples[color, name].append((key, tree))
        local = trimesh.Trimesh(points, mesh.faces, process=False)
        if budget is not None:
            local = simplify(local, budget, preserve_border=True)
        self.geometry[key] = (color, local)
        return key

    def place(self, key, parent, pivot, frame, mirror):
        if mirror:
            # Reflect in assembly X, then restore a right-handed node frame by
            # baking the remaining reflection (and winding reversal) into mesh Z.
            frame = MIRROR[:, None] * frame * [1, 1, -1]
            twin = key + "_mirrored"
            if twin not in self.geometry:
                color, mesh = self.geometry[key]
                self.geometry[twin] = (color, reflected(mesh, [1, 1, -1]))
            key = twin
        self.instances.append((key, parent, pivot, frame))

    def add_to_scene(self, scene, centers):
        for key, (color, mesh) in self.geometry.items():
            mesh.vertices *= .01
            scene.geometry[key] = shaded(mesh, color)
        for key, parent, pivot, frame in self.instances:
            transform = np.eye(4)
            transform[:3, :3] = BASIS @ frame
            transform[:3, 3] = BASIS @ (pivot - centers[parent][1]) * .01
            scene.graph.update(frame_from=parent, frame_to=f"{key}_{parent}",
                               geometry=key, matrix=transform)


def prepare_body(body, model, source_axis, micro):
    static, moving, instances = [], [], []
    for material, mesh in body.surfaces.items():
        if material.startswith(("0.301961", "0.231373")):
            tip = cad_tip(mesh, source_axis)
            if model == "MG996R":
                static.append(("Component2", "mg996r_body", simplify(mesh, 2700)))
            else:
                case, spline = body_and_spline(mesh, tip, source_axis, model)
                frame = mounting_frame(mesh, tip, source_axis)
                case_key = micro.register(model+"_case", model.lower()+"_body",
                                          case, frame, tip, 2400)
                color = "sg90_shaft" if model == "SG90" else "servo_shaft_metal"
                gear_key = micro.register(model+"_spline", color, spline, frame, tip)
                instances = [(case_key, False, frame), (gear_key, True, frame)]
        elif model == "SG90" and material.startswith("1.000000"):
            moving.append(("CAD_pin", "sg90_shaft", mesh))
        else:
            color = WIRE["_".join(material.split("_")[:2])]
            static.append((color, color, mesh))
    return tip, static, moving, instances


def add_servo_bodies(parts, centers, pieces):
    consumed, horns = set(), {}
    body_names = {model: name for name, model in BODY_NAMES.items()}
    cache = {}
    micro = MicroMeshes()
    for sid, mount in MOUNTS.items():
        parent, shaft = f"servo_{sid}", f"servo_shaft_{sid}"
        body = locate(parts, body_names[mount.model], mount.body)
        horn = locate(parts, mount.horn, mount.horn_center)
        consumed.update([body, horn])
        axis = AXES[mount.axis]
        source_axis = axis * MIRROR if mount.mirror_body else axis
        model = mount.model
        if sid in ("gaze_lr", "gaze_ud"):
            # Register the entire servo, including the case and spline. The
            # two gaze drives are parallelograms with equal input/output arms.
            case = next(m for mat, m in body.surfaces.items() if mat.startswith("0.231373"))
            if sid == "gaze_lr":
                mount_axis = bore(horn, [0, -68.7], 1.3, axis=2)
            else:
                pitch = bore(parts[39], [-68.7, 0], 3.15)
                a = bore(parts[56], [-23.4, 17.05], 3.15)
                b = bore(parts[56], [-68.7, 17], 3.15)
                mount_axis = pitch + a - b
                centers["eye_pitch_yoke"] = ("assembly", pitch)
            shift = mount_axis - cad_tip(case, axis)
            shift -= axis * (shift @ axis)
            for mesh in body.surfaces.values():
                mesh.vertices += shift
            body.center += shift
        if body not in cache:
            cache[body] = prepare_body(body, model, source_axis, micro)
        tip, static, moving, instances = cache[body]
        pivot = tip * MIRROR if mount.mirror_body else tip
        centers[parent] = (mount.frame, body.center * MIRROR if mount.mirror_body else body.center)
        for key, rotates, frame in instances:
            micro.place(key, shaft if rotates else parent, pivot, frame, mount.mirror_body)
        for group, surfaces in ((parent, static), (shaft, moving)):
            for name, color, mesh in surfaces:
                pieces.append((name, group, color, reflected(mesh) if mount.mirror_body else mesh))
        if model == "MG996R":
            hub = locate(parts, "MG996R v6", (45.6,-2.4,-40.7))
            consumed.add(hub)
            hub_mesh = next(iter(hub.surfaces.values()))
            if sid == "JR":
                hub_mesh = reflected(hub_mesh)
            pivot = cad_tip(hub_mesh, axis)
            pieces.append((hub.name, shaft, "servo_shaft_metal", hub_mesh))
        centers[shaft] = (parent, pivot)
        horns[sid] = horn
    if any(p.name in BODY_NAMES and p not in consumed for p in parts):
        raise ValueError("Unassigned CAD servo body")
    return consumed, micro, horns


def add_horns(horns, centers, pieces, extras, pointers):
    for sid, horn in horns.items():
        mount = MOUNTS[sid]
        model, axis = mount.model, AXES[mount.axis]
        shaft = "servo_shaft_" + sid
        parent, pivot = centers[shaft]
        horn_mesh = next(iter(horn.surfaces.values()))
        if sid == "JR":
            horn_mesh = reflected(horn_mesh)
        target = pointers[sid]
        direction = target - pivot
        direction -= axis * (direction @ axis)
        direction /= np.linalg.norm(direction)
        assert horn.name in RAW
        pieces.append((horn.name, shaft, "servo_horn", horn_mesh))
        end = max(0, ((horn_mesh.vertices - pivot) @ axis).max())
        pieces.append(("ShaftMarker", shaft, "servo_shaft_metal",
                       marker(pivot, axis, direction, end, 8 if model == "MG996R" else 6)))
        metadata = dict(servoId=sid, modelType=model, parentFrame=mount.frame, cadAxis=mount.axis,
                        axis=(BASIS @ axis).tolist(), hornDir=(BASIS @ direction).tolist(), mountNote=mount.note)
        extras[parent] = extras[shaft] = metadata


def bore(part, landmark, radius, *, x_sign=None, axis=0):
    """Fit the circular rim in the unsimplified OBJ. The landmark selects a bore;
    neither the landmark nor the nominal drill diameter supplies its center."""
    vertices = np.vstack([mesh.vertices for mesh in part.surfaces.values()])
    if x_sign is not None:
        vertices = vertices[vertices[:,0]*x_sign > 0]
    vertices = np.roll(vertices, -axis, axis=1)
    center = np.array(landmark)
    for tolerance in (.09, .012):
        ring = vertices[np.abs(np.linalg.norm(vertices[:, 1:] - center, axis=1) - radius) < tolerance]
        if len(ring) < 20:
            raise ValueError(f"Missing {radius} mm radius bore on {part.name} near {landmark}")
        offsets = ring[:, 1:] - center
        design = np.column_stack((2 * offsets, np.ones(len(ring))))
        shift = np.linalg.lstsq(design, (offsets**2).sum(axis=1), rcond=None)[0]
        center = center + shift[:2]
    result = np.r_[np.mean([ring[:, 0].min(), ring[:, 0].max()]), center]
    return np.roll(result, axis)


def yaw_journal(mesh, xy, radius):
    """Center and axial width of the two complete rims, excluding snap-lip facets."""
    xy = np.asarray(xy)
    v = mesh.vertices
    ring = v[np.abs(np.linalg.norm(v[:, :2] - xy, axis=1) - radius) < .003]
    levels, counts = np.unique(ring[:, 2].round(3), return_counts=True)
    levels = levels[counts >= 40]
    if len(levels) != 2:
        raise ValueError(f"Expected two {radius} mm journal rims near {xy}")
    rim = ring[np.isin(ring[:, 2].round(3), levels), :2] - xy
    center = np.linalg.lstsq(np.column_stack((2*rim, np.ones(len(rim)))),
                             (rim**2).sum(axis=1), rcond=None)[0][:2]
    return np.r_[xy + center, levels.mean()], levels[1] - levels[0]


def seat_lateral_frame(frame, center_pin, eye_pin):
    # The middle journal faces down and is 2.6 mm above the outer journals.
    # The stepped web extends toward CAD +Y, clear of the pitch yoke.
    shifts = []
    for x, pin in ((0, center_pin), (-37.5, eye_pin), (37.5, eye_pin*MIRROR)):
        center, width = yaw_journal(frame, np.array([x, -4.5]), 3.15)
        assert abs(width - 2.7) < .001
        shifts.append(pin - center)
    shift = np.mean(shifts, axis=0)
    if np.max(np.linalg.norm(shifts - shift, axis=1)) > .001:
        raise ValueError("The three LateralFrame bores cannot seat as one rigid part")
    frame.vertices += shift


def swing_x(points, pivot, angle):
    c, s = np.cos(angle), np.sin(angle)
    return (points - pivot) @ np.array([[1, 0, 0], [0, c, s], [0, -s, c]]) + pivot


def planar_angle(v, w):
    return np.arctan2(v[1]*w[2] - v[2]*w[1], v[1:] @ w[1:])


def swing_to_pin(pivot, pin, target, length):
    """Crank rotation that closes a rod of the given length on the CAD branch."""
    arm, line = pin - pivot, target - pivot
    r, d = np.linalg.norm(arm[1:]), np.linalg.norm(line[1:])
    separation = np.arccos((r*r + d*d - length*length) / (2*r*d))
    toward = planar_angle(arm, line)
    return toward - np.copysign(separation, toward)


def seat_four_bar(horn, rod, rocker, shaft, ground, hub, pin, a, b, rim=None, opening=0):
    # Seat the raw crank as a rigid body. Clock lids from the horizontal
    # closed seam; lower lips use the original rocker as their neutral datum.
    shift = shaft - hub
    shift[0] = 0
    start = pin + shift
    rim_angle = 0 if rim is None else np.arctan2(rim[2] - ground[2], ground[1] - rim[1])
    length = np.linalg.norm((b - a)[1:])
    crank = swing_to_pin(shaft, start, swing_x(b, ground, rim_angle), length) + opening
    new_a = swing_x(start, shaft, crank)
    new_a[0] = a[0]
    rock = swing_to_pin(ground, b, new_a, length)
    new_b = swing_x(b, ground, rock)
    rod_angle = planar_angle(b - a, new_b - new_a)
    for mesh in horn.surfaces.values():
        mesh.vertices = swing_x(mesh.vertices + shift, shaft, crank)
    for part, pivot, angle, shift in ((rocker, ground, rock, 0), (rod, a, rod_angle, new_a - a)):
        for mesh in part.surfaces.values():
            mesh.vertices = swing_x(mesh.vertices, pivot, angle) + shift
    return new_a, new_b, None if rim is None else swing_x(rim, ground, rock)


def brow_seat(part, seed, normal):
    """Fastener center at the mating (sculpted) end of a 3.5 mm through-hole."""
    vertices = next(iter(part.surfaces.values())).vertices
    normal = np.asarray(normal) / np.linalg.norm(normal)
    rel = vertices - seed
    depth = rel @ normal
    radius = np.linalg.norm(rel - np.outer(depth, normal), axis=1)
    rim = vertices[(abs(depth) < .015) & (abs(radius - 1.75) < .015)]
    if len(rim) < 50:
        raise ValueError(f"Missing brow fastener ring on {part.name}")
    mean = rim.mean(axis=0)
    _, _, basis = np.linalg.svd(rim - mean, full_matrices=False)
    uv = (rim - mean) @ basis[:2].T
    shift = np.linalg.lstsq(np.column_stack((2*uv, np.ones(len(uv)))),
                            (uv**2).sum(axis=1), rcond=None)[0][:2]
    center = mean + shift @ basis[:2]
    normal = basis[2]
    rel = vertices - center
    depth = rel @ normal
    radius = np.linalg.norm(rel - np.outer(depth, normal), axis=1)
    far = depth[(abs(radius - 1.75) < .002) & (abs(depth) > .5) & (abs(depth) < 4)]
    if len(far) < 40:
        raise ValueError(f"Missing mating end of bore on {part.name}")
    return center + np.median(far) * normal


def seat_brow_bar(parts, bar, carriers, joints, seats, sign):
    # At each carrier the two inboard pin centers define a line. A small
    # opposing tilt about those lines seats the rigid brow at both fasteners.
    pivots = np.array([f["a"] for f in joints])
    axes = np.array([f["b"] - f["a"] for f in joints])
    axes[:, 0] = 0  # both centers on the carrier's own X station
    axes /= np.linalg.norm(axes, axis=1)[:, None]
    axes[1] *= -1
    original = np.array([
        brow_seat(parts[bar], [sign*24.850, -92.691, 36.426], [sign*.230, -.972, -.046]),
        brow_seat(parts[bar], [sign*68.132, -54.989, 23.846], [sign*.983, -.159, -.097]),
    ])
    chord = original[1] - original[0]
    def gap(angle):
        points = pivots + Rotation.from_rotvec(angle*axes).apply(seats - pivots)
        return np.linalg.norm(points[1] - points[0]) - np.linalg.norm(chord)
    tilt = brentq(gap, -.25, .25)
    rotations = Rotation.from_rotvec(tilt*axes)
    targets = pivots + rotations.apply(seats - pivots)
    for i, carrier in enumerate(carriers):
        for mesh in parts[carrier].surfaces.values():
            mesh.vertices = rotations[i].apply(mesh.vertices - pivots[i]) + pivots[i]
    turn, _ = Rotation.align_vectors(targets[1] - targets[0], chord)
    for mesh in parts[bar].surfaces.values():
        mesh.vertices = turn.apply(mesh.vertices - original.mean(axis=0)) + targets.mean(axis=0)
    return targets


def register_rig(parts, centers):
    # OBJ group numbers refer to the original Reference Assembly, including bolts.
    groups, four, five, brows, pointers = {}, {}, {}, {}, {}
    def assign(index, name, group, color):
        if parts[index].name != name:
            raise ValueError(f"Expected {name} at OBJ group {index}, found {parts[index].name}")
        groups[index] = (group, color)

    def shaft(sid):
        return centers["servo_shaft_" + sid][1]

    def four_bar(sid, rocker, coupler, ground, a, b):
        frame = MOUNTS[sid].frame
        centers[rocker] = (frame, ground)
        centers[coupler] = (frame, a)
        four[sid] = dict(os=shaft(sid), oe=ground, a=a, b=b, rocker=rocker, coupler=coupler)
        pointers[sid] = a

    def bolt(i, size):
        if not parts[i].name.startswith(size + " Shoulder"):
            raise ValueError(f"Expected {size} shoulder bolt at OBJ group {i}")
        return parts[i].center

    eyes = {}
    profile = json.loads((ROOT / "app/shared/hardware_profile.json").read_text())
    spans = {s["id"]: s["max"] - s["min"] for s in profile["servos"]}
    for side, eye_i in (("L", 46), ("R", 53)):
        white = next(m for mat, m in parts[eye_i].surfaces.items()
                     if not mat.startswith(("0.000", "0.956")))
        lo, hi = white.bounds
        eye = (lo + hi) / 2
        # The eye is truncated behind the iris. Fit the spherical part of the
        # white shell; its bounding-box midpoint is displaced toward the face.
        eye[1] = bore(parts[50 if side == "L" else 58], [-68.7,0], 3.15)[1]
        radius = (hi[2]-lo[2])/2
        surface = white.vertices[np.abs(np.linalg.norm(white.vertices-eye,axis=1)-radius)<.1]
        design = np.column_stack((surface*2,np.ones(len(surface))))
        eye = np.linalg.lstsq(design,(surface**2).sum(axis=1),rcond=None)[0][:3]
        # Register the hinge to the requested 20.1-degree closed-rim datum.
        # The difference from the fitted sphere center is about 0.1 mm.
        lid_vertices = next(iter(parts[50 if side=="L" else 58].surfaces.values())).vertices
        midline = lid_vertices[abs(lid_vertices[:,0]-eye[0])<.01]
        edge = midline[midline[:,1].argmin()]
        eye[1] = round(edge[1]+(edge[2]-eye[2])/np.tan(np.radians(20.1)),1)
        eyes[side] = eye
        centers["eye_" + side] = ("eye_pitch_yoke", eye)
        for level in ("T", "B"):
            top = level == "T"
            sid = "lid_" + (level + side).lower()
            rod = (60 if top else 32) if side == "R" else (57 if top else 42)
            lid = (58 if top else 38) if side == "R" else (50 if top else 48)
            horn = (31 if top else 29) if side == "R" else (30 if top else 28)
            dz = 1 if top else -1
            rear_y = -23.4 if top else 6.6
            a = bore(parts[rod], [rear_y, dz * 17.05], 3.15)
            b = bore(parts[rod], [-66.075, dz * 17.035], 2.75)
            hub = bore(parts[horn], [rear_y, dz * 4], 1.3)
            pin = bore(parts[horn], [rear_y, dz * 17.05], 3)
            rocker, coupler = "lid_" + level + side, "link_" + sid
            assign(rod, "2xTopLidLever" if top else "2xBottomLidLever", coupler, "link")
            # Leading edge at the sagittal midline, before simplification.
            v = next(iter(parts[lid].surfaces.values())).vertices
            midline = v[(abs(v[:, 0] - eye[0]) < .01) & (v[:, 1] < eye[1])]
            rim = midline[np.argmin(dz * np.arctan2(midline[:, 2] - eye[2], eye[1] - midline[:, 1]))]
            a, b, rim = seat_four_bar(parts[horn], parts[rod], parts[lid], shaft(sid), eye,
                                      hub, pin, a, b, rim, np.radians(-dz * .8 * spans[sid]))
            four_bar(sid, rocker, coupler, eye, a, b)
            four[sid]["rim"] = rim
    pitch = centers["eye_pitch_yoke"][1]
    a = bore(parts[56], [-23.4, 17.05], 3.15)
    b = bore(parts[56], [-68.7, 17], 3.15)
    shift = shaft("gaze_ud") - bore(parts[47], [-23.4, 0], 1.3)
    shift[0] = 0
    for mesh in parts[47].surfaces.values():
        mesh.vertices += shift
    four_bar("gaze_ud", "eye_pitch_yoke", "link_gaze_ud", pitch, a, b)
    centers["eye_pitch_yoke"] = ("assembly", pitch)
    assign(39, "EyeCorePivotHolder", "eye_pitch_yoke", "link")
    assign(41, "EyeAdaptor", "eye_pitch_yoke", "link")
    assign(62, "EyeAdaptor", "eye_R", "link")
    assign(56, "VerticalLever", "link_gaze_ud", "link")

    carrier_rims = {
        12: ([25.254,-87.012,36.534], [.249,-.967,-.048]),
        68: ([-23.938,-88.836,36.609], [-.230,-.972,-.046]),
        4: ([65.534,-54.000,25.310], [.986,-.136,-.096]),
        76: ([-65.373,-54.538,24.965], [-.983,-.160,-.096]),
    }
    seats = {}
    for sid, horn, rocker_i, carrier_i, hub_yz, pin_yz, upper_yz, front_yz in (
        ("brow_l_head",65,73,12,(-55.95,52.10),(-67.64,49.41),(-57.25,65.75),(-69.24,65.28)),
        ("brow_r_head",72,74,68,(-57.25,49.75),(-69.25,49.42),(-57.25,65.75),(-69.25,65.42)),
        ("brow_l_tail",67,70,4,(-22.05,49.72),(-34.02,50.59),(-22.25,65.75),(-34.20,66.82)),
        ("brow_r_tail",78,71,76,(-22,49.92),(-33.98,50.58),(-22.25,65.75),(-34.22,66.57)),
    ):
        # Seat the misplaced crank and carrier as rigid pieces. All four nominal
        # lever arms are 12 mm and both carrier holes are 16 mm apart.
        hub = bore(parts[horn], hub_yz, 1.5)
        end = bore(parts[horn], pin_yz, 2.15)
        u = bore(parts[rocker_i], upper_yz, 2.6)
        b = bore(parts[rocker_i], front_yz, 2.15)
        carrier_yz = (-34.09,50.14) if carrier_i == 76 else pin_yz
        first = bore(parts[carrier_i], carrier_yz, 1.7)
        upper_seed = (-33.99,66.14) if carrier_i == 76 else (carrier_yz[0], carrier_yz[1]+16)
        second = bore(parts[carrier_i], upper_seed, 1.7)
        # Keep the machined upper ground pivot as close to the bracket as possible.
        offset = second - first
        desired_u = shaft(sid) + offset
        shift = np.r_[0, (desired_u-u)[1:]]
        for mesh in parts[rocker_i].surfaces.values():
            mesh.vertices += shift
        u, b = u + shift, b + shift
        a = b - offset
        a[0] = first[0]
        direction = b[1:] - u[1:]
        start = end[1:] - hub[1:]
        angle = np.arctan2(direction[1],direction[0]) - np.arctan2(start[1],start[0])
        rot = np.array([[np.cos(angle),-np.sin(angle)], [np.sin(angle),np.cos(angle)]])
        for mesh in parts[horn].surfaces.values():
            mesh.vertices[:, 1:] = (mesh.vertices[:, 1:] - hub[1:]) @ rot.T + shaft(sid)[1:]
        move = a - first
        seats[carrier_i] = brow_seat(parts[carrier_i], *carrier_rims[carrier_i]) + move
        for mesh in parts[carrier_i].surfaces.values():
            mesh.vertices += move
        rocker, carrier = "link_"+sid, "carrier_"+sid
        assign(rocker_i, "Part 2", rocker, "link")
        assign(carrier_i, {4:"Part 13",12:"Part 12",68:"Part 8",76:"Part 9"}[carrier_i], carrier, "brow")
        four_bar(sid, rocker, carrier, u, a, b)

    for side, bar, inner, outer, sign in (("L",69,12,4,1), ("R",66,68,76,-1)):
        joints = [four[f"brow_{side.lower()}_{end}"] for end in ("head", "tail")]
        points = seat_brow_bar(parts, bar, (inner, outer), joints, np.array([seats[inner], seats[outer]]), sign)
        name = "brow_"+side
        assign(bar, "Part 14" if sign==1 else "Part 11", name, "brow")
        centers[name] = ("skull_static", np.mean(points,axis=0))
        brows[side] = dict(inner=points[0], outer=points[1])

    for suffix, horn, rocker_i, carrier_i, m4, front, rear in (
        ("ul",159,93,105,139,85,104), ("ur",106,146,174,135,152,142),
        ("ll",148,160,138,115,189,99), ("lr",183,177,156,140,186,141),
    ):
        sid = "lip_"+suffix
        rocker, lip = "link_"+sid, "lip_"+suffix.upper()
        a, b, ground = bolt(front,"M3"), bolt(rear,"M3"), bolt(m4,"M4")
        if suffix.startswith("l"):
            seed = (-43.48,-96.82) if suffix=="ll" else (-42.92,-97.04)
            a, b, _ = seat_four_bar(parts[horn], parts[carrier_i], parts[rocker_i], shaft(sid),
                                    ground, bore(parts[horn], seed, 1.5),
                                    bore(parts[horn], a[1:], 2.15), a, b)
        four_bar(sid,rocker,lip,ground,a,b)
        assign(rocker_i, {"ul":"ULLLinkB","ur":"Part 36","ll":"Part 28","lr":"Part 39"}[suffix],rocker,"link")
        assign(carrier_i, {"ul":"UpperLeftLip","ur":"Part 34","ll":"LowerLeftLip","lr":"Part 37"}[suffix],lip,"lip")

    for side, upper, lower, ap, bp, cp in (("L",98,171,158,143,136),("R",181,132,145,180,175)):
        up, low = ("cheek_"+level+side.lower() for level in ("u","l"))
        a, b, c = [bolt(i,"M3") for i in (ap,bp,cp)]
        five[side] = dict(ou=shaft(up), ol=shaft(low), a=a,b=b,c=c)
        for sid, i, pin, part, level in ((up,upper,a,"Part 30" if side=="L" else "Part 41","U"),
                                         (low,lower,b,"Part 29" if side=="L" else "Part 40","L")):
            name = "cheek_"+level+side
            centers[name] = ("skull_static",pin)
            assign(i,part,name,"link")
            pointers[sid] = pin

    a = bore(parts[164],[-2.684,-79.536],2.15)
    b = bore(parts[164],[-50.677,-78.731],2.15)
    four_bar("tongue_ud","link_tongue_rocker","tongue",bore(parts[92],[-60.788,-92.397],2.65),a,b)
    # Both lower-lip seats are coaxial across the raw jaw casting, while the
    # exported right M4 is offset by 0.52 mm. Register the rigid casting to
    # all three bearing seats by least-squares translation in the joint plane.
    base = parts[113]
    offsets = []
    for sid, sign, seed in (("lip_ll",1,[-43.49,-84.87]),
                            ("lip_lr",-1,[-43.49,-84.87]),
                            ("tongue_ud",1,[-60.79,-92.40])):
        seat = bore(base,seed,2.675,x_sign=sign)
        offsets.append(four[sid]["oe"][1:] - seat[1:])
    for mesh in base.surfaces.values():
        mesh.vertices[:,1:] += np.mean(offsets, axis=0)
    assign(92,"Part 19","link_tongue_rocker","link")
    assign(164,"Part 21","tongue","frame")
    centers["jaw_group"] = ("assembly",(shaft("JL")+shaft("JR"))/2)
    horn_pin, center_width = yaw_journal(next(iter(parts[54].surfaces.values())), [0, -53.7], 3)
    yaw_pin, eye_width = yaw_journal(next(iter(parts[62].surfaces.values())), [-37.5, -53.7], 3)
    assert abs(center_width - 3) < .001 and abs(eye_width - 3) < .001
    pointers["gaze_lr"] = horn_pin
    eye_axis = bore(parts[62], [-37.5, -68.7], 3.5, axis=2)
    for side, axis in (("R", eye_axis), ("L", eye_axis*MIRROR)):
        # The vertical yaw axle and transverse lid hinge are independent bores.
        centers["eye_"+side] = ("eye_pitch_yoke", np.r_[axis[:2], eyes[side][2]])
    centers["link_gaze_lr"] = ("eye_pitch_yoke", horn_pin)
    pointers["JL"] = bore(parts[96], [-1.10, -33.52], 1)
    pointers["JR"] = pointers["JL"] * MIRROR
    return groups, four, five, brows, pointers, yaw_pin


def joint_extras(four, five, brows, centers, pointers, yaw_pin):
    origin = centers["assembly"][1]
    def point(v):
        return (BASIS @ (v-origin)*.01).tolist()
    def project(record):
        return {k: point(v) if isinstance(v,np.ndarray) else v for k,v in record.items()}
    def length(a,b):
        return np.linalg.norm((a-b)[1:])*.01
    result = {"four": {}, "five": {}, "brows": {s:project(v) for s,v in brows.items()},
              "jaw": point(centers["jaw_group"][1]),
              "yaw": point(centers["servo_shaft_gaze_lr"][1]),
              "eyes": {s:point(centers["eye_"+s][1]) for s in ("L","R")}}
    # For the direct drives the pointer is also a measured pin. The central
    # yaw horn and both eye adaptors have vertical (CAD Z) pin axes.
    direct = {}
    for sid in ("JL", "JR", "gaze_lr"):
        pivot = centers["servo_shaft_" + sid][1]
        pin = pointers[sid]
        radius = np.linalg.norm((pin-pivot)[:2])*.01 if sid=="gaze_lr" else length(pin,pivot)
        direct[sid] = dict(pivot=point(pivot), pin=point(pin), radius=radius)
    result["direct"] = direct
    result["yawPins"] = {"L": point(yaw_pin*MIRROR), "R": point(yaw_pin)}
    for sid,v in four.items():
        result["four"][sid] = dict(project(v), crankRadius=length(v["os"],v["a"]),
            rockerRadius=length(v["oe"],v["b"]), barLength=length(v["a"],v["b"]))
    for side,v in five.items():
        result["five"][side] = dict(project(v), upperRadius=length(v["ou"],v["a"]),
            lowerRadius=length(v["ol"],v["b"]), upperLength=length(v["a"],v["c"]),
            lowerLength=length(v["b"],v["c"]))
    return result


def shaded(mesh, color):
    mesh = trimesh.graph.smooth_shade(mesh, angle=np.radians(35), facet_minarea=None)
    # The source has coincident corners on a few zero-area triangles. Keep
    # the faces and give their isolated normal splits a valid surface normal.
    normals = mesh.vertex_normals.copy()
    valid = np.linalg.norm(normals, axis=1) > .5
    if not valid.all():
        nearest = cKDTree(mesh.vertices[valid]).query(mesh.vertices[~valid])[1]
        normals[~valid] = normals[valid][nearest]
        mesh.vertex_normals = normals
    # The smoothing component lists are converter diagnostics, not glTF metadata.
    mesh.metadata.clear()
    _, metal, rough = SWATCH[color]
    mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        name=color, metallicFactor=metal, roughnessFactor=rough))
    return mesh


def raw_brow_mount(source, seated, pivot):
    # Store the original triangles in part coordinates and put all seating
    # corrections on the rigid glTF instance. Verify every OBJ vertex first.
    raw, placed = source.vertices, seated.vertices
    rotation, _ = Rotation.align_vectors(placed - placed.mean(axis=0), raw - raw.mean(axis=0))
    offset = placed.mean(axis=0) - rotation.apply(raw.mean(axis=0))
    if not np.array_equal(source.faces, seated.faces) or not np.allclose(
            rotation.apply(raw) + offset, placed, rtol=0, atol=1e-8):
        raise ValueError("Brow mounting distorted the raw CAD mesh")
    center = source.bounds.mean(axis=0)
    matrix = np.eye(4)
    matrix[:3, :3] = BASIS @ rotation.as_matrix() @ BASIS.T
    matrix[:3, 3] = BASIS @ (rotation.apply(center) + offset - pivot) * .01
    source.vertices = (raw - center) @ BASIS.T * .01
    return source, matrix


def build_scene():
    parts, pieces, centers, extras = read_parts(), [], {}, {}
    raw_brows = {id(mesh): mesh.copy() for part in parts if part.name in BROW_PARTS
                 for mesh in part.surfaces.values()}
    # The second left lower lever is floating. The left upper is mis-seated.
    source = parts[60]
    assert parts[55].name == "2xBottomLidLever" and parts[57].name == source.name == "2xTopLidLever"
    parts[57] = Part(source.name, {m:reflected(g) for m,g in source.surfaces.items()}, source.center*MIRROR)
    consumed, micro, horns = add_servo_bodies(parts, centers, pieces)
    groups, four, five, brows, pointers, yaw_pin = register_rig(parts, centers)
    add_horns(horns, centers, pieces, extras, pointers)
    for i,part in enumerate(parts):
        if part in consumed or part.name.startswith(EXCLUDE) or i == 55:
            continue
        for material, mesh in part.surfaces.items():
            group, color = groups.get(i, classify(part.name, part.center, material))
            if part.name not in RAW:
                mesh = simplify(mesh, BUDGET[part.name])
            pieces.append((part.name, group, color, mesh))
            if i in (41,62):
                pieces.append((part.name, "eye_L" if i==62 else group, color, reflected(mesh)))
    with ZipFile(ROOT / "CAD/BambuPrintfile.3mf") as archive:
        frame = print_mesh(archive, "LateralFrame")
        seat_lateral_frame(frame, pointers["gaze_lr"], yaw_pin)
        pieces.append(("LateralFrame", "link_gaze_lr", "link", frame))
        tongue = print_mesh(archive, "Tongue - TongueSculpt.stl")
        pieces.append(("TongueSculpt", "tongue", "tongue", simplify(tongue, BUDGET["TongueSculpt"])))
    bounds = np.array([mesh.bounds for _, _, _, mesh in pieces])
    origin = (bounds[:, 0].min(axis=0) + bounds[:, 1].max(axis=0)) / 2
    centers.update(assembly=(None,origin), skull_static=("assembly",origin))
    extras["assembly"] = {"rigJoints":joint_extras(four,five,brows,centers,pointers,yaw_pin)}
    scene = trimesh.Scene(base_frame="world")
    scene.graph.update(frame_from="world", frame_to="assembly", matrix=np.eye(4))
    for group, (parent, pivot) in centers.items():
        if parent:
            offset = BASIS @ (np.asarray(pivot) - centers[parent][1]) * .01
            scene.graph.update(frame_from=parent, frame_to=group,
                               matrix=trimesh.transformations.translation_matrix(offset))
    for i, (name, group, color, mesh) in enumerate(pieces):
        transform = np.eye(4)
        if name in BROW_PARTS:
            mesh, transform = raw_brow_mount(raw_brows[id(mesh)], mesh, centers[group][1])
        else:
            mesh = mesh.copy()
            mesh.vertices = (mesh.vertices - centers[group][1]) @ BASIS.T * .01
        node = f"{name}_{i}"
        scene.add_geometry(shaded(mesh, color), parent_node_name=group, node_name=node,
                           geom_name=node, transform=transform)
        if name in SHELL:
            extras[node] = {"shell": True}
    micro.add_to_scene(scene, centers)
    return scene, extras


def verify_glb(path, extras):
    data = path.read_bytes()
    magic, version, length, size, tag = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, length, tag) == (b"glTF", 2, len(data), b"JSON") and size % 4 == 0
    tree = json.loads(data[20:20+size])
    nodes = {node["name"]: node for node in tree["nodes"]}
    assert all(nodes[name]["extras"] == metadata for name, metadata in extras.items())
    counts = [sum(tree["accessors"][p["indices"]]["count"] // 3 for p in m["primitives"])
              for m in tree["meshes"]]
    rendered = sum(counts[node["mesh"]] for node in nodes.values() if "mesh" in node)
    stored = sum(counts)
    if not (260_000 <= stored <= 420_000 and rendered <= 460_000 and length <= 16_000_000):
        raise ValueError(f"GLB outside budget: {length} bytes, {stored} mesh / {rendered} instanced triangles")
    return length, stored, rendered


def convert():
    scene, extras = build_scene()

    def finalize(tree):
        for node in tree["nodes"]:
            if node["name"] in extras:
                node["extras"] = extras[node["name"]]
        for material in tree["materials"]:
            rgb = np.array(list(bytes.fromhex(SWATCH[material["name"]][0]))) / 255
            linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055)**2.4)
            material["pbrMetallicRoughness"]["baseColorFactor"] = [*linear, 1.0]

    data = scene.export(file_type="glb", include_normals=True, tree_postprocessor=finalize)
    scratch = ROOT / ".cache/tmp"
    scratch.mkdir(parents=True, exist_ok=True)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=scratch) as tmp:
        candidate = Path(tmp) / OUT.name
        candidate.write_bytes(data)
        length, stored, rendered = verify_glb(candidate, extras)
        candidate.replace(OUT)
    print(f"{OUT.name}: {length:,} bytes, {stored:,} mesh triangles, {rendered:,} instanced triangles")


if __name__ == "__main__":
    convert()

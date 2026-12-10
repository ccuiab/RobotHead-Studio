"""Convert the supplied Onshape assembly and Bambu tongue into a pivoted glTF."""
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as ET
import json
import struct

import fast_simplification
import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "app/public/models/robot_head.glb"
EXCLUDE = ("Hex socket", "M3 Shoulder", "M4", "Chamfered", "MG90s", "SG90", "MG996R")
# sRGB swatches, metallic, roughness
SWATCH = {
    "alloy": ("C4CFD7", .38, .37), "frame": ("465159", .31, .52),
    "link": ("78848B", .45, .4), "lid": ("778F9B", .48, .35),
    "brow": ("566C76", .48, .34), "lip": ("9A746E", .28, .43),
    "teeth": ("FFF0D2", .03, .37), "gum": ("AD7878", .05, .55),
    "tongue": ("DD8F90", .03, .46), "white": ("F6F7F4", .07, .2),
    "iris": ("2596BD", .31, .22), "pupil": ("101E29", .05, .18)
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
            elif line.startswith("f ") and not group.startswith(EXCLUDE):
                ids = [int(i.split("/")[0]) - 1 for i in line.split()[1:]]
                faces[material if group == "Component74" else "all"].extend(
                    (ids[0], ids[i], ids[i+1]) for i in range(1, len(ids)-1))
        if faces:
            yield group, verts, faces


def tongue_mesh():
    with ZipFile(ROOT / "CAD/BambuPrintfile.3mf") as archive:
        settings = ET.fromstring(archive.read("Metadata/model_settings.config"))
        part = next(p for p in settings.iter("part") if any(
            m.get("value") == "Tongue - TongueSculpt.stl" for m in p.findall("metadata")))
        meta = {m.get("key"): m.get("value") for m in part.findall("metadata")}
        doc = ET.fromstring(archive.read("3D/3dmodel.model"))
        comp = next(
            c for c in doc.findall(".//{*}component") if c.get("objectid") == part.get("id"))
        path = next(v for k, v in comp.attrib.items() if k.endswith("}path"))
        mesh = ET.fromstring(archive.read(path.lstrip("/")))
        coords = [[float(v.get(k)) for k in "xyz"] for v in mesh.findall(".//{*}vertex")]
        faces = [[int(v.get(k)) for k in ("v1","v2","v3")] for v in mesh.findall(".//{*}triangle")]
        # Undo slicer centering, preserving the sculpt's assembly axes (millimetres).
        return np.array(coords) + [float(meta["source_offset_"+k]) for k in "xyz"], np.array(faces)


def classify(name, center, material):
    x, y, z = center
    side = "L" if x > 0 else "R"
    if name == "Component74":
        color = "pupil" if material.startswith("0.000") else "iris" if material.startswith("0.956") else "white"
        return "eye_"+side, color
    if name.startswith("Lid"):
        return "lid_"+("T" if z > 0 else "B")+side, "lid"
    if name in ("Part 14","Part 12","Part 11","Part 8","Part 9","Part 13"):
        return "brow_"+side, "brow"
    if name in ("UpperLeftLip","Part 34","LowerLeftLip","Part 37"):
        return "lip_"+("U" if z > -70 else "L")+side, "lip"
    if name in ("ULLLinkA","ULLLinkB","Part 35","Part 36","Part 29","Part 40","Part 28","Part 39"):
        return "cheek_"+("U" if z > -62 else "L")+side, "link"
    if name == "Part 1":
        return ("jaw_group" if z < -72 else "skull_static"), ("teeth" if -81 < z < -62 else "gum")
    if name in ("JawBase","JawLink","Part 33","Part 19","Part 20","Part 21","Part 27","Part 38","Part 32","Part 43"):
        return "jaw_group","frame"
    return "skull_static", ("alloy" if name in ("FrontPlate","RearPlate","FrontVent","RearVent") else
                            "frame" if name in ("SkullFrame","CheekBone","Base","TopBase") else "link")


def simplify(v, f, budget):
    mesh = trimesh.Trimesh(v, f, process=True)
    if len(mesh.faces) > budget:
        v, f = fast_simplification.simplify(np.array(mesh.vertices), np.array(mesh.faces, dtype=np.int32),
                                           target_count=budget)
        mesh = trimesh.Trimesh(v, f, process=True)
    # Dense vent slots and disconnected CAD facets can resist edge collapse.
    # Weld sub-millimetre neighbourhoods, discard collapsed faces, then compact.
    source = mesh
    cell = 0.18
    while len(mesh.faces) > budget * 1.05:
        _, index, inverse = np.unique(np.rint(source.vertices / cell).astype(np.int32),
                                      axis=0, return_index=True, return_inverse=True)
        faces = inverse[source.faces]
        faces = faces[(faces[:,0] != faces[:,1]) & (faces[:,1] != faces[:,2]) & (faces[:,0] != faces[:,2])]
        mesh = trimesh.Trimesh(source.vertices[index], faces, process=True)
        mesh.update_faces(mesh.unique_faces())
        mesh.remove_unreferenced_vertices()
        cell *= 1.3
    return mesh


def convert():
    pieces = []
    for name, verts, by_material in obj_parts(next((ROOT / "CAD").glob("Reference Assembly*.obj"))):
        for material, faces in by_material.items():
            indices, inverse = np.unique(np.asarray(faces).ravel(), return_inverse=True)
            v = np.array([verts[i] for i in indices])*1000
            center = (v.min(axis=0)+v.max(axis=0))/2
            group, color = classify(name, center, material)
            budget = {"SkullFrame":8500,"RearPlate":5000,"RearVent":3500,"FrontPlate":1800,"FrontVent":6500,"CheekBone":4000,
                      "JawBase":2000,"TopBase":2500,"Part 1":2750,"Component74":1300}.get(name, 690)
            pieces.append((name, group, color, simplify(v, inverse.reshape(-1,3), budget)))
    pieces.append(("TongueSculpt","tongue","tongue",simplify(*tongue_mesh(), 2600)))
    bounds = np.array([mesh.bounds for _,_,_,mesh in pieces])
    origin = (bounds[:,0].min(axis=0)+bounds[:,1].max(axis=0))/2
    def axes(v):
        return (v-origin)[..., [0,2,1]] * [.01,.01,-.01]
    centers = {"skull_static":origin,"jaw_group":[0,-2.4,-40.7],"tongue":[0,-32,-74]}
    for side, sign in (("L",1),("R",-1)):
        # Component74 is a truncated sphere. Use its equatorial width and front pole.
        white = next(m for _,g,c,m in pieces if g=="eye_"+side and c=="white")
        lo, hi = white.bounds
        eye = [(lo[0]+hi[0])/2, lo[1]+(hi[2]-lo[2])/2, (lo[2]+hi[2])/2]
        for key in ("eye_"+side,"lid_T"+side,"lid_B"+side):
            centers[key] = eye
        centers["brow_"+side] = [sign*43,-72,31]
        for level,z in (("U",-49),("L",-87)):
            for kind in ("lip","cheek"):
                centers[kind+"_"+level+side] = [sign*32,-54,z]
    scene = trimesh.Scene(base_frame="assembly")
    for group, pivot in centers.items():
        parent = "jaw_group" if group in {"lip_LL", "lip_LR", "cheek_LL", "cheek_LR", "tongue"} else "assembly"
        offset = axes(np.asarray(pivot)) - (axes(np.asarray(centers[parent])) if parent in centers else 0)
        scene.graph.update(frame_from=parent,frame_to=group,matrix=trimesh.transformations.translation_matrix(offset))
    for index,(name, group, color, mesh) in enumerate(pieces):
        mesh.vertices = axes(mesh.vertices) - axes(np.asarray(centers[group]))
        mesh = trimesh.graph.smooth_shade(mesh, angle=np.radians(38), facet_minarea=None)
        rgb,metal,rough = SWATCH[color]
        srgb = np.frombuffer(bytes.fromhex(rgb), dtype=np.uint8) / 255.
        linear = np.where(srgb <= .04045, srgb/12.92, ((srgb+.055)/1.055)**2.4)
        mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
            name=color, baseColorFactor=list(np.rint(linear*255).astype(int))+[255], metallicFactor=metal, roughnessFactor=rough))
        scene.add_geometry(mesh,parent_node_name=group,node_name=f"{name}_{index}",geom_name=f"{name}_{index}")
    data = scene.export(file_type="glb", include_normals=True)
    header = json.loads(data[20:20+struct.unpack_from("<I",data,12)[0]])
    names = {n["name"] for n in header["nodes"]}
    triangles = sum(len(m.faces) for _,_,_,m in pieces)
    assert centers.keys() <= names and 40000 <= triangles <= 100000 and len(data)<8000000, (centers.keys()-names, triangles, len(data))
    OUT.parent.mkdir(exist_ok=True,parents=True)
    OUT.write_bytes(data)
    print(f"{OUT.name}: {len(data):,} bytes, {triangles:,} triangles; {', '.join(sorted(centers))}")


if __name__ == "__main__":
    convert()

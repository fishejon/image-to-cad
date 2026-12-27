"""CPU-first phone-photo reconstruction for scan review.

The scan preview is a sparse SfM cloud surfaced with Poisson reconstruction.
It is useful for visual review and AI-guided part interpretation, not a metrology
surface or a cut-list source until independently measured and CAD-reviewed.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable


def reconstruct_scan(
    work_dir: Path | str,
    *,
    scale_mm: float,
    scale_span: str = "longest",
    scale_dimension: str = "w",
    progress: Callable[[float, str], None] | None = None,
) -> dict[str, Any]:
    """Reconstruct an experimental colored mesh from captured JPEG frames."""
    root = Path(work_dir)
    image_dir = root / "scan" / "images"
    image_paths = sorted(image_dir.glob("frame_*.jpg"))
    if len(image_paths) < 12:
        raise ValueError("A scan needs at least 12 clear, overlapping camera frames")
    if len(image_paths) > 48:
        raise ValueError("A scan can contain at most 48 camera frames")
    if not 25 <= float(scale_mm) <= 12000:
        raise ValueError("The known scale length must be between 25 and 12,000 mm")
    if scale_span not in {"longest", "middle", "shortest"}:
        raise ValueError("Scale span must be longest, middle, or shortest")
    if scale_dimension not in {"w", "d", "h"}:
        raise ValueError("Scale dimension must be w, d, or h")

    try:
        import numpy as np
        import open3d as o3d
        import pycolmap
    except ImportError as exc:
        raise RuntimeError(
            "Phone scan processing is not installed on this worker. "
            "Rebuild the worker with its scan dependencies and redeploy it."
        ) from exc

    def report(value: float, text: str) -> None:
        if progress:
            progress(max(0.0, min(1.0, value)), text)

    workspace = root / "scan" / "colmap"
    database = workspace / "database.db"
    sparse_dir = workspace / "sparse"
    workspace.mkdir(parents=True, exist_ok=True)
    sparse_dir.mkdir(parents=True, exist_ok=True)

    report(0.08, "Preparing object masks")
    masks_dir = root / "scan" / "masks"
    masks_dir.mkdir(parents=True, exist_ok=True)
    masks_ready = False
    mask_note = "Background masks were unavailable; the scan may include room surfaces."
    try:
        missing = [path for path in image_paths if not (masks_dir / f"{path.name}.png").is_file()]
        if missing:
            from io import BytesIO
            from PIL import Image
            from rembg import new_session, remove

            session = new_session("u2netp")
            for index, image_path in enumerate(missing):
                mask_bytes = remove(image_path.read_bytes(), session=session, only_mask=True)
                with Image.open(BytesIO(mask_bytes)) as mask:
                    mask.convert("L").save(masks_dir / f"{image_path.name}.png")
                report(0.08 + 0.16 * ((index + 1) / len(missing)), "Removing background from views")
        masks_ready = True
        mask_note = "Foreground masks were applied during feature matching."
    except Exception as exc:
        mask_note = f"Background removal was skipped ({type(exc).__name__}); review stray geometry."

    if not masks_ready:
        raise RuntimeError("Background removal was unavailable. Your saved photos can still be used to make an approximate CAD draft.")

    report(0.28, "Finding shared details across views")
    reader = pycolmap.ImageReaderOptions()
    if masks_ready:
        reader.mask_path = masks_dir
    device = pycolmap.Device.cpu
    features = pycolmap.FeatureExtractionOptions()
    features.num_threads = 4
    matching = pycolmap.FeatureMatchingOptions()
    matching.num_threads = 4
    pycolmap.extract_features(database, image_dir, reader_options=reader, extraction_options=features, device=device)
    pycolmap.match_exhaustive(database, matching_options=matching, device=device)

    report(0.58, "Solving camera positions")
    try:
        incremental = pycolmap.IncrementalPipelineOptions()
        incremental.num_threads = 4
        reconstructions = pycolmap.incremental_mapping(database, image_dir, sparse_dir, options=incremental)
    except RuntimeError:
        reconstructions = {}
    reconstruction = max(reconstructions.values(), key=lambda model: len(model.points3D), default=None)
    method = "COLMAP sparse reconstruction + Poisson surface estimate"
    foreground = None
    if reconstruction is None or len(reconstruction.reg_image_ids()) < 8 or len(reconstruction.points3D) < 120:
        # Masking before matching can remove the very features needed to locate
        # cameras. Try the full images, then retain only tracks on the object.
        report(0.60, "Trying alignment with the full saved photos")
        reconstruction = None
        if masks_ready:
            try:
                from PIL import Image

                full = root / "scan" / "colmap-full"
                full.mkdir(parents=True, exist_ok=True)
                full_sparse = full / "sparse"
                full_sparse.mkdir(exist_ok=True)
                full_reader = pycolmap.ImageReaderOptions()
                full_reader.default_focal_length_factor = 0.85
                features = pycolmap.FeatureExtractionOptions()
                features.num_threads = 4
                matching = pycolmap.FeatureMatchingOptions()
                matching.num_threads = 4
                full_db = full / "database.db"
                pycolmap.extract_features(full_db, image_dir, camera_mode=pycolmap.CameraMode.SINGLE,
                                          reader_options=full_reader, extraction_options=features, device=device)
                pycolmap.match_exhaustive(full_db, matching_options=matching, device=device)
                options = pycolmap.GlobalPipelineOptions()
                options.num_threads = 4
                options.mapper.global_positioning.use_gpu = False
                options.mapper.bundle_adjustment.ceres.use_gpu = False
                models = pycolmap.global_mapping(full_db, image_dir, full_sparse, options=options)
                for model in sorted(models.values(), key=lambda m: len(m.points3D), reverse=True):
                    if len(model.reg_image_ids()) < 8:
                        continue
                    masks = {}
                    for image_id, image in model.images.items():
                        with Image.open(masks_dir / (image.name + ".png")) as mask:
                            masks[image_id] = np.asarray(mask.convert("L")) > 100
                    kept = []
                    for point in model.points3D.values():
                        votes = 0
                        for item in point.track.elements:
                            x, y = map(int, model.images[item.image_id].points2D[item.point2D_idx].xy)
                            mask = masks[item.image_id]
                            if 0 <= y < mask.shape[0] and 0 <= x < mask.shape[1] and mask[y, x]:
                                votes += 1
                        if votes >= 2 and votes >= 0.5 * len(point.track.elements):
                            kept.append(point)
                    if len(kept) < 120:
                        continue
                    xyz = np.asarray([p.xyz for p in kept])
                    center = np.median(xyz, axis=0)
                    radius = np.percentile(np.linalg.norm(xyz - center, axis=1), 90)
                    cameras = np.asarray([im.cam_from_world().inverse().translation for im in model.images.values()])
                    distances = np.linalg.norm(cameras - center, axis=1)
                    # Reject unstable camera solutions before producing a surface.
                    if radius <= 1e-8 or np.median(distances) > 30 * radius or np.percentile(distances, 90) > 4 * max(np.median(distances), 1e-8):
                        continue
                    reconstruction, foreground = model, kept
                    method = "Full-photo COLMAP alignment, foreground tracks + Poisson surface estimate"
                    break
            except (RuntimeError, ValueError, OSError, AttributeError):
                reconstruction = None
    if reconstruction is None:
        raise RuntimeError("The saved views could not be aligned into a reliable object surface. You can make an approximate CAD draft from the saved photos without capturing again.")
    registered = len(reconstruction.reg_image_ids())
    reconstruction.extract_colors_for_all_images(image_dir)
    sparse_ply = root / "scan_sparse.ply"
    if foreground is None:
        reconstruction.export_PLY(sparse_ply)
    else:
        cloud = o3d.geometry.PointCloud()
        cloud.points = o3d.utility.Vector3dVector(np.asarray([p.xyz for p in foreground]))
        cloud.colors = o3d.utility.Vector3dVector(np.asarray([p.color for p in foreground], dtype=float) / 255.0)
        o3d.io.write_point_cloud(str(sparse_ply), cloud)

    report(0.76, "Building the scan surface")
    cloud = o3d.io.read_point_cloud(str(sparse_ply))
    if len(cloud.points) > 80:
        cloud, _ = cloud.remove_statistical_outlier(nb_neighbors=18, std_ratio=2.0)
    if len(cloud.points) < 80:
        raise RuntimeError("Too few clean surface points remained after removing scan noise")

    # The SFM world has arbitrary scale and orientation. Align its principal axes,
    # then apply the user supplied measurement along the selected span.
    points = np.asarray(cloud.points)
    center = points.mean(axis=0)
    _, _, axes = np.linalg.svd(points - center, full_matrices=False)
    local = (points - center) @ axes.T
    extents = local.max(axis=0) - local.min(axis=0)
    order = np.argsort(extents)[::-1]
    local = local[:, order]
    extents = extents[order]
    span_index = {"longest": 0, "middle": 1, "shortest": 2}[scale_span]
    reference_extent = float(extents[span_index])
    if reference_extent <= 1e-8:
        raise RuntimeError("The reconstructed scan has no usable scale span")
    factor = float(scale_mm) / reference_extent

    scaled = o3d.geometry.PointCloud()
    scaled.points = o3d.utility.Vector3dVector(local * factor)
    if cloud.has_colors():
        scaled.colors = cloud.colors
    scaled.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=max(scale_mm * 0.035, 1.0), max_nn=30))
    scaled.orient_normals_consistent_tangent_plane(20)
    mesh, density = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(scaled, depth=8, scale=1.08)
    mesh = mesh.crop(scaled.get_axis_aligned_bounding_box())
    if mesh.is_empty() or len(mesh.triangles) < 40:
        raise RuntimeError("A usable surface could not be formed. Try slower, more overlapping camera movement.")
    if len(mesh.triangles) > 50000:
        mesh = mesh.simplify_quadric_decimation(target_number_of_triangles=50000)
    if scaled.has_colors() and not mesh.has_vertex_colors():
        mesh.vertex_colors = o3d.utility.Vector3dVector(np.tile(np.asarray(scaled.colors).mean(axis=0), (len(mesh.vertices), 1)))
    mesh.compute_vertex_normals()
    mesh_path = root / "scan_mesh.ply"
    o3d.io.write_triangle_mesh(str(mesh_path), mesh, write_vertex_colors=True, write_ascii=False, compressed=False)

    bounds = np.asarray(mesh.get_axis_aligned_bounding_box().get_extent(), dtype=float).tolist()
    report(0.96, "Writing scan report")
    result = {
        "ok": True,
        "kind": "phone-photogrammetry-preview",
        "quality": "experimental",
        "method": method,
        "frames_total": len(image_paths),
        "frames_registered": registered,
        "sparse_points": int(len(scaled.points)),
        "mesh_vertices": int(len(mesh.vertices)),
        "mesh_faces": int(len(mesh.triangles)),
        "known_scale_mm": float(scale_mm),
        "scale_span": scale_span,
        "scale_dimension": scale_dimension,
        "approximate_bounds_mm": bounds,
        "background": mask_note,
        "warnings": [
            "The first web scan is an approximate surface from phone photos, not a calibrated metrology scan.",
            "Dimensions and hidden joinery must be reviewed before generating cut or buying lists.",
            "Poisson surfacing can soften edges and close holes; use the mesh as a reference for CAD reconstruction.",
        ],
        "artifacts": {"mesh": "scan_mesh.ply", "points": "scan_sparse.ply"},
    }
    (root / "scan_report.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    report(1.0, "Scan surface ready for review")
    return result

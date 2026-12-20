#!/usr/bin/env python3
"""Ingest raw GeoJSON and CSV plant metadata into public GeoJSON layers."""

from __future__ import annotations

import csv
import json
import logging
from pathlib import Path
from typing import Any

SEASONS = ("winter", "spring", "summer", "fall")
ZONE_GEOMETRY_TYPES = {"Polygon", "MultiPolygon", "LineString", "MultiLineString"}
POINT_GEOMETRY_TYPES = {"Point", "MultiPoint"}

logging.basicConfig(
    level=logging.INFO,
    format="%(levelname)s: %(message)s",
)
logger = logging.getLogger("build_data")


def load_plants_csv(csv_path: Path) -> dict[str, dict[str, str]]:
    """Read plants.csv keyed by plant_id."""
    if not csv_path.exists():
        raise FileNotFoundError(f"Missing CSV file: {csv_path}")

    plants_by_id: dict[str, dict[str, str]] = {}
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for line_num, row in enumerate(reader, start=2):
            plant_id = (row.get("plant_id") or "").strip()
            if not plant_id:
                logger.warning("Skipping CSV row %d with empty plant_id", line_num)
                continue
            if plant_id in plants_by_id:
                logger.warning("Duplicate plant_id '%s' at CSV row %d; overwriting", plant_id, line_num)
            plants_by_id[plant_id] = {k: (v.strip() if isinstance(v, str) else "") for k, v in row.items() if k}

    return plants_by_id


def check_species_icons(icons_dir: Path, species_id: str) -> bool:
    """Verify seasonal sprites exist for species_id across all four seasons."""
    if not species_id:
        return False

    missing_seasons: list[str] = []
    for season in SEASONS:
        png_path = icons_dir / f"{species_id}_{season}.png"
        svg_path = icons_dir / f"{species_id}_{season}.svg"
        if not png_path.exists() and not svg_path.exists():
            missing_seasons.append(season)

    if missing_seasons:
        logger.warning(
            "Missing seasonal icon(s) for species '%s': %s (expected %s_{%s}.png)",
            species_id,
            ", ".join(missing_seasons),
            species_id,
            ",".join(SEASONS),
        )
        return False

    return True


def write_geojson(path: Path, features: list[dict[str, Any]]) -> None:
    """Write a FeatureCollection to disk with clean formatting."""
    path.parent.mkdir(parents=True, exist_ok=True)
    collection = {
        "type": "FeatureCollection",
        "features": features,
    }
    with path.open("w", encoding="utf-8") as handle:
        json.dump(collection, handle, indent=2, ensure_ascii=False)
        handle.write("\n")


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    raw_geojson_path = repo_root / "raw_data" / "property_layers.geojson"
    raw_csv_path = repo_root / "raw_data" / "plants.csv"
    icons_dir = repo_root / "public" / "icons"
    out_zones_path = repo_root / "public" / "data" / "zones.geojson"
    out_plants_path = repo_root / "public" / "data" / "plants_enriched.geojson"

    if not raw_geojson_path.exists():
        logger.error("Missing GeoJSON file: %s", raw_geojson_path)
        return 1

    with raw_geojson_path.open("r", encoding="utf-8") as handle:
        raw_geojson = json.load(handle)

    plants_by_id = load_plants_csv(raw_csv_path)

    zone_features: list[dict[str, Any]] = []
    plant_features: list[dict[str, Any]] = []
    matched_plant_ids: set[str] = set()
    icon_cache: dict[str, bool] = {}

    for idx, feature in enumerate(raw_geojson.get("features", [])):
        geometry = feature.get("geometry") or {}
        geom_type = geometry.get("type", "")
        props = dict(feature.get("properties") or {})

        if geom_type in ZONE_GEOMETRY_TYPES:
            zone_features.append(
                {
                    "type": "Feature",
                    "properties": props,
                    "geometry": geometry,
                }
            )
        elif geom_type in POINT_GEOMETRY_TYPES:
            plant_id = str(props.get("plant_id") or "").strip()
            if not plant_id:
                logger.warning("Point feature at index %d has no plant_id; skipping CSV join", idx)
                props["has_custom_icon"] = False
            else:
                csv_row = plants_by_id.get(plant_id)
                if csv_row is None:
                    logger.warning("No CSV metadata found for plant_id '%s'", plant_id)
                    props["has_custom_icon"] = False
                else:
                    matched_plant_ids.add(plant_id)
                    props.update(csv_row)
                    species_id = csv_row.get("species_id", "")
                    if species_id not in icon_cache:
                        icon_cache[species_id] = check_species_icons(icons_dir, species_id)
                    props["has_custom_icon"] = icon_cache[species_id]

            plant_features.append(
                {
                    "type": "Feature",
                    "properties": props,
                    "geometry": geometry,
                }
            )
        else:
            logger.warning("Unsupported geometry type '%s' at feature index %d; skipping", geom_type, idx)

    unmatched_csv_ids = sorted(set(plants_by_id.keys()) - matched_plant_ids)
    for plant_id in unmatched_csv_ids:
        logger.warning("CSV plant_id '%s' has no matching point geometry in %s", plant_id, raw_geojson_path.name)

    write_geojson(out_zones_path, zone_features)
    write_geojson(out_plants_path, plant_features)

    logger.info(
        "Built %d zone feature(s) -> %s",
        len(zone_features),
        out_zones_path.relative_to(repo_root),
    )
    logger.info(
        "Built %d plant feature(s) -> %s",
        len(plant_features),
        out_plants_path.relative_to(repo_root),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

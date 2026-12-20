#!/usr/bin/env python3
"""Ingest raw GeoJSON, custom CSV (including Apple Numbers exports), and schema.json into public/data/."""

from __future__ import annotations

import csv
import json
import logging
import re
from pathlib import Path
from typing import Any

SEASONS = ("winter", "spring", "summer", "fall")
ZONE_GEOMETRY_TYPES = {"Polygon", "MultiPolygon", "LineString", "MultiLineString"}
POINT_GEOMETRY_TYPES = {"Point", "MultiPoint"}

DEFAULT_SCHEMA: dict[str, Any] = {
    "csv": {
        "id_column": "plant_id",
        "blank_first_header_as": "plant_id",
        "species_column": "species",
        "status_column": "status",
        "status_group_field": "status_group",
        "normalize_headers": True,
        "column_map": {},
        "status_groups": [],
    },
    "statuses": [
        {"value": "Living", "label": "Living", "color": "#22c55e"},
        {"value": "Dormant", "label": "Dormant", "color": "#f59e0b"},
        {"value": "Dead", "label": "Dead", "color": "#ef4444"},
        {"value": "Unknown", "label": "Unknown", "color": "#94a3b8"},
    ],
    "tooltip": {
        "title_field": "plant_id",
        "subtitle_field": "species",
        "fields": [],
        "notes_field": "",
    },
}

logging.basicConfig(
    level=logging.INFO,
    format="%(levelname)s: %(message)s",
)
logger = logging.getLogger("build_data")


def normalize_header(header: str) -> str:
    """Convert human-friendly headers (e.g. 'Common Name', 'Current Size (dia, m)') to snake_case."""
    cleaned = header.strip().lower()
    cleaned = re.sub(r"[\s\-/]+", "_", cleaned)
    cleaned = re.sub(r"[^a-z0-9_]", "", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned)
    return cleaned.strip("_")


def slugify_species(name: str) -> str:
    """Convert a species display name to a safe snake_case sprite ID."""
    cleaned = name.strip().lower()
    cleaned = re.sub(r"[^a-z0-9]+", "_", cleaned)
    return cleaned.strip("_")


def resolve_status_group(raw_status: str, rules: list[dict[str, Any]]) -> str:
    """Map detailed status strings (e.g. 'Dead: gopher') to a filter group."""
    if not rules:
        return raw_status or "Unknown"

    status_lower = raw_status.strip().lower()
    default_group = raw_status or "Unknown"

    for rule in rules:
        group = rule.get("group", "")
        if rule.get("default"):
            default_group = group
            continue
        for exact in rule.get("match", []):
            if status_lower == str(exact).strip().lower():
                return group
        for prefix in rule.get("prefixes", []):
            if status_lower.startswith(str(prefix).strip().lower()):
                return group

    return default_group


def load_schema(schema_path: Path) -> dict[str, Any]:
    """Load raw_data/schema.json merged with sensible defaults."""
    if not schema_path.exists():
        logger.warning("No %s found; using default schema", schema_path.name)
        return DEFAULT_SCHEMA

    with schema_path.open("r", encoding="utf-8") as handle:
        user_schema = json.load(handle)

    return {
        "csv": {**DEFAULT_SCHEMA["csv"], **user_schema.get("csv", {})},
        "statuses": user_schema.get("statuses", DEFAULT_SCHEMA["statuses"]),
        "tooltip": {**DEFAULT_SCHEMA["tooltip"], **user_schema.get("tooltip", {})},
    }


def map_header(raw_header: str, col_index: int, csv_cfg: dict[str, Any]) -> str:
    """Resolve a raw CSV column header using blank_first_header_as, column_map, and normalization."""
    stripped = raw_header.strip()
    if not stripped:
        if col_index == 0 and csv_cfg.get("blank_first_header_as"):
            return str(csv_cfg["blank_first_header_as"])
        return ""

    column_map: dict[str, str] = csv_cfg.get("column_map") or {}
    if stripped in column_map:
        return column_map[stripped]

    if csv_cfg.get("normalize_headers", True):
        norm = normalize_header(stripped)
        if norm in column_map:
            return column_map[norm]
        return norm

    return stripped


def load_plants_csv(csv_path: Path, csv_cfg: dict[str, Any]) -> dict[str, dict[str, str]]:
    """Read plants.csv (handling Apple Numbers BOM, blank col-0 header, blank rows, and header mapping)."""
    if not csv_path.exists():
        raise FileNotFoundError(f"Missing CSV file: {csv_path}")

    id_col = csv_cfg.get("id_column", "plant_id")
    if csv_cfg.get("normalize_headers", True) and id_col not in (csv_cfg.get("column_map") or {}).values():
        id_col = normalize_header(id_col)

    plants_by_id: dict[str, dict[str, str]] = {}
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.reader(handle)
        try:
            raw_headers = next(reader)
        except StopIteration:
            logger.warning("CSV file %s is empty", csv_path)
            return plants_by_id

        mapped_headers = [map_header(h, idx, csv_cfg) for idx, h in enumerate(raw_headers)]

        for line_num, raw_row in enumerate(reader, start=2):
            if not any(cell.strip() for cell in raw_row):
                continue

            row_dict: dict[str, str] = {}
            for idx, key in enumerate(mapped_headers):
                if not key:
                    continue
                val = raw_row[idx].strip() if idx < len(raw_row) else ""
                row_dict[key] = val

            plant_id = row_dict.get(id_col, "").strip()
            if not plant_id:
                logger.warning("Skipping CSV row %d with empty '%s'", line_num, id_col)
                continue

            if plant_id in plants_by_id:
                logger.warning("Duplicate %s '%s' at CSV row %d; overwriting", id_col, plant_id, line_num)

            row_dict.setdefault("plant_id", plant_id)
            plants_by_id[plant_id] = row_dict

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


def write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write JSON to disk with clean formatting."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, ensure_ascii=False)
        handle.write("\n")


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    raw_geojson_path = repo_root / "raw_data" / "property_layers.geojson"
    raw_csv_path = repo_root / "raw_data" / "plants.csv"
    raw_schema_path = repo_root / "raw_data" / "schema.json"
    icons_dir = repo_root / "public" / "icons"
    out_zones_path = repo_root / "public" / "data" / "zones.geojson"
    out_plants_path = repo_root / "public" / "data" / "plants_enriched.geojson"
    out_unplaced_path = repo_root / "public" / "data" / "unplaced_plants.json"
    out_schema_path = repo_root / "public" / "data" / "schema.json"

    if not raw_geojson_path.exists():
        logger.error("Missing GeoJSON file: %s", raw_geojson_path)
        return 1

    schema = load_schema(raw_schema_path)
    csv_cfg = schema["csv"]
    id_col = csv_cfg.get("id_column", "plant_id")
    species_col = csv_cfg.get("species_column", "species_id")
    status_col = csv_cfg.get("status_column", "status")
    status_group_field = csv_cfg.get("status_group_field", "status_group")
    status_rules = csv_cfg.get("status_groups", [])

    with raw_geojson_path.open("r", encoding="utf-8") as handle:
        raw_geojson = json.load(handle)

    plants_by_id = load_plants_csv(raw_csv_path, csv_cfg)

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
            plant_id = str(props.get(id_col) or props.get("plant_id") or "").strip()
            if not plant_id:
                logger.warning("Point feature at index %d has no '%s'; skipping CSV join", idx, id_col)
                props["has_custom_icon"] = False
            else:
                csv_row = plants_by_id.get(plant_id)
                if csv_row is None:
                    logger.warning("No CSV metadata found for %s '%s'", id_col, plant_id)
                    props["has_custom_icon"] = False
                else:
                    matched_plant_ids.add(plant_id)
                    props.update(csv_row)
                    raw_status = props.get(status_col, "")
                    props[status_group_field] = resolve_status_group(raw_status, status_rules)

                    def parse_size(val: Any, fallback: float) -> float:
                        try:
                            num = float(str(val).strip())
                            return num if num > 0 else fallback
                        except (ValueError, TypeError):
                            return fallback

                    props["current_size_m"] = parse_size(props.get("current_size_dia_m"), 0.35)
                    props["full_size_m"] = parse_size(props.get("full_size_dia_m"), 1.0)

                    if not props.get("species_id"):
                        raw_species = props.get(species_col, "")
                        props["species_id"] = slugify_species(raw_species)

                    species_id = props.get("species_id", "")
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
    if unmatched_csv_ids:
        preview = ", ".join(unmatched_csv_ids[:5])
        extra = f" (and {len(unmatched_csv_ids) - 5} more)" if len(unmatched_csv_ids) > 5 else ""
        logger.warning(
            "%d CSV row(s) have no matching point geometry in %s: %s%s",
            len(unmatched_csv_ids),
            raw_geojson_path.name,
            preview,
            extra,
        )

    unplaced_plants = []
    for pid in unmatched_csv_ids:
        row = dict(plants_by_id[pid])
        raw_status = row.get(status_col, "")
        row[status_group_field] = resolve_status_group(raw_status, status_rules)
        unplaced_plants.append(row)

    write_json(out_zones_path, {"type": "FeatureCollection", "features": zone_features})
    write_json(out_plants_path, {"type": "FeatureCollection", "features": plant_features})
    write_json(out_unplaced_path, {"plants": unplaced_plants})
    write_json(out_schema_path, schema)

    logger.info(
        "Loaded %d CSV row(s); matched %d point feature(s); %d unplaced",
        len(plants_by_id),
        len(matched_plant_ids),
        len(unplaced_plants),
    )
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
    logger.info("Built %d unplaced plant(s) -> %s", len(unplaced_plants), out_unplaced_path.relative_to(repo_root))
    logger.info("Copied schema -> %s", out_schema_path.relative_to(repo_root))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

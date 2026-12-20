# Living Plants Footpath

Git-backed static web GIS map for tracking native plant landscaping across Macs, deployed automatically to GitHub Pages.

## Live Map

https://tgilbert11.github.io/living-plants-footpath/

---

## Updating Plant Data from Apple Numbers (2 Steps)

1. In **Apple Numbers**, choose **File → Export To → CSV…** and save to **Downloads** or **Desktop**.
2. In Finder, double-click **`Import Numbers CSV.command`** (or run `python3 scripts/import_csv.py --latest --push` in Terminal).

The importer automatically:
- Finds your newest exported `.csv` (or lets you drag-and-drop a file into Terminal).
- Strips Apple Numbers BOM/blank trailing rows and copies it to `raw_data/plants.csv`.
- Runs `scripts/build_data.py` to regenerate `public/data/`.
- Commits and pushes to `main` so GitHub Pages updates automatically.

---

## Custom CSV & Tooltip Schema (`raw_data/schema.json`)

You can use any columns in your spreadsheet and control how they appear in map popups and status filters by editing [`raw_data/schema.json`](raw_data/schema.json):

- **`csv.id_column`**: Column used to match rows to GeoJSON points (default `plant_id`).
- **`csv.species_column`**: Column used to look up seasonal sprites in `public/icons/{species_id}_{season}.png` (default `species_id`).
- **`csv.status_column`**: Column used for status filtering and fallback marker colors (default `status`).
- **`csv.normalize_headers`**: When `true`, headers like `Common Name` or `Watering Needs` are automatically normalized to `common_name` / `watering_needs`. You can also add `"column_map": { "My Header": "common_name" }` for explicit renames.
- **`statuses`**: Controls the status filter checkboxes and fallback circle colors (`value`, `label`, `color`).
- **`tooltip`**: Controls the popup heading (`title_field`), italic subtitle (`subtitle_field`), key-value rows (`fields`), and footer (`notes_field`).

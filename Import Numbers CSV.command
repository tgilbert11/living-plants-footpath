#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
python3 scripts/import_csv.py --interactive
echo ""
read -r -p "Press Enter to close..."

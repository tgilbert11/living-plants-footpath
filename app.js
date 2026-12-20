const SEASONS = ["winter", "spring", "summer", "fall"];
const DEFAULT_CENTER = [-122.125, 37.25];
const DEFAULT_SPAN_MILES = 0.5;

const FALLBACK_SCHEMA = {
  statuses: [
    { value: "Alive", label: "Alive", color: "#22c55e" },
    { value: "Planned/Seeded", label: "Planned / Seeded", color: "#f59e0b" },
    { value: "Dead", label: "Dead", color: "#ef4444" },
  ],
  tooltip: {
    title_field: "common_name",
    subtitle_field: "scientific_name",
    fields: [
      { key: "plant_id", label: "ID" },
      { key: "zone", label: "Zone" },
      { key: "status", label: "Status" },
      { key: "propagation_type", label: "Propagation" },
      { key: "source", label: "Source" },
      { key: "planted_date", label: "Planted" },
    ],
    notes_field: "notes",
  },
};

function getSpanBounds([lon, lat], spanMiles) {
  const halfMeters = (spanMiles * 1609.344) / 2;
  const latDelta = halfMeters / 111320;
  const lonDelta = halfMeters / (111320 * Math.cos((lat * Math.PI) / 180));
  return [
    [lon - lonDelta, lat - latDelta],
    [lon + lonDelta, lat + latDelta],
  ];
}

let currentSeason = "spring";
let plantsData = null;
let activeSchema = FALLBACK_SCHEMA;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSelectedStatuses() {
  return Array.from(
    document.querySelectorAll('input[name="status"]:checked')
  ).map((input) => input.value);
}

function getStatusField() {
  return activeSchema?.csv?.status_group_field || "status";
}

function buildStatusFilter(statuses) {
  const statusField = getStatusField();
  if (statuses.length === 0) {
    return ["==", ["get", statusField], "__none__"];
  }
  return ["in", ["get", statusField], ["literal", statuses]];
}

function buildStatusColorExpression(statuses) {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return "#94a3b8";
  }
  const statusField = getStatusField();
  const expr = ["match", ["coalesce", ["get", statusField], ["get", "status"], ""]];
  for (const item of statuses) {
    expr.push(item.value, item.color || "#94a3b8");
  }
  expr.push("#94a3b8");
  return expr;
}

function renderStatusFilters(map, statuses) {
  const container = document.querySelector(".status-filters");
  if (!container || !Array.isArray(statuses) || statuses.length === 0) return;

  container.innerHTML = statuses
    .map(
      (item) => `
        <label class="status-item">
          <input type="checkbox" name="status" value="${escapeHtml(item.value)}" checked />
          <span class="status-swatch" style="background: ${escapeHtml(item.color || "#94a3b8")}"></span>
          <span>${escapeHtml(item.label || item.value)}</span>
        </label>
      `
    )
    .join("");

  container.querySelectorAll('input[name="status"]').forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      applyStatusFilters(map);
    });
  });
}

function updatePlantCount() {
  const countEl = document.getElementById("plant-count");
  if (!plantsData || !countEl) return;

  const statusField = getStatusField();
  const activeStatuses = new Set(getSelectedStatuses());
  const visible = plantsData.features.filter((f) => {
    const val = f.properties?.[statusField] ?? f.properties?.status;
    return activeStatuses.has(val);
  }).length;
  const total = plantsData.features.length;
  countEl.textContent = `${visible} of ${total} plants shown`;
}

function applyStatusFilters(map) {
  const statusFilter = buildStatusFilter(getSelectedStatuses());

  if (map.getLayer("plants-symbols")) {
    map.setFilter("plants-symbols", [
      "all",
      statusFilter,
      ["==", ["get", "has_custom_icon"], true],
    ]);
  }

  if (map.getLayer("plants-fallback")) {
    map.setFilter("plants-fallback", [
      "all",
      statusFilter,
      ["!=", ["get", "has_custom_icon"], true],
    ]);
  }

  updatePlantCount();
}

function setSeason(map, season) {
  if (!SEASONS.includes(season)) return;
  currentSeason = season;

  document.querySelectorAll(".season-btn").forEach((btn) => {
    const isActive = btn.dataset.season === season;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  });

  if (map.getLayer("plants-symbols")) {
    map.setLayoutProperty("plants-symbols", "icon-image", [
      "concat",
      ["get", "species_id"],
      `_${currentSeason}`,
    ]);
  }
}

async function preloadSeasonalIcons(map, geojson) {
  const speciesWithIcons = new Set();
  for (const feature of geojson.features || []) {
    const props = feature.properties || {};
    if (props.has_custom_icon && props.species_id) {
      speciesWithIcons.add(props.species_id);
    }
  }

  const tasks = [];
  for (const speciesId of speciesWithIcons) {
    for (const season of SEASONS) {
      const iconId = `${speciesId}_${season}`;
      if (map.hasImage(iconId)) continue;

      const url = `public/icons/${iconId}.png`;
      tasks.push(
        map
          .loadImage(url)
          .then((response) => {
            if (response?.data && !map.hasImage(iconId)) {
              map.addImage(iconId, response.data);
            }
          })
          .catch((err) => {
            console.warn(`Could not load icon ${url}:`, err);
          })
      );
    }
  }

  await Promise.all(tasks);
}

function buildPopupHtml(props, schema) {
  const tooltipCfg = schema?.tooltip || FALLBACK_SCHEMA.tooltip;
  const titleKey = tooltipCfg.title_field || "common_name";
  const subtitleKey = tooltipCfg.subtitle_field || "scientific_name";
  const notesKey = tooltipCfg.notes_field || "notes";
  const fields = Array.isArray(tooltipCfg.fields)
    ? tooltipCfg.fields
    : FALLBACK_SCHEMA.tooltip.fields;

  const common = escapeHtml(props[titleKey] || props.plant_id || "Plant");
  const scientific = escapeHtml(props[subtitleKey] || "");

  const rows = fields
    .map(({ key, label }) => [label || key, props[key]])
    .filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== "")
    .map(
      ([label, val]) =>
        `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(val)}</dd>`
    )
    .join("");

  const notesVal = notesKey ? props[notesKey] : "";
  const notes =
    notesVal !== undefined && notesVal !== null && String(notesVal).trim() !== ""
      ? `<p class="popup-notes">${escapeHtml(notesVal)}</p>`
      : "";

  return `
    <div class="popup-header">
      <h3 class="popup-common">${common}</h3>
      ${scientific ? `<p class="popup-scientific">${scientific}</p>` : ""}
    </div>
    <dl class="popup-meta">${rows}</dl>
    ${notes}
  `;
}

const map = new maplibregl.Map({
  container: "map",
  center: DEFAULT_CENTER,
  bounds: getSpanBounds(DEFAULT_CENTER, DEFAULT_SPAN_MILES),
  fitBoundsOptions: { padding: 0 },
  maxZoom: 22,
  style: {
    version: 8,
    sources: {
      "esri-satellite": {
        type: "raster",
        tiles: [
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        ],
        tileSize: 256,
        maxzoom: 19,
        attribution:
          "Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      },
    },
    layers: [
      {
        id: "satellite-basemap",
        type: "raster",
        source: "esri-satellite",
      },
    ],
  },
});

map.addControl(new maplibregl.NavigationControl(), "top-right");

map.on("load", async () => {
  try {
    const [zonesRes, plantsRes, schemaRes, unplacedRes] = await Promise.all([
      fetch("public/data/zones.geojson"),
      fetch("public/data/plants_enriched.geojson"),
      fetch("public/data/schema.json").catch(() => null),
      fetch("public/data/unplaced_plants.json").catch(() => null),
    ]);

    if (!zonesRes.ok) throw new Error(`Failed to load zones.geojson (${zonesRes.status})`);
    if (!plantsRes.ok) throw new Error(`Failed to load plants_enriched.geojson (${plantsRes.status})`);

    const zonesGeojson = await zonesRes.json();
    plantsData = await plantsRes.json();

    if (schemaRes && schemaRes.ok) {
      activeSchema = await schemaRes.json();
    }

    let unplacedPlants = [];
    if (unplacedRes && unplacedRes.ok) {
      const unplacedJson = await unplacedRes.json();
      unplacedPlants = Array.isArray(unplacedJson?.plants) ? unplacedJson.plants : [];
    }

    const statuses = activeSchema.statuses || FALLBACK_SCHEMA.statuses;
    renderStatusFilters(map, statuses);

    await preloadSeasonalIcons(map, plantsData);

    map.addSource("zones", {
      type: "geojson",
      data: zonesGeojson,
    });

    map.addSource("plants", {
      type: "geojson",
      data: plantsData,
    });

    // Translucent zone polygons
    map.addLayer({
      id: "zones-fill",
      type: "fill",
      source: "zones",
      filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
      paint: {
        "fill-color": ["coalesce", ["get", "color"], "#16a34a"],
        "fill-opacity": 0.22,
      },
    });

    // Crisp zone outlines
    map.addLayer({
      id: "zones-outline",
      type: "line",
      source: "zones",
      filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#ffffff"],
        "line-width": 2,
        "line-opacity": 0.9,
      },
    });

    // Footpath / line features
    map.addLayer({
      id: "zones-lines",
      type: "line",
      source: "zones",
      filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#f8fafc",
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 2, 20, 5],
        "line-dasharray": [2, 1.5],
        "line-opacity": 0.9,
      },
    });

    const initialStatusFilter = buildStatusFilter(getSelectedStatuses());

    // Fallback colored circles for species without custom seasonal sprites
    map.addLayer({
      id: "plants-fallback",
      type: "circle",
      source: "plants",
      filter: [
        "all",
        initialStatusFilter,
        ["!=", ["get", "has_custom_icon"], true],
      ],
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          15,
          3.5,
          18,
          6,
          20,
          10,
          22,
          16,
        ],
        "circle-color": buildStatusColorExpression(statuses),
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2,
        "circle-opacity": 0.92,
      },
    });

    // Custom seasonal plant sprites
    map.addLayer({
      id: "plants-symbols",
      type: "symbol",
      source: "plants",
      filter: [
        "all",
        initialStatusFilter,
        ["==", ["get", "has_custom_icon"], true],
      ],
      layout: {
        "icon-image": ["concat", ["get", "species_id"], `_${currentSeason}`],
        "icon-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          15,
          0.25,
          18,
          0.55,
          20,
          1.0,
          22,
          1.6,
        ],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });

    // Staged plants layer (for Add Plants mode)
    const STAGED_STORAGE_KEY = "lpf_staged_plants_v1";
    let addMode = false;
    let stagedPlants = [];
    try {
      const saved = JSON.parse(localStorage.getItem(STAGED_STORAGE_KEY) || "[]");
      if (Array.isArray(saved)) stagedPlants = saved;
    } catch {
      stagedPlants = [];
    }

    map.addSource("staged-plants", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });

    map.addLayer({
      id: "staged-plants-circle",
      type: "circle",
      source: "staged-plants",
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          15,
          4,
          18,
          7,
          20,
          11,
          22,
          16,
        ],
        "circle-color": "#06b6d4",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2.5,
        "circle-opacity": 0.95,
      },
    });

    map.addLayer({
      id: "staged-plants-label",
      type: "symbol",
      source: "staged-plants",
      minzoom: 17,
      layout: {
        "text-field": ["get", "plant_id"],
        "text-size": 11,
        "text-offset": [0, 1.4],
        "text-anchor": "top",
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": "#ffffff",
        "text-halo-color": "#0f172a",
        "text-halo-width": 1.5,
      },
    });

    updatePlantCount();

    // Wire up season toggle
    document.querySelectorAll(".season-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSeason(map, btn.dataset.season);
      });
    });

    // Click popups & hover cursor for both plant layers
    const popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: true,
      offset: 12,
    });

    const handlePlantClick = (event) => {
      if (addMode) return;
      const feature = event.features?.[0];
      if (!feature) return;
      const coords = feature.geometry.coordinates.slice();
      popup
        .setLngLat(coords)
        .setHTML(buildPopupHtml(feature.properties || {}, activeSchema))
        .addTo(map);
    };

    for (const layerId of ["plants-symbols", "plants-fallback"]) {
      map.on("click", layerId, handlePlantClick);
      map.on("mouseenter", layerId, () => {
        if (!addMode) map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", layerId, () => {
        map.getCanvas().style.cursor = addMode ? "crosshair" : "";
      });
    }

    // Add Plants Mode logic
    const toggleAddBtn = document.getElementById("toggle-add-mode");
    const addDrawer = document.getElementById("add-plants-drawer");
    const unplacedSelect = document.getElementById("unplaced-select");
    const unplacedSearch = document.getElementById("unplaced-search");
    const unplacedCountEl = document.getElementById("unplaced-count");
    const lastCoordsBox = document.getElementById("last-coords-box");
    const lastCoordsLabel = document.getElementById("last-coords-label");
    const lastCoordsText = document.getElementById("last-coords-text");
    const copyCoordsBtn = document.getElementById("copy-coords-btn");
    const stagedCountEl = document.getElementById("staged-count");
    const undoStagedBtn = document.getElementById("undo-staged-btn");
    const clearStagedBtn = document.getElementById("clear-staged-btn");
    const copyGeojsonBtn = document.getElementById("copy-geojson-btn");
    const downloadGeojsonBtn = document.getElementById("download-geojson-btn");

    const saveStaged = () => {
      try {
        localStorage.setItem(STAGED_STORAGE_KEY, JSON.stringify(stagedPlants));
      } catch {
        // Ignore storage quota errors
      }
    };

    const getRemainingUnplaced = () => {
      const stagedIds = new Set(stagedPlants.map((p) => p.plant_id));
      return unplacedPlants.filter((p) => !stagedIds.has(p.plant_id));
    };

    const refreshStagedLayer = () => {
      const source = map.getSource("staged-plants");
      if (source) {
        source.setData({
          type: "FeatureCollection",
          features: stagedPlants.map((item) => ({
            type: "Feature",
            properties: { plant_id: item.plant_id },
            geometry: { type: "Point", coordinates: item.coordinates },
          })),
        });
      }

      const count = stagedPlants.length;
      if (stagedCountEl) stagedCountEl.textContent = `${count} staged`;
      if (undoStagedBtn) undoStagedBtn.disabled = count === 0;
      if (clearStagedBtn) clearStagedBtn.disabled = count === 0;
      if (copyGeojsonBtn) copyGeojsonBtn.disabled = count === 0;
      if (downloadGeojsonBtn) downloadGeojsonBtn.disabled = count === 0;
    };

    const refreshUnplacedSelect = (preferredId = null) => {
      if (!unplacedSelect) return;
      const remaining = getRemainingUnplaced();
      if (unplacedCountEl) {
        unplacedCountEl.textContent = `${remaining.length} left`;
      }

      const query = (unplacedSearch?.value || "").trim().toLowerCase();
      const filtered = query
        ? remaining.filter((p) => {
            const hay = `${p.plant_id} ${p.species || ""} ${p.location || ""} ${p.sub_zone || ""}`.toLowerCase();
            return hay.includes(query);
          })
        : remaining;

      if (filtered.length === 0) {
        unplacedSelect.innerHTML = `<option value="">${
          remaining.length === 0 ? "All plants placed!" : "No matching plants"
        }</option>`;
        unplacedSelect.disabled = true;
        return;
      }

      unplacedSelect.disabled = false;
      unplacedSelect.innerHTML = filtered
        .map((p) => {
          const loc = p.location ? ` (${p.location})` : "";
          return `<option value="${escapeHtml(p.plant_id)}">${escapeHtml(p.plant_id + loc)}</option>`;
        })
        .join("");

      if (preferredId && filtered.some((p) => p.plant_id === preferredId)) {
        unplacedSelect.value = preferredId;
      }
    };

    const flashButtonText = (btn, text) => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = text;
      setTimeout(() => {
        btn.textContent = prev;
      }, 1400);
    };

    const buildStagedFeatures = () =>
      stagedPlants.map((item) => ({
        type: "Feature",
        properties: { plant_id: item.plant_id },
        geometry: { type: "Point", coordinates: item.coordinates },
      }));

    const buildMergedPropertyLayers = () => {
      const existingPoints = (plantsData?.features || []).map((f) => ({
        type: "Feature",
        properties: { plant_id: f.properties?.plant_id || "" },
        geometry: f.geometry,
      }));
      const existingZones = (zonesGeojson?.features || []).map((f) => ({
        type: "Feature",
        properties: f.properties || {},
        geometry: f.geometry,
      }));
      return {
        type: "FeatureCollection",
        features: [...existingZones, ...existingPoints, ...buildStagedFeatures()],
      };
    };

    if (toggleAddBtn && addDrawer) {
      toggleAddBtn.addEventListener("click", () => {
        addMode = !addMode;
        toggleAddBtn.classList.toggle("active", addMode);
        toggleAddBtn.setAttribute("aria-pressed", String(addMode));
        toggleAddBtn.textContent = addMode ? "Exit Add Mode" : "+ Add Plants";
        addDrawer.hidden = !addMode;
        map.getCanvas().style.cursor = addMode ? "crosshair" : "";
        if (addMode) {
          popup.remove();
          refreshUnplacedSelect();
        }
      });
    }

    if (unplacedSearch) {
      unplacedSearch.addEventListener("input", () => refreshUnplacedSelect());
    }

    map.on("click", (event) => {
      if (!addMode || !unplacedSelect) return;
      const plantId = unplacedSelect.value;
      if (!plantId) return;

      const lng = Number(event.lngLat.lng.toFixed(6));
      const lat = Number(event.lngLat.lat.toFixed(6));

      stagedPlants.push({
        plant_id: plantId,
        coordinates: [lng, lat],
      });
      saveStaged();
      refreshStagedLayer();
      refreshUnplacedSelect();

      if (lastCoordsBox && lastCoordsLabel && lastCoordsText) {
        lastCoordsLabel.textContent = plantId;
        lastCoordsText.textContent = `${lat}, ${lng}`;
        lastCoordsBox.hidden = false;
      }
    });

    if (copyCoordsBtn) {
      copyCoordsBtn.addEventListener("click", async () => {
        const text = lastCoordsText?.textContent || "";
        if (!text) return;
        await navigator.clipboard.writeText(text);
        flashButtonText(copyCoordsBtn, "Copied!");
      });
    }

    if (undoStagedBtn) {
      undoStagedBtn.addEventListener("click", () => {
        const removed = stagedPlants.pop();
        saveStaged();
        refreshStagedLayer();
        refreshUnplacedSelect(removed?.plant_id || null);
        if (stagedPlants.length === 0 && lastCoordsBox) {
          lastCoordsBox.hidden = true;
        }
      });
    }

    if (clearStagedBtn) {
      clearStagedBtn.addEventListener("click", () => {
        stagedPlants = [];
        saveStaged();
        refreshStagedLayer();
        refreshUnplacedSelect();
        if (lastCoordsBox) lastCoordsBox.hidden = true;
      });
    }

    if (copyGeojsonBtn) {
      copyGeojsonBtn.addEventListener("click", async () => {
        const fc = {
          type: "FeatureCollection",
          features: buildStagedFeatures(),
        };
        await navigator.clipboard.writeText(JSON.stringify(fc, null, 2));
        flashButtonText(copyGeojsonBtn, "Copied GeoJSON!");
      });
    }

    if (downloadGeojsonBtn) {
      downloadGeojsonBtn.addEventListener("click", () => {
        const merged = buildMergedPropertyLayers();
        const blob = new Blob([JSON.stringify(merged, null, 2) + "\n"], {
          type: "application/geo+json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "property_layers.geojson";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      });
    }

    refreshStagedLayer();
    refreshUnplacedSelect();
  } catch (err) {
    console.error("Error initializing plant map:", err);
    const countEl = document.getElementById("plant-count");
    if (countEl) {
      countEl.textContent = "Failed to load map data";
    }
  }
});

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

let currentSizeMode = "current";

function buildCircleRadiusExpression(sizeMode) {
  const field = sizeMode === "full" ? "full_size_m" : "current_size_m";
  const fallback = sizeMode === "full" ? 1.0 : 0.35;
  const dia = ["coalesce", ["get", field], fallback];
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    15,
    ["max", 3.5, ["*", dia, 0.9]],
    18,
    ["max", 4.5, ["*", dia, 2.5]],
    20,
    ["max", 5.5, ["*", dia, 6.5]],
    22,
    ["max", 7.0, ["*", dia, 16.0]],
  ];
}

function buildIconSizeExpression(sizeMode) {
  const field = sizeMode === "full" ? "full_size_m" : "current_size_m";
  const fallback = sizeMode === "full" ? 1.0 : 0.35;
  const dia = ["coalesce", ["get", field], fallback];
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    15,
    ["max", 0.2, ["*", dia, 0.15]],
    18,
    ["max", 0.35, ["*", dia, 0.4]],
    20,
    ["max", 0.55, ["*", dia, 0.85]],
    22,
    ["max", 0.8, ["*", dia, 1.6]],
  ];
}

function setSizeMode(map, mode) {
  if (mode !== "current" && mode !== "full") return;
  currentSizeMode = mode;

  document.querySelectorAll(".size-btn").forEach((btn) => {
    const isActive = btn.dataset.size === mode;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  });

  if (map.getLayer("plants-fallback")) {
    map.setPaintProperty(
      "plants-fallback",
      "circle-radius",
      buildCircleRadiusExpression(currentSizeMode)
    );
  }
  if (map.getLayer("plants-symbols")) {
    map.setLayoutProperty(
      "plants-symbols",
      "icon-size",
      buildIconSizeExpression(currentSizeMode)
    );
  }
}

const map = new maplibregl.Map({
  container: "map",
  center: DEFAULT_CENTER,
  bounds: getSpanBounds(DEFAULT_CENTER, DEFAULT_SPAN_MILES),
  fitBoundsOptions: { padding: 0 },
  clickTolerance: 12,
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
    const [zonesRes, plantsRes, schemaRes] = await Promise.all([
      fetch("public/data/zones.geojson"),
      fetch("public/data/plants_enriched.geojson"),
      fetch("public/data/schema.json").catch(() => null),
    ]);

    if (!zonesRes.ok) throw new Error(`Failed to load zones.geojson (${zonesRes.status})`);
    if (!plantsRes.ok) throw new Error(`Failed to load plants_enriched.geojson (${plantsRes.status})`);

    const zonesGeojson = await zonesRes.json();
    plantsData = await plantsRes.json();

    if (schemaRes && schemaRes.ok) {
      activeSchema = await schemaRes.json();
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
        "circle-radius": buildCircleRadiusExpression(currentSizeMode),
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
        "icon-size": buildIconSizeExpression(currentSizeMode),
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });

    updatePlantCount();

    // Collapsible control panel
    const controlPanel = document.getElementById("control-panel");
    const togglePanelBtn = document.getElementById("toggle-panel-btn");
    const panelBody = document.getElementById("panel-body");
    if (controlPanel && togglePanelBtn && panelBody) {
      togglePanelBtn.addEventListener("click", () => {
        const isCollapsed = controlPanel.classList.toggle("collapsed");
        panelBody.hidden = isCollapsed;
        togglePanelBtn.setAttribute("aria-expanded", String(!isCollapsed));
        togglePanelBtn.textContent = isCollapsed ? "▸" : "▾";
        togglePanelBtn.title = isCollapsed ? "Expand menu" : "Collapse menu";
      });
    }

    // Wire up season toggle
    document.querySelectorAll(".season-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSeason(map, btn.dataset.season);
      });
    });

    // Wire up plant size toggle (Current Size vs Full Size)
    document.querySelectorAll(".size-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSizeMode(map, btn.dataset.size);
      });
    });

    // Click popups & hover cursor for both plant layers
    const popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: true,
      offset: 12,
    });

    let gpsMode = false;
    let gpsMarker = null;

    const handlePlantClick = (event) => {
      if (gpsMode) return;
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
        if (!gpsMode) map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", layerId, () => {
        map.getCanvas().style.cursor = gpsMode ? "crosshair" : "";
      });
    }

    // Simple Find GPS Coordinates mode (desktop + mobile)
    const toggleGpsBtn = document.getElementById("toggle-gps-mode");
    const findGpsBox = document.getElementById("find-gps-box");
    const gpsResult = document.getElementById("gps-result");
    const gpsCoordsText = document.getElementById("gps-coords-text");
    const copyGpsBtn = document.getElementById("copy-gps-btn");

    const updateGpsReadout = (lngLat) => {
      const lng = Number(lngLat.lng.toFixed(6));
      const lat = Number(lngLat.lat.toFixed(6));
      if (gpsResult && gpsCoordsText) {
        gpsCoordsText.value = `${lat}, ${lng}`;
        gpsResult.hidden = false;
      }
    };

    if (toggleGpsBtn && findGpsBox) {
      toggleGpsBtn.addEventListener("click", () => {
        gpsMode = !gpsMode;
        toggleGpsBtn.classList.toggle("active", gpsMode);
        toggleGpsBtn.setAttribute("aria-pressed", String(gpsMode));
        toggleGpsBtn.textContent = gpsMode ? "Done Finding GPS" : "Find GPS Coordinates";
        findGpsBox.hidden = !gpsMode;
        map.getCanvas().style.cursor = gpsMode ? "crosshair" : "";
        if (gpsMode) {
          popup.remove();
        } else if (gpsMarker) {
          gpsMarker.remove();
          gpsMarker = null;
          if (gpsResult) gpsResult.hidden = true;
        }
      });
    }

    map.on("click", (event) => {
      if (!gpsMode) return;
      const { lng, lat } = event.lngLat;

      if (!gpsMarker) {
        gpsMarker = new maplibregl.Marker({ color: "#06b6d4", draggable: true })
          .setLngLat([lng, lat])
          .addTo(map);
        gpsMarker.on("dragend", () => {
          updateGpsReadout(gpsMarker.getLngLat());
        });
      } else {
        gpsMarker.setLngLat([lng, lat]);
      }

      updateGpsReadout(event.lngLat);
    });

    if (copyGpsBtn && gpsCoordsText) {
      copyGpsBtn.addEventListener("click", async () => {
        const text = gpsCoordsText.value || "";
        if (!text) return;

        let copied = false;
        if (navigator.clipboard && window.isSecureContext) {
          try {
            await navigator.clipboard.writeText(text);
            copied = true;
          } catch {
            copied = false;
          }
        }
        if (!copied) {
          gpsCoordsText.focus();
          gpsCoordsText.select();
          gpsCoordsText.setSelectionRange(0, text.length);
          copied = document.execCommand("copy");
        }

        if (copied) {
          copyGpsBtn.textContent = "Copied!";
          setTimeout(() => {
            copyGpsBtn.textContent = "Copy";
          }, 1400);
        }
      });
    }
  } catch (err) {
    console.error("Error initializing plant map:", err);
    const countEl = document.getElementById("plant-count");
    if (countEl) {
      countEl.textContent = "Failed to load map data";
    }
  }
});

const SEASONS = ["winter", "spring", "summer", "fall"];
const DEFAULT_CENTER = [-122.125, 37.25];
const DEFAULT_SPAN_MILES = 0.5;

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

function buildStatusFilter(statuses) {
  if (statuses.length === 0) {
    return ["==", ["get", "status"], "__none__"];
  }
  return ["in", ["get", "status"], ["literal", statuses]];
}

function updatePlantCount() {
  const countEl = document.getElementById("plant-count");
  if (!plantsData || !countEl) return;

  const activeStatuses = new Set(getSelectedStatuses());
  const visible = plantsData.features.filter((f) =>
    activeStatuses.has(f.properties?.status)
  ).length;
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

function buildPopupHtml(props) {
  const common = escapeHtml(props.common_name || props.plant_id || "Plant");
  const scientific = escapeHtml(props.scientific_name || "");
  const rows = [
    ["Zone", props.zone],
    ["Status", props.status],
    ["Propagation", props.propagation_type],
    ["Source", props.source],
    ["Planted", props.planted_date],
  ]
    .filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== "")
    .map(
      ([label, val]) =>
        `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(val)}</dd>`
    )
    .join("");

  const notes = props.notes
    ? `<p class="popup-notes">${escapeHtml(props.notes)}</p>`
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

function fitToFeatures(map, zonesGeojson, plantsGeojson) {
  const bounds = new maplibregl.LngLatBounds();
  let hasCoords = false;

  const extendFromCoords = (coords) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") {
      bounds.extend([coords[0], coords[1]]);
      hasCoords = true;
      return;
    }
    for (const item of coords) {
      extendFromCoords(item);
    }
  };

  for (const collection of [zonesGeojson, plantsGeojson]) {
    for (const feature of collection?.features || []) {
      if (feature.geometry?.coordinates) {
        extendFromCoords(feature.geometry.coordinates);
      }
    }
  }

  if (hasCoords) {
    map.fitBounds(bounds, { padding: 70, maxZoom: 19.5, duration: 0 });
  }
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
    const [zonesRes, plantsRes] = await Promise.all([
      fetch("public/data/zones.geojson"),
      fetch("public/data/plants_enriched.geojson"),
    ]);

    if (!zonesRes.ok) throw new Error(`Failed to load zones.geojson (${zonesRes.status})`);
    if (!plantsRes.ok) throw new Error(`Failed to load plants_enriched.geojson (${plantsRes.status})`);

    const zonesGeojson = await zonesRes.json();
    plantsData = await plantsRes.json();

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
        "circle-color": [
          "match",
          ["get", "status"],
          "Alive",
          "#22c55e",
          "Planned/Seeded",
          "#f59e0b",
          "Dead",
          "#ef4444",
          "#94a3b8",
        ],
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

    updatePlantCount();

    // Wire up interactive UI controls
    document.querySelectorAll(".season-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSeason(map, btn.dataset.season);
      });
    });

    document.querySelectorAll('input[name="status"]').forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        applyStatusFilters(map);
      });
    });

    // Click popups & hover cursor for both plant layers
    const popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: true,
      offset: 12,
    });

    const handlePlantClick = (event) => {
      const feature = event.features?.[0];
      if (!feature) return;
      const coords = feature.geometry.coordinates.slice();
      popup
        .setLngLat(coords)
        .setHTML(buildPopupHtml(feature.properties || {}))
        .addTo(map);
    };

    for (const layerId of ["plants-symbols", "plants-fallback"]) {
      map.on("click", layerId, handlePlantClick);
      map.on("mouseenter", layerId, () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", layerId, () => {
        map.getCanvas().style.cursor = "";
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

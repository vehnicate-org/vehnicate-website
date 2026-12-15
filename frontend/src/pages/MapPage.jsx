import { useEffect, useRef, useState, useCallback } from "react";
import { LogIn, Menu, RotateCw, X } from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import * as h3 from "h3-js";
import "@luomus/leaflet-smooth-wheel-zoom";
import "leaflet-doubletapdrag";
import "leaflet-doubletapdragzoom";
import { supabase } from "../utils/supabase";
import { fetchCityCoverage, getEventColor, haversineKm } from "../utils/cityCoverage";

const H3_RES = 9;


const MAP_CREDITS = [
  ["https://www.openstreetmap.org/copyright", "© OpenStreetMap"],
  ["https://carto.com/attributions", "CARTO"],
].map(([href, name]) => `<a href="${href}" target="_blank" rel="noreferrer">${name}</a>`).join(" · ");
const CITY_SHEET_HANDLE_HEIGHT = 46;
const CITY_SHEET_COLLAPSED_HEIGHT = 96;
const CITY_SHEET_ROW_HEIGHT = 43;
const CITY_SHEET_FOOTER_HEIGHT = 58;
const MIN_ZOOM_FOR_FETCH = 12;
const MAX_DETAIL_CELLS = 40000; // safety valve — skip fetch if viewport would need more cells than this


// ─── H3 helpers ───────────────────────────────────────────────────────────────
function boundsToH3Cells(bounds) {
  const polygon = [
    [bounds.getNorth(), bounds.getWest()],
    [bounds.getNorth(), bounds.getEast()],
    [bounds.getSouth(), bounds.getEast()],
    [bounds.getSouth(), bounds.getWest()],
    [bounds.getNorth(), bounds.getWest()],
  ];
  return h3.polygonToCells(polygon, H3_RES);
}




function estimateH3CellCount(bounds, res) {
  const north = bounds.getNorth(), south = bounds.getSouth();
  const east = bounds.getEast(), west = bounds.getWest();
  const widthKm = haversineKm((north + south) / 2, west, (north + south) / 2, east);
  const heightKm = haversineKm(north, (east + west) / 2, south, (east + west) / 2);
  const areaKm2 = widthKm * heightKm;
  const avgCellAreaKm2 = h3.getHexagonAreaAvg(res, "km2");
  return areaKm2 / avgCellAreaKm2;
}
// ─── IP geolocation (rough, no permission prompt) ────────────────────────────
const DEFAULT_CENTER = [13.05, 80.22]; // Chennai fallback
const DEFAULT_ZOOM = 13;

async function fetchIPLocation(timeoutMs = 2500) {
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch("https://ipwho.is/", { signal: controller.signal });
    const data = await res.json();
    if (data && data.success !== false && typeof data.latitude === "number") {
      return { lat: data.latitude, lon: data.longitude, city: data.city || null };
    }
  } catch (e) {
    console.warn("[ip-geo] falling back to default center:", e);
  } finally {
    clearTimeout(timer);
  }
  return null;
}

// ─── Supabase fetchers ────────────────────────────────────────────────────────
async function fetchEventsSessionInfo(eventIds) {
  if (!eventIds.length) return {};

  const CHUNK_SIZE = 100;
  const chunk = (arr) => {
    const out = [];
    for (let i = 0; i < arr.length; i += CHUNK_SIZE) out.push(arr.slice(i, i + CHUNK_SIZE));
    return out;
  };

  const eventResults = await Promise.all(
    chunk(eventIds).map(async (ids) => {
      const { data, error } = await supabase
        .from("imu_events")
        .select("imu_events_id, session_id, start_time, end_time")
        .in("imu_events_id", ids);
      if (error) { console.error("[supabase] imu_events (session info):", error); return []; }
      return data || [];
    })
  );
  const events = eventResults.flat();

  const sessionIds = [...new Set(events.map((e) => e.session_id))];
  if (!sessionIds.length) return {};

  const sessionResults = await Promise.all(
    chunk(sessionIds).map(async (ids) => {
      const { data, error } = await supabase
        .from("sessions")
        .select("session_id, imu_only")
        .in("session_id", ids);
      if (error) { console.error("[supabase] sessions (imu_only):", error); return []; }
      return data || [];
    })
  );
  const sessions = sessionResults.flat();

  const imuOnlyBySession = {};
  sessions.forEach((s) => { imuOnlyBySession[s.session_id] = s.imu_only; });

  const map = {};
  events.forEach((ev) => {
    map[ev.imu_events_id] = {
      session_id: ev.session_id,
      start_time: ev.start_time,
      end_time: ev.end_time,
      imu_only: imuOnlyBySession[ev.session_id] ?? true,
    };
  });
  return map;
}

// Walk a defect point's event_id array (chronological, oldest → newest) from
// the end, and return the most recent eid whose session has imu_only=false.
// Returns null if every session covering this point is imu_only.
function pickImageEligibleEventId(eventIds, sessionInfoMap) {
  for (let i = eventIds.length - 1; i >= 0; i--) {
    const eid = eventIds[i];
    const info = sessionInfoMap[eid];
    if (info && info.imu_only === false) return eid;
  }
  return null;
}

// Fallback lookup used only when a row has no last_confirmed_at (e.g. a
// point with a single detection, where the backend's "new point" insert
// path doesn't stamp last_confirmed_at).
async function fetchEventDetails(eid) {
  const { data, error } = await supabase
    .from("imu_events")
    .select("start_time, median_speed_mps")
    .eq("imu_events_id", eid)
    .maybeSingle();
  if (error) { console.error("[supabase] event details:", error); return null; }
  return data || null;
}

async function fetchEventsForCells(cells, cachedCells, minConfidencePct) {
  const toFetch = cells.filter((c) => !cachedCells.has(c));
  if (!toFetch.length) return [];

  const CHUNK_SIZE = 100;
  const chunks = [];
  for (let i = 0; i < toFetch.length; i += CHUNK_SIZE) {
    chunks.push(toFetch.slice(i, i + CHUNK_SIZE));
  }

  const results = await Promise.all(
    chunks.map(async (chunk) => {
      let query = supabase
        .from("hexagons")
        .select("h3_index, lat, lon, parameter, event_id, confidence, last_confirmed_at, jerk_values")
        .in("h3_index", chunk);
      if (minConfidencePct === 0) {
        query = query.gte("confidence", 0);
      } else {
        query = query.or(
          `confidence.gte.${minConfidencePct},and(confidence.gte.${minConfidencePct / 100},confidence.lte.1)`,
        );
      }
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    })
  );

  return results.flat();
}

async function fetchFramesForEvents(eventIds) {
  if (!eventIds.length) return {};

  const { data: events, error: evErr } = await supabase
    .from("imu_events")
    .select("imu_events_id, session_id, start_time, end_time")
    .in("imu_events_id", eventIds);
  if (evErr) { console.error("[supabase] imu_events:", evErr); return {}; }

  const map = {};
  await Promise.all(
    (events || []).map(async (ev) => {
      const startMs = new Date(ev.start_time).getTime();
      const endMs   = new Date(ev.end_time).getTime();

      const { data: frames, error: frErr } = await supabase
        .from("frames")
        .select("frame_id, session_id, timestamp_ms, image_path")
        .eq("session_id", ev.session_id)
        .gte("timestamp_ms", startMs - 3500)
        .lte("timestamp_ms", endMs + 1000)
        .order("timestamp_ms", { ascending: true })
        .limit(8);
      if (frErr) { console.error("[supabase] frames:", frErr); return; }

      map[ev.imu_events_id] = (frames || []).map(f => ({
        url: f.image_path,
        timestamp_ms: f.timestamp_ms,
      }));
    })
  );
  return map;
}

async function fetchGlobalLastDetected() {
  const { data, error } = await supabase
    .from("imu_events")
    .select("imu_events_id, start_time, path")
    .order("start_time", { ascending: false })
    .limit(1);
  if (error) { console.error("[supabase] global last-detected:", error); return null; }
  if (!data || !data.length) return null;

  const latestEvent = data[0];
  if (!latestEvent.path || !latestEvent.path.length) return null;

  const [lat, lon] = latestEvent.path[latestEvent.path.length - 1];
  return { eid: latestEvent.imu_events_id, startTime: latestEvent.start_time, lat, lon };
}

async function reverseGeocodeCityLocality(lat, lon) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=16`,
      { headers: { "Accept-Language": "en" } }
    );
    const data = await res.json();
    const a = data.address || {};
    const city =
      a.city || a.town || a.village || a.county || a.state ||
      data.display_name?.split(",")[0] || null;          // null instead of "Unknown"
    const locality =
      a.suburb || a.neighbourhood || a.locality || a.road || a.residential || null;
    return { city, locality };
  } catch (e) {
    console.error("[reverse-geocode]", e);
    return { city: null, locality: null };
  }
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

function formatISTDate(utcDateInput) {
  const utcMs = new Date(utcDateInput).getTime();
  const ist = new Date(utcMs + IST_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  const month = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" }).format(ist);
  const hour = ist.getUTCHours();
  const hour12 = hour % 12 || 12;
  const period = hour >= 12 ? "PM" : "AM";
  return `${month} ${pad(ist.getUTCDate())}, ${ist.getUTCFullYear()} ` +
         `${hour12}:${pad(ist.getUTCMinutes())} ${period} IST`;
}

function applyWatermark(url, timestamp_ms, rotation = 0) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const rad = (rotation * Math.PI) / 180;
      const sin = Math.abs(Math.sin(rad));
      const cos = Math.abs(Math.cos(rad));
      const W = Math.round(img.width * cos + img.height * sin);
      const H = Math.round(img.width * sin + img.height * cos);

      const canvas = document.createElement("canvas");
      canvas.width  = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      ctx.translate(W / 2, H / 2);
      ctx.rotate(rad);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      const dt = new Date(timestamp_ms);
      const pad = (n) => String(n).padStart(2, "0");
      const dtStr =
        `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ` +
        `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}.` +
        String(dt.getMilliseconds()).padStart(3, "0");
      const lines = [dtStr, "captured by vehnicate"];

      let fontSize = Math.round(H * 0.035);
      const minFont = 12;
      const maxLineW = W * 0.45;
      ctx.font = `${fontSize}px monospace`;
      while (fontSize > minFont) {
        const widest = Math.max(...lines.map(l => ctx.measureText(l).width));
        if (widest <= maxLineW) break;
        fontSize -= 2;
        ctx.font = `${fontSize}px monospace`;
      }

      const lineH   = fontSize * 1.35;
      const padding = 20;
      const offsets = [[2,2],[-2,-2],[2,-2],[-2,2],[0,2],[2,0],[-2,0],[0,-2]];

      ctx.font      = `${fontSize}px monospace`;
      ctx.textBaseline = "top";

      lines.forEach((line, i) => {
        const y = padding + i * lineH;
        ctx.fillStyle = "rgba(0,0,0,0.9)";
        offsets.forEach(([ox, oy]) => ctx.fillText(line, padding + ox, y + oy));
        ctx.fillStyle = "white";
        ctx.fillText(line, padding, y);
      });

      resolve(canvas.toDataURL("image/jpeg", 0.88));
    };
    img.onerror = () => resolve(url);
    img.src = url;
  });
}
async function buildImagePopupHTML(row, param, frames, rotation = 0, opts = {}) {
  const color = getEventColor(param);
  const eid   = opts.eid; // the eligible (imu_only=false) event whose frames these are, or undefined
  const tsStr = frames.length > 0
    ? (() => {
        const d = new Date(frames[0].timestamp_ms);
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} `+
              `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      })()
    : null;

  const processed = await Promise.all(
    frames.slice(0, 8).map(f => applyWatermark(f.url, f.timestamp_ms, rotation))
  );

  let html = `<div style="font-family:monospace;max-width:500px;">`;
  html += `
    <div style="border-left:3px solid ${color};padding:8px 12px;
      margin-bottom:10px;background:rgba(255,255,255,0.04);border-radius:0 6px 6px 0;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        ${tsStr
          ? `<span style="font-size:11px;color:#ccc;">${tsStr}</span>`
          : `<span style="font-size:11px;color:#ccc;">${eid ? `Event ${eid}` : "No verified footage"}</span>`}
        <div style="display:flex;align-items:center;gap:6px;">
          <span style="font-size:12px;font-weight:700;color:${color};
            background:rgba(0,0,0,0.3);padding:2px 8px;border-radius:99px;">
            ⬡ ${param.toFixed(3)}
          </span>
          ${eid ? `
          <button onclick="window.vehnicateRotateFrame && window.vehnicateRotateFrame('${eid}')"
            title="Rotate frames 90°"
            style="background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.15);
              border-radius:6px;width:26px;height:26px;display:flex;align-items:center;
              justify-content:center;cursor:pointer;padding:0;flex-shrink:0;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#e0e0e0"
              stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-2.85-6.6"/>
              <polyline points="21 3 21 9 15 9"/>
            </svg>
          </button>` : ``}
        </div>
      </div>`;

  if (processed.length > 0) {
    html += `<div style="display:flex;gap:8px;overflow-x:auto;padding-bottom:6px;
      scrollbar-width:thin;scrollbar-color:#fff transparent;">`;
    for (const dataUrl of processed) {
      html += `<img src="${dataUrl}" style="height:120px;border-radius:6px;flex-shrink:0;
        object-fit:cover;cursor:pointer;" onclick="window.open('${dataUrl}','_blank')"/>`;
    }
    html += `</div>`;
  } else {
    html += `<div style="font-size:11px;color:#555;font-style:italic;">
      ${eid ? "No frames" : "No verified footage available for this defect yet"}
    </div>`;
  }

  html += `</div></div>`;
  return html;
}

function buildHoverHTML(row, param, lastDetectedStr, medianSpeedMps) {
  const color = getEventColor(param);
  const jerkValues = Array.isArray(row.jerk_values)
    ? row.jerk_values.map(Number).filter(Number.isFinite)
    : [];
  const maximumJerk = jerkValues.length
    ? Math.max(...jerkValues).toFixed(5)
    : "—";
  const medianSpeedKmph = medianSpeedMps != null && Number.isFinite(Number(medianSpeedMps))
    ? (Number(medianSpeedMps) * 3.6).toFixed(2)
    : "—";

  return `
    <div style="font-family:monospace;font-size:12px;min-width:200px;">

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="color:#ccc;font-weight:600;">Latitude</span>
        <span style="color:#fff;">${row.lat}</span>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="color:#ccc;font-weight:600;">Longitude</span>
        <span style="color:#fff;">${row.lon}</span>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="color:#ccc;font-weight:600;">Last detected</span>
        <span style="color:#fff;">${lastDetectedStr || "…"}</span>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="color:#ccc;font-weight:600;">Intensity</span>
        <span style="font-weight:700;color:${color};">${param.toFixed(3)}</span>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="color:#ccc;font-weight:600;">Median speed (kmph)</span>
        <span style="color:#fff;">${medianSpeedKmph}</span>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="color:#ccc;font-weight:600;">Maximum jerk (m/s^3)</span>
        <span style="color:#fff;">${maximumJerk}</span>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span style="color:#ccc;font-weight:600;">Detections</span>
        <span style="color:#2cc4b9;font-weight:700;">${(row.event_id || []).length}</span>
      </div>

    </div>`;
}
// Too much ground in view to load the road defects for?
function viewTooWide(map) {
  return map.getZoom() < MIN_ZOOM_FOR_FETCH || estimateH3CellCount(map.getBounds(), H3_RES) > MAX_DETAIL_CELLS;
}

// The phone menu's paper, from a ball to flat (played backwards to close). It only opens
// out and closes up: no turning or swaying.
const CRUMPLE_FRAMES = [
  [0, "scale(0.34, 0.14)", "28% 12%, 45% 4%, 68% 10%, 84% 20%, 94% 42%, 86% 62%, 78% 84%, 58% 96%, 36% 90%, 18% 78%, 6% 54%, 14% 30%"],
  [26, "scale(0.6, 0.4)", "10% 8%, 38% 0%, 62% 9%, 96% 3%, 86% 30%, 100% 58%, 84% 92%, 60% 84%, 40% 100%, 8% 90%, 17% 60%, 0% 34%"],
  [50, "scale(0.84, 0.7)", "2% 4%, 34% 5%, 66% 0%, 97% 5%, 93% 33%, 100% 66%, 92% 98%, 66% 94%, 33% 100%, 4% 95%, 8% 66%, 0% 33%"],
  [74, "scale(0.96, 0.92)", "0% 1%, 34% 0%, 66% 2%, 100% 0%, 98% 33%, 100% 66%, 99% 100%, 66% 98%, 34% 100%, 0% 99%, 2% 66%, 0% 33%"],
  [100, "scale(1, 1)", "0% 0%, 34% 0%, 66% 0%, 100% 0%, 100% 33%, 100% 66%, 100% 100%, 66% 100%, 34% 100%, 0% 100%, 0% 66%, 0% 33%"],
].map(([at, transform, outline]) => `${at}% { visibility: visible; transform: ${transform}; clip-path: polygon(${outline}); }`).join(" ");

// ─── Styles ───────────────────────────────────────────────────────────────────
const styles = `
  @import url('https://fonts.googleapis.com/css2?family=Ledger&display=swap');

  /* Fixed to what the browser really shows: 100vh on a phone includes the part behind the
     browser's toolbar, which is where the city sheet used to end up. */
  #rdm-container {
    position: fixed;
    inset: 0;
    height: 100vh;
    height: 100dvh;
    overflow: hidden;
    isolation: isolate;
    background: #101010;
  }
  /* the ground colour of the basemap, for the moments before a tile arrives */
  #rdm-container #rdm-map { background: #101010; }
  #rdm-container.theme-light, #rdm-container.theme-light #rdm-map { background: #e6e6e6; }

  #rdm-map {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  #rdm-zoom-hint {
    position: absolute;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    padding: 8px 18px;
    border-radius: 16px;
    background: rgba(20,20,30,0.9);
    backdrop-filter: blur(14px);
    border: 1px solid #1fa89f;
    color: #fff;
    font-size: 12.5px;
    z-index: 1001;   /* over #rdm-legend and #rdm-filter-panel (both 999) */
    pointer-events: none;
    white-space: nowrap;
    font-weight: 600;
  }
  #rdm-map .leaflet-tile-pane {
    transition: filter 0.75s ease;
    filter: grayscale(1) brightness(0.78);
  }
  #rdm-container.theme-light #rdm-map .leaflet-tile-pane {
    filter: invert(1) hue-rotate(180deg) brightness(1.04) contrast(0.92) saturate(0.85) grayscale(1);
  }
  #rdm-map .leaflet-labels-pane {
    filter: none;
  }
  #rdm-container.theme-light #rdm-map .leaflet-labels-pane {
    filter: invert(1);
  }

  #rdm-iris-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 8000;
    overflow: hidden;
    clip-path: circle(0% at 50% 50%);
    will-change: clip-path;
  }

  /* ── Map credits: a quiet line of text, as on the game's map ── */
  #rdm-container .leaflet-control-attribution {
    margin: 0;
    padding: 3px 8px;
    background: none;
    box-shadow: none;
    color: #fff;
    font: 10px/1.2 ui-monospace, SFMono-Regular, Consolas, monospace;
    white-space: nowrap;
    text-shadow: 0 0 3px #000;
  }
  #rdm-container.theme-light .leaflet-control-attribution { color: #000; text-shadow: 0 0 3px #fff; }
  #rdm-container .leaflet-control-attribution a { color: inherit; text-decoration: none; }
  #rdm-container .leaflet-control-attribution a:hover,
  #rdm-container .leaflet-control-attribution a:focus-visible { text-decoration: underline; }

  /* ── Watermark — sits above the leaflet attribution, left of the filter panel ── */
  #rdm-watermark {
    position: absolute;
    top: 20px;
    left: 50%;
    transform: translateX(-50%);
    font-family: 'Ledger', serif;
    font-size: 22px;
    letter-spacing: 1px;
    pointer-events: auto;
    cursor: pointer;
    text-decoration: none;
    z-index: 999;
    white-space: nowrap;
    height: 48px;
    display: flex;
    align-items: center;
    padding: 0 20px;
    border-radius: 20px;
    
    /* Dark theme: solid black bubble, white text */
    background: rgba(255, 255, 255, 0.92);
    color: #1a1a22;
    border: 1px solid rgba(0, 0, 0, 0.10);
    backdrop-filter: blur(16px);
    
    transition: background 0.3s ease, color 0.3s ease, border-color 0.3s ease;
  }

  /* Light theme: solid white bubble, dark text */
  .theme-light #rdm-watermark {
    background: rgba(0, 0, 0, 0.85);
    color: white;
    border: 1px solid rgba(255, 255, 255, 0.12);
  }

  /* ── Last-detected badge — desktop: horizontally centred, vertically aligned with search ── */
  #rdm-last-detected {
    position: absolute;
    top: 76px;               /* 20px top + 48px watermark + 8px gap */
    left: 50%;
    transform: translateX(-50%);
    padding: 6px 18px;
    border-radius: 18px;
    background: rgba(255, 255, 255, 0.15);
    backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.22);
    z-index: 999;
    pointer-events: auto;
    white-space: nowrap;
    font-size: 11.5px;
    font-weight: 500;
    color: rgba(255, 255, 255, 0.85);
    letter-spacing: 0.2px;
    display: flex;
    align-items: center;
    transition: background 0.3s ease, border-color 0.3s ease, color 0.3s ease;
    cursor: pointer;
    text-align: center;
    font: inherit;
    font-size: 11.5px;
  }
  #rdm-last-detected b { color: #fff; font-weight: 700; }

  /* ── Search wrapper ── */
  #rdm-search-wrap {
    position: absolute;
    top: 20px;
    left: 20px;
    width: 340px;
    z-index: 1001;
  }

  #rdm-search-box {
    width: 100%;
    height: 48px;
    display: flex;
    align-items: center;
    padding-left: 58px;
    padding-right: 16px;
    background: rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(18px);
    border-radius: 20px;
    position: relative;
    box-shadow: 0 8px 30px rgba(0,0,0,0.25);
    transition: background 0.3s ease;
  }
  #rdm-search-box::before {
    content: "";
    position: absolute;
    inset: -2px;
    border-radius: 22px;
    background: #1fa89f;
    -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
    -webkit-mask-composite: xor;
    mask-composite: exclude;
    pointer-events: none;
    z-index: 0;
  }
  #rdm-search-box::after {
    content: "";
    position: absolute;
    left: 5px;
    width: 46px;
    height: 46px;
    background: url('/hn-logo_light.png') no-repeat center;
    background-size: contain;
    border-radius: 14px;
    z-index: 1;
    transition: background-image 0.3s ease;
  }
  #rdm-search-input {
    width: 100%;
    border: none;
    outline: none;
    background: transparent;
    color: white;
    font-size: 14px;
    font-weight: 500;
    caret-color: #2cc4b9;
    position: relative;
    z-index: 2;
  }
  #rdm-search-input::placeholder { color: rgba(255, 255, 255, 0.55); }

  /* Dropdown */
  #rdm-dropdown {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    right: 0;
    background: rgba(20, 20, 30, 0.96);
    backdrop-filter: blur(16px);
    border-radius: 16px;
    overflow: hidden;
    box-shadow: 0 8px 25px rgba(0,0,0,0.5);
    border: 1px solid rgba(255, 255, 255, 0.12);
    transition: background 0.3s ease, border-color 0.3s ease;
  }
  .rdm-result {
    padding: 11px 18px;
    color: rgba(255, 255, 255, 0.85);
    font-size: 13px;
    cursor: pointer;
    transition: background 0.2s;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rdm-result:hover { background: rgba(31, 168, 159, 0.18); color: white; }

  /* ── Covered cities ── */
  #rdm-city-nav {
    position: absolute;
    top: 80px;
    left: 20px;
    z-index: 1000;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: fit-content;
    max-height: calc(100% - 100px);
    overflow-y: auto;
    overflow-x: hidden;
    padding: 0;
    background: transparent;
    border: 0;
    box-shadow: none;
    scrollbar-width: none;
    -ms-overflow-style: none;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    align-items: flex-start;
  }
  #rdm-city-nav::-webkit-scrollbar { display: none; }
  #rdm-city-nav.has-more-cities {
    max-height: min(544px, calc(100% - 100px));
    scrollbar-width: thin;
    scrollbar-color: #fff transparent;
    -ms-overflow-style: auto;
  }
  #rdm-city-nav.has-more-cities::-webkit-scrollbar {
    display: block;
    width: 6px;
  }
  #rdm-city-nav.has-more-cities::-webkit-scrollbar-track { background: transparent; }
  #rdm-city-nav.has-more-cities::-webkit-scrollbar-thumb {
    background: #fff;
    border-radius: 99px;
  }
  .rdm-city-bubble {
    box-sizing: border-box;
    width: max-content;
    max-width: none;
    flex: 0 0 auto;
    min-height: 38px;
    padding: 8px 15px;
    border-radius: 99px;
    background: rgba(20, 20, 30, 0.88);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.2);
    box-shadow: 0 5px 18px rgba(0, 0, 0, 0.25);
    color: rgba(255, 255, 255, 0.9);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.2s, border-color 0.2s, transform 0.2s;
  }
  .rdm-city-bubble:hover {
    background: rgba(31, 168, 159, 0.3);
    border-color: rgba(31, 168, 159, 0.75);
    transform: translateX(2px);
  }
  .theme-light .rdm-city-bubble {
    background: rgba(18, 18, 28, 0.88);
    border-color: rgba(255, 255, 255, 0.2);
  }
  .rdm-city-sheet-message {
    padding: 9px 0;
    color: rgba(255, 255, 255, 0.65);
    font-size: 12px;
  }
  #rdm-city-sheet { display: none; }

  /* ── Top-right control row (desktop) ── */
  #rdm-controls-row {
    position: absolute;
    top: 20px;
    right: 20px;
    z-index: 1000;
    display: flex;
    align-items: center;
    gap: 10px;
  }

  /* Under the refresh button. Teal crumpled paper: grey folds blended over the colour. */
  #rdm-sign-in {
    position: absolute;
    top: calc(100% + 10px);
    right: 0;
    height: 42px;
    padding: 0 18px;
    border-radius: 22px;
    background-color: #1fa89f;
    background-image: url('/crinkle.svg');
    background-size: 100% 100%;
    background-blend-mode: overlay;
    border: 1px solid rgba(255, 255, 255, 0.35);
    color: #1b2223;
    font-size: 13px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    white-space: nowrap;
    flex-shrink: 0;
    transition: filter 0.2s ease, transform 0.2s ease;
  }
  #rdm-sign-in:hover {
    filter: brightness(0.9);
    transform: translateY(-1px);
  }

  #rdm-menu { display: none; } /* (phones only) */

  /* ── Theme toggle ── */
  #rdm-theme-toggle {
    position: relative;
    width: 32px;
    height: 58px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.28);
    cursor: pointer;
    flex-shrink: 0;
    padding: 4px;
    box-sizing: border-box;
    transition: border-color 0.3s ease, background 0.3s ease;
  }
  #rdm-theme-toggle:hover { border-color: rgba(31, 168, 159, 0.7); }
  #rdm-theme-track-icon-top,
  #rdm-theme-track-icon-bottom {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    width: 13px;
    height: 13px;
    pointer-events: none;
    transition: opacity 0.25s ease;
  }
  #rdm-theme-track-icon-top { top: 7px; opacity: 0.45; }
  #rdm-theme-track-icon-bottom { bottom: 7px; opacity: 0.25; }
  .theme-light #rdm-theme-track-icon-top { opacity: 0.25; }
  .theme-light #rdm-theme-track-icon-bottom { opacity: 0.45; }
  #rdm-theme-knob {
    position: absolute;
    left: 4px;
    right: 4px;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: linear-gradient(135deg, #2a2a38, #1a1a24);
    border: 1px solid rgba(255, 255, 255, 0.12);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 8px rgba(0,0,0,0.4);
    transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1), background 0.32s ease;
    transform: translateY(26px);
  }
  .theme-light #rdm-theme-knob {
    transform: translateY(0);
    background: linear-gradient(135deg, #fff7d6, #ffe89e);
    border: 1px solid rgba(250, 204, 21, 0.5);
  }
  #rdm-theme-knob svg { width: 15px; height: 15px; }

  /* ── Refresh button ── */
  #rdm-refresh {
    height: 42px;
    padding: 0 16px;
    border-radius: 22px;
    background: rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.28);
    color: #fff;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 6px;
    transition: border-color 0.2s, background 0.3s ease, color 0.3s ease;
    white-space: nowrap;
    flex-shrink: 0;
  }
  #rdm-refresh:hover { background: rgba(255, 255, 255, 0.28); border-color: rgba(31, 168, 159, 0.7); }
  #rdm-refresh:disabled { opacity: 0.5; cursor: not-allowed; }
  #rdm-refresh .spin { display: inline-block; animation: rdm-spin 0.8s linear infinite; }
  @keyframes rdm-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

  /* ── Filter panel (DESKTOP) ── */
  #rdm-filter-panel {
    position: absolute;
    top: 142px;             /* clear of the sign-in button */
    right: 20px;
    width: 220px;
    z-index: 999;
    padding: 12px 16px 14px;
    border-radius: 18px;
    background: rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.28);
    transition: background 0.3s ease, border-color 0.3s ease;
  }
  #rdm-filter-title { display: none; }
  #rdm-filter-value-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 8px;
  }
  #rdm-filter-label {
    font-size: 12.5px;
    color: rgba(255, 255, 255, 0.88);
    font-weight: 500;
    transition: color 0.3s ease;
  }
  #rdm-filter-value {
    font-size: 13px;
    font-weight: 700;
    color: #2cc4b9;
  }
  /* Desktop slider — horizontal */
  #rdm-filter-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    border-radius: 99px;
    outline: none;
    cursor: pointer;
    transition: background 0.3s ease;
  }
  #rdm-filter-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #1fa89f;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(31, 168, 159, 0.5);
    border: 2px solid rgba(255,255,255,0.9);
  }
  #rdm-filter-slider::-moz-range-thumb {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #1fa89f;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(31, 168, 159, 0.5);
    border: 2px solid rgba(255,255,255,0.9);
  }
  #rdm-filter-bounds {
    display: flex;
    justify-content: space-between;
    margin-top: 4px;
    font-size: 10px;
    color: rgba(255, 255, 255, 0.45);
    transition: color 0.3s ease;
  }
  #rdm-filter-disabled-note {
    font-size: 11px;
    color: rgba(255, 255, 255, 0.5);
    font-style: italic;
    margin-top: 2px;
    transition: color 0.3s ease;
  }

  /* ── Legend ── */
  #rdm-legend {
    position: absolute;
    bottom: 24px;
    left: 20px;
    z-index: 999;
    padding: 12px 16px 10px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.28);
    transition: background 0.3s ease, border-color 0.3s ease;
  }
  #rdm-legend-track-row { display: flex; align-items: center; }
  #rdm-legend-track-row svg { display: block; }
  #rdm-legend-captions {
    display: flex;
    justify-content: space-between;
    margin-top: 5px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: rgba(255, 255, 255, 0.75);
    transition: color 0.3s ease;
  }

  /* ══════════════════════════════════════════════════
     LIGHT THEME OVERRIDES
     ══════════════════════════════════════════════════ */
  .theme-light #rdm-last-detected { background: rgba(18,18,28,0.76); border: 1px solid rgba(0,0,0,0.14); color: rgba(255,255,255,0.82); }
  .theme-light #rdm-last-detected b { color: #fff; }
  .theme-light #rdm-search-box { background: rgba(18,18,28,0.82); box-shadow: 0 8px 30px rgba(0,0,0,0.18); }
  .theme-light #rdm-search-box::after { background-image: url('/hn-logo_light.png'); }
  .theme-light #rdm-search-input { color: #fff; }
  .theme-light #rdm-dropdown { background: rgba(18,18,28,0.96); border: 1px solid rgba(255,255,255,0.1); }
  .theme-light .rdm-result { color: rgba(255,255,255,0.85); }
  .theme-light .rdm-result:hover { color: #fff; }
  .theme-light #rdm-theme-toggle { background: rgba(18,18,28,0.82); border: 1px solid rgba(0,0,0,0.18); }
  .theme-light #rdm-theme-toggle:hover { border-color: rgba(31, 168, 159, 0.7); }
  .theme-light #rdm-refresh { background: rgba(18,18,28,0.82); border: 1px solid rgba(0,0,0,0.18); color: #fff; }
  .theme-light #rdm-refresh:hover { background: rgba(18,18,28,0.92); border-color: rgba(31, 168, 159, 0.7); }
  .theme-light #rdm-filter-panel { background: rgba(18,18,28,0.82); border: 1px solid rgba(0,0,0,0.18); }
  .theme-light #rdm-filter-title { color: rgba(255,255,255,0.55); }
  .theme-light #rdm-filter-label { color: rgba(255,255,255,0.88); }
  .theme-light #rdm-filter-slider { background: rgba(255,255,255,0.2); }
  .theme-light #rdm-filter-bounds { color: rgba(255,255,255,0.4); }
  .theme-light #rdm-filter-disabled-note { color: rgba(255,255,255,0.45); }
  .theme-light #rdm-legend { background: rgba(18,18,28,0.82); border: 1px solid rgba(0,0,0,0.18); }
  .theme-light #rdm-legend-captions { color: rgba(255,255,255,0.75); }

  /* ══════════════════════════════════════════════════
     MOBILE OVERRIDES  ≤ 640px
     Everything here is mobile-only. Desktop unchanged.
     ══════════════════════════════════════════════════ */
  @media (max-width: 640px) {

    /* ── Hide Leaflet zoom buttons on mobile ── */
    .leaflet-control-zoom { display: none !important; }

    /* ── Watermark — top row, level with the menu button ── */
    #rdm-watermark {
      font-size: 16px;
      height: 32px;
      padding: 0 12px;
      border-radius: 12px;
      top: 18px;
      bottom: auto;
      left: 50%;
      transform: translateX(-50%);
    }

    /* ════════════════════════════════════════════════
       TOP BAR LAYOUT (mobile)
       ┌────────────────────────────────────────────┐
       │                [vehnicate]             [☰] │
       │ [search__________________________________] │
       │ [last-detected___________________________] │
       └────────────────────────────────────────────┘
       ════════════════════════════════════════════════ */

    /* Refresh, theme and sign-in are in the menu; the legend has no room here */
    #rdm-controls-row,
    #rdm-legend { display: none; }

    #rdm-menu {
      display: block;
      position: absolute;
      top: 14px;
      right: 12px;
      z-index: 1003;
    }
    #rdm-menu-button,
    #rdm-menu-sheet {
      background-color: #1fa89f;
      background-image: url('/crinkle.svg');
      background-size: 100% 100%;
      background-blend-mode: overlay;
      border: 1px solid rgba(255, 255, 255, 0.35);
      color: #1b2223;
    }
    #rdm-menu-button {
      display: grid;
      place-items: center;
      width: 40px;
      height: 40px;
      padding: 0;
      border-radius: 14px;
      cursor: pointer;
    }

    /* A crumpled sheet: a ball at the button that opens out flat, and is scrunched up again */
    #rdm-menu { filter: drop-shadow(0 8px 14px rgba(0, 0, 0, 0.35)); }
    #rdm-menu-sheet {
      position: absolute;
      top: 48px;
      right: 0;
      display: grid;
      width: 76px;
      padding: 4px 0;
      border-radius: 14px;
      overflow: hidden;
      background-size: 170px 96px;
      transform-origin: 74% 0;
      visibility: hidden;
    }
    /* the deep creases it has while crumpled */
    #rdm-menu-sheet::before {
      content: "";
      position: absolute;
      inset: 0;
      background: url('/crinkle.svg') 0 0 / 62px 44px;
      mix-blend-mode: hard-light;
      opacity: 0;
      pointer-events: none;
    }
    #rdm-menu-sheet.is-open { visibility: visible; animation: rdm-uncrumple 0.55s linear; }
    #rdm-menu-sheet.is-open::before { animation: rdm-uncrumple-creases 0.55s linear; }
    #rdm-menu-sheet.is-open > * { animation: rdm-uncrumple-words 0.55s linear; }
    #rdm-menu-sheet.is-closed { animation: rdm-crumple 0.4s linear reverse; }
    #rdm-menu-sheet.is-closed::before { animation: rdm-crumple-creases 0.4s linear reverse; }
    #rdm-menu-sheet.is-closed > * { animation: rdm-crumple-words 0.4s linear reverse; }
    ${["uncrumple", "crumple"].map((name) => `
    @keyframes rdm-${name} { ${CRUMPLE_FRAMES} }
    @keyframes rdm-${name}-creases { 0%, 24% { opacity: 1; } 50% { opacity: 0.7; } 74% { opacity: 0.3; } 100% { opacity: 0; } }
    @keyframes rdm-${name}-words { 0%, 30% { opacity: 0; } 74%, 100% { opacity: 1; } }`).join("")}
    @media (prefers-reduced-motion: reduce) {
      #rdm-menu-sheet, #rdm-menu-sheet::before, #rdm-menu-sheet > * { animation: none !important; }
    }
    #rdm-menu-sheet > * {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 58px;
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: 600 12px Inter, system-ui, sans-serif;
      text-decoration: none;
      cursor: pointer;
    }
    #rdm-menu-sheet > * + * { border-top: 1px solid rgba(27, 34, 35, 0.22); }
    #rdm-menu-sheet > *:active { background: rgba(255, 255, 255, 0.22); }
    #rdm-menu-sheet svg { width: 19px; height: 19px; stroke: currentColor; stroke-width: 2; }
    #rdm-menu-sheet .spin { animation: rdm-spin 0.8s linear infinite; }

    /* Search wrap — full width, under the badge and menu button */
    #rdm-search-wrap {
      position: absolute;
      top: 64px;      /* 14px + 40px (menu button) + 10px gap */
      left: 12px;
      right: 12px;
      width: auto;
      transform: none;
    }

    #rdm-search-box {
      height: 40px;
      border-radius: 14px;
      padding-left: 50px;
      padding-right: 12px;
    }
    #rdm-search-box::before { border-radius: 16px; }
    #rdm-search-box::after {
      width: 38px;
      height: 38px;
      left: 4px;
      border-radius: 10px;
    }
    #rdm-search-input { font-size: 13px; }

    /* Dropdown stays below search */
    #rdm-dropdown { border-radius: 12px; }

    #rdm-city-nav { display: none; }
    #rdm-city-sheet {
      position: absolute;
      z-index: 1002;
      left: 0;
      right: 0;
      bottom: 0;
      display: block;
      box-sizing: border-box;
      padding: 0 14px calc(8px + env(safe-area-inset-bottom));
      border: 1px solid rgba(255, 255, 255, 0.18);
      border-bottom: 0;
      border-radius: 20px 20px 0 0;
      background: #14141e;
      box-shadow: 0 -8px 30px rgba(0, 0, 0, 0.3);
      overflow: hidden;
      transition: height 240ms cubic-bezier(0.2, 0.75, 0.25, 1);
      touch-action: none;
    }
    #rdm-city-sheet.is-dragging { transition: none; }
    #rdm-city-sheet.is-expanded { display: flex; flex-direction: column; }
    #rdm-city-sheet.is-bouncing {
      transition: height 420ms cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    .theme-light #rdm-city-sheet {
      background: #12121c;
      border-color: rgba(0, 0, 0, 0.14);
    }
    .rdm-city-sheet-handle {
      display: flex;
      flex-direction: column;
      gap: 7px;
      width: 100%;
      height: 46px;
      flex: none;
      align-items: center;
      justify-content: center;
      color: rgba(255, 255, 255, 0.82);
      font-size: 12px;
      font-weight: 600;
      padding: 0;
      border: 0;
      background: transparent;
      cursor: grab;
      touch-action: none;
    }
    .rdm-city-sheet-handle:active { cursor: grabbing; }
    .rdm-city-sheet-grip {
      width: 42px;
      height: 5px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.65);
    }
    .rdm-city-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 9px;
      flex: 0 1 auto;
      min-height: 0;
      align-content: start;
      align-items: start;
      justify-items: start;
      overflow-y: auto;
      padding-bottom: 4px;
    }
    #rdm-city-sheet.is-expanded .rdm-city-grid { flex: 1 1 auto; }
    .rdm-city-grid .rdm-city-bubble {
      min-width: 0;
      min-height: 34px;
      height: 34px;
      justify-self: start;
      align-self: start;
      padding: 7px 6px;
      font-size: 11px;
      white-space: nowrap;
      text-overflow: ellipsis;
      overflow: hidden;
    }
    .rdm-city-sheet-message {
      grid-column: 1 / -1;
      text-align: center;
    }
    .rdm-city-sheet-footer {
      display: none;
      flex: 0 0 auto;
      padding: 10px 2px 2px;
      border-top: 1px solid rgba(255, 255, 255, 0.12);
      color: rgba(255, 255, 255, 0.72);
      font-size: 11px;
      line-height: 1.45;
      text-align: center;
    }
    #rdm-city-sheet.is-expanded .rdm-city-sheet-footer { display: block; }
    .rdm-city-sheet-footer a {
      color: #2cc4b9;
      font-weight: 600;
      text-decoration: none;
    }
    .rdm-city-sheet-footer a:hover { color: #8be6de; }

    /* Last-detected — below search bar, same left edge */
    #rdm-last-detected {
      top: 114px;           /* 64px (search top) + 40px (search height) + 10px gap */
      left: 12px;
      right: 12px;
      height: auto;
      line-height: 1.4;
      transform: none;
      padding: 5px 12px;
      border-radius: 12px;
      font-size: 10.5px;
      white-space: normal;
      text-align: left;
      display: block;
      text-align: left;
    }

    /* ════════════════════════════════════════════════
       CONFIDENCE FILTER — horizontal slider, bottom-right
       sits adjacent to legend, same row, above leaflet attribution
       ════════════════════════════════════════════════ */
    #rdm-filter-panel {
      top: auto;
      bottom: 122px;   /* sheet (96px), then the map credits */
      right: 12px;
      left: auto;
      width: 150px;
      padding: 10px 14px 10px;
      border-radius: 16px;
      z-index: 999;
    }

    #rdm-filter-title { display: none; }

    #rdm-filter-value-row {
      display: flex;
      flex-direction: row;
      justify-content: space-between;
      align-items: baseline;
      gap: 0;
      margin-bottom: 6px;
    }
    #rdm-filter-label {
      font-size: 10px;
      color: rgba(255,255,255,0.6);
      white-space: nowrap;
    }
    #rdm-filter-value { font-size: 12px; }

    /* Horizontal slider — same as desktop */
    #rdm-filter-slider {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 4px;
      writing-mode: horizontal-tb;
      direction: ltr;
    }
    #rdm-filter-slider::-webkit-slider-thumb { width: 14px; height: 14px; }
    #rdm-filter-slider::-moz-range-thumb { width: 14px; height: 14px; }

    #rdm-filter-bounds {
      flex-direction: row;
      justify-content: space-between;
      align-items: center;
      margin-top: 4px;
      font-size: 9px;
      gap: 0;
    }

    /* Zoom hint — above the confidence panel; the opened sheet covers it */
    #rdm-zoom-hint { bottom: 222px; }

    .leaflet-bottom.leaflet-right {
      position: fixed !important;
      right: 0 !important;
      bottom: 100px !important;
      left: auto !important;
      z-index: 1001 !important;
    }

    /* Popup tweaks */
    .leaflet-popup { max-width: 92vw !important; }
    .leaflet-popup-content-wrapper { max-width: 92vw !important; }
    .leaflet-popup-content { margin: 10px !important; }
  }

  /* ── Leaflet popup / tooltip (always dark) ── */
  .leaflet-popup-content-wrapper {
    background: #12121a !important;
    border: 1px solid rgba(255,255,255,0.1) !important;
    border-radius: 10px !important;
    box-shadow: 0 8px 32px rgba(0,0,0,0.6) !important;
    color: #e0e0e0 !important;
    padding: 0 !important;
  }
  .leaflet-popup-content { margin: 14px !important; }
  .leaflet-popup-tip { background: #12121a !important; }
  .leaflet-popup-close-button { color: #aaa !important; font-size: 18px !important; top: 6px !important; right: 8px !important; }
  .leaflet-tooltip {
    background: rgba(10,10,18,0.97) !important;
    border: 1px solid rgba(255,255,255,0.15) !important;
    border-radius: 8px !important;
    color: #fff !important;
    box-shadow: 0 4px 16px rgba(0,0,0,0.6) !important;
    padding: 8px 12px !important;
  }
  .leaflet-tooltip-top:before { border-top-color: rgba(255,255,255,0.15) !important; }
  .leaflet-popup-content div::-webkit-scrollbar { height: 4px; }
  .leaflet-popup-content div::-webkit-scrollbar-track { background: transparent; }
  .leaflet-popup-content div::-webkit-scrollbar-thumb { background: #fff; border-radius: 99px; }

  /* ── Search-result pin pulse ── */
  .rdm-search-pin-wrap { position: relative; width: 26px; height: 26px; }
  .rdm-search-pin-pulse {
    position: absolute;
    top: 3px; left: 3px;
    width: 20px; height: 20px;
    border-radius: 50%;
    background: rgba(31, 168, 159, 0.4);
    animation: rdm-pin-pulse 1.8s ease-out infinite;
  }
  @keyframes rdm-pin-pulse {
    0%   { transform: scale(0.5); opacity: 0.9; }
    100% { transform: scale(2.2); opacity: 0; }
  }
  .theme-light #rdm-search-input::placeholder { color: rgba(255, 255, 255, 0.45); }
`;

// ─── Sun / Moon icons ──────────────────────────────────────────────────────────
function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#facc15" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4.2" />
      <line x1="12" y1="2.5" x2="12" y2="5" />
      <line x1="12" y1="19" x2="12" y2="21.5" />
      <line x1="4.2" y1="4.2" x2="6" y2="6" />
      <line x1="18" y1="18" x2="19.8" y2="19.8" />
      <line x1="2.5" y1="12" x2="5" y2="12" />
      <line x1="19" y1="12" x2="21.5" y2="12" />
      <line x1="4.2" y1="19.8" x2="6" y2="18" />
      <line x1="18" y1="6" x2="19.8" y2="4.2" />
    </svg>
  );
}
function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="#c4b5fd" stroke="#c4b5fd" strokeWidth="1" strokeLinejoin="round">
      <path d="M20.5 14.2c-1.1.45-2.3.7-3.6.7-5.1 0-9.2-4.1-9.2-9.2 0-1.3.25-2.5.7-3.6C4.9 3.5 2.5 7.2 2.5 11.5 2.5 17.3 7.2 22 13 22c4.3 0 8-2.4 9.5-5.9-.6.1-1.3.15-2 .1z" />
    </svg>
  );
}

// ─── Bumpiness legend track ───────────────────────────────────────────────────
function LegendTrack() {
  const width  = 168;
  const height = 22;
  const padX   = 11;
  const usable = width - padX * 2;
  const dotsN  = 12;
  const y      = height / 2;

  const dots = Array.from({ length: dotsN }, (_, i) => {
    const t = i / (dotsN - 1);
    const x = padX + t * usable;
    return { x, color: getEventColor(t) };
  });

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <line x1={padX} y1={y} x2={width - padX} y2={y}
        stroke="rgba(255,255,255,0.18)" strokeWidth="3" strokeLinecap="round" />
      {dots.map((d, i) => (
        <circle key={i} cx={d.x} cy={y} r="3.4" fill={d.color} />
      ))}
    </svg>
  );
}

// ─── Search bar ───────────────────────────────────────────────────────────────
function SearchBar({ onSelect }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [focused, setFocused] = useState(false);
  const timerRef = useRef(null);

  const search = useCallback(async (q) => {
    if (q.length < 3) { setResults([]); return; }
    try {
      const res  = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=5`,
        { headers: { "Accept-Language": "en" } }
      );
      const data = await res.json();
      setResults(data.map((r) => ({
        label: r.display_name,
        lat:   parseFloat(r.lat),
        lon:   parseFloat(r.lon),
      })));
    } catch (e) {
      console.error("[geocode]", e);
    }
  }, []);

  const handleChange = (e) => {
    const val = e.target.value;
    setQuery(val);
    if (val.length === 0) setResults([]);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => search(val), 400);
  };
  const handlePick = (r) => {
    onSelect(r.lat, r.lon, r.label.split(",")[0]);
    setQuery(r.label.split(",")[0]);
    setResults([]);
    setFocused(false);
  };

  return (
    <div id="rdm-search-wrap">
      <div id="rdm-search-box">
        <input
          id="rdm-search-input"
          type="text"
          value={query}
          placeholder="Search"
          onChange={handleChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => { setFocused(false); }, 250)}
          autoComplete="off"
        />
      </div>
      {results.length > 0 && focused && (
        <div id="rdm-dropdown">
          {results.map((r, i) => (
            <div
              key={i}
              className="rdm-result"
              onMouseDown={(e) => { e.preventDefault(); handlePick(r); }}
              onTouchEnd={(e) => { e.preventDefault(); handlePick(r); }}
            >
              {r.label}
            </div>
          ))}
        </div>

      )}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function RoadDefectsMap() {
  const mapRef        = useRef(null);
  const mapDivRef     = useRef(null);
  const layerCacheRef = useRef({});
  const eventCacheRef = useRef({});
  const imageCacheRef = useRef({});
  const markersByEidRef  = useRef({});
  const rotationCacheRef = useRef({});
  const imageEligibilityCacheRef = useRef({}); // rowKey -> eligible eid (or null)
  const eventDetailsCacheRef = useRef({}); // eid -> start_time and median_speed_mps
  const fetchedCells  = useRef(new Map());
  const isFetchingRef = useRef(false);
  const viewportLoadPendingRef = useRef(false);
  const searchPinRef  = useRef(null);
  const toggleBtnRef  = useRef(null);
  const irisLayerRef  = useRef(null);

  // (the map is outside the site layout, which titles the other pages)
  useEffect(() => { document.title = "vehnicate: map of road defects"; }, []);

  // ── Theme ───────────────────────────────────────────────────────────────────
  const [theme, setTheme] = useState("dark");
  const [cityCoverage, setCityCoverage] = useState([]);
  const [cityCoverageLoaded, setCityCoverageLoaded] = useState(false);
  const [citySheetHeight, setCitySheetHeight] = useState(CITY_SHEET_COLLAPSED_HEIGHT);
  const [citySheetDragging, setCitySheetDragging] = useState(false);
  const [citySheetBouncing, setCitySheetBouncing] = useState(false);
  const citySheetDragRef = useRef(null);
  const citySheetBounceTimerRef = useRef(null);
  const suppressCitySheetClickRef = useRef(false);

  useEffect(() => {
    let isMounted = true;
    fetchCityCoverage((cities) => {
      if (isMounted) setCityCoverage(cities);
    })
      .then((cities) => {
        if (isMounted) setCityCoverage(cities);
      })
      .catch((error) => {
        console.error("[city coverage]", error);
      })
      .finally(() => {
        if (isMounted) setCityCoverageLoaded(true);
      });
    return () => { isMounted = false; };
  }, []);

  useEffect(() => () => window.clearTimeout(citySheetBounceTimerRef.current), []);

  const getExpandedCitySheetHeight = () => {
    const rows = Math.ceil(Math.max(1, cityCoverage.length) / 3);
    const contentHeight = CITY_SHEET_HANDLE_HEIGHT + rows * CITY_SHEET_ROW_HEIGHT + CITY_SHEET_FOOTER_HEIGHT + 8;
    const mapHeight = mapDivRef.current?.clientHeight || window.innerHeight;
    return Math.min(
      Math.max(CITY_SHEET_COLLAPSED_HEIGHT, contentHeight),
      mapHeight * 0.68,
      480
    );
  };
  const handleCitySelect = useCallback((city) => {
    const map = mapRef.current;
    if (!map) return;
    map.setView([city.lat, city.lon], MIN_ZOOM_FOR_FETCH, { animate: true, duration: 1.2 });
    setCitySheetHeight(CITY_SHEET_COLLAPSED_HEIGHT);
  }, []);

  const handleCitySheetPointerDown = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    citySheetDragRef.current = {
      startY: event.clientY,
      startHeight: citySheetHeight,
      moved: false,
    };
  };
  const handleCitySheetPointerMove = (event) => {
    const drag = citySheetDragRef.current;
    if (!drag) return;
    const delta = drag.startY - event.clientY;
    if (Math.abs(delta) > 5) drag.moved = true;
    if (!drag.moved) return;
    setCitySheetDragging(true);
    const expandedHeight = getExpandedCitySheetHeight();
    const proposedHeight = drag.startHeight + delta;
    const overTop = proposedHeight > expandedHeight;
    const overBottom = proposedHeight < CITY_SHEET_COLLAPSED_HEIGHT;
    drag.overshot ||= overTop || overBottom;
    const height = overTop
      ? expandedHeight + Math.min((proposedHeight - expandedHeight) * 0.16, 18)
      : overBottom
        ? CITY_SHEET_COLLAPSED_HEIGHT - Math.min((CITY_SHEET_COLLAPSED_HEIGHT - proposedHeight) * 0.16, 18)
        : proposedHeight;
    setCitySheetHeight(height);
  };
  const handleCitySheetPointerUp = () => {
    const drag = citySheetDragRef.current;
    if (!drag) return;
    citySheetDragRef.current = null;
    setCitySheetDragging(false);
    suppressCitySheetClickRef.current = drag.moved;
    if (drag.moved) {
      window.setTimeout(() => { suppressCitySheetClickRef.current = false; }, 0);
      const expandedHeight = getExpandedCitySheetHeight();
      setCitySheetHeight((height) => height >= (CITY_SHEET_COLLAPSED_HEIGHT + expandedHeight) / 2
        ? expandedHeight
        : CITY_SHEET_COLLAPSED_HEIGHT);
      if (drag.overshot) {
        window.clearTimeout(citySheetBounceTimerRef.current);
        setCitySheetBouncing(true);
        citySheetBounceTimerRef.current = window.setTimeout(() => setCitySheetBouncing(false), 450);
      }
    }
  };
  const handleCitySheetClick = () => {
    if (suppressCitySheetClickRef.current) {
      suppressCitySheetClickRef.current = false;
      return;
    }
    setCitySheetHeight((height) => height > CITY_SHEET_COLLAPSED_HEIGHT
      ? CITY_SHEET_COLLAPSED_HEIGHT
      : getExpandedCitySheetHeight());
  };
  const citySheetExpanded = citySheetHeight >= getExpandedCitySheetHeight();
  const renderCityBubble = (city) => (
    <button
      key={city.key}
      type="button"
      className="rdm-city-bubble"
      onClick={() => handleCitySelect(city)}
      title={city.label}
      aria-label={`Go to ${city.label}`}
    >
      {city.label}
    </button>
  );

  // ── Iris reveal transition ─────────────────────────────────────────────────
  const isAnimatingRef = useRef(false);

  const toggleTheme = useCallback((event) => {
    if (isAnimatingRef.current) return;

    const btn = event?.currentTarget || toggleBtnRef.current; // the reveal opens out from what was pressed
    const iris = irisLayerRef.current;
    const container = document.getElementById("rdm-container");
    if (!btn || !iris || !container) {
      setTheme(t => t === "dark" ? "light" : "dark");
      return;
    }

    isAnimatingRef.current = true;
    const nextTheme = container.classList.contains("theme-light") ? "dark" : "light";

    if (nextTheme === "light") {
      container.classList.add("theme-light");
    } else {
      container.classList.remove("theme-light");
    }

    const cRect = container.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    const cx = ((bRect.left - cRect.left + bRect.width  / 2) / cRect.width  * 100).toFixed(2) + "%";
    const cy = ((bRect.top  - cRect.top  + bRect.height / 2) / cRect.height * 100).toFixed(2) + "%";

    iris.style.setProperty("--iris-gx", cx);
    iris.style.setProperty("--iris-gy", cy);

    const glowDiv = document.getElementById("rdm-iris-glow");
    if (glowDiv) {
      glowDiv.style.background = nextTheme === "light"
        ? "radial-gradient(circle at var(--iris-gx,50%) var(--iris-gy,50%), rgba(255,252,240,0.55) 0%, rgba(255,252,240,0.1) 40%, transparent 70%)"
        : "radial-gradient(circle at var(--iris-gx,50%) var(--iris-gy,50%), rgba(8,8,20,0.55) 0%, rgba(8,8,20,0.1) 40%, transparent 70%)";
    }

    iris.style.transition = "none";
    iris.style.clipPath = `circle(0% at ${cx} ${cy})`;
    void iris.offsetWidth;
    iris.style.transition = "clip-path 0.72s cubic-bezier(0.4, 0, 0.2, 1)";
    iris.style.clipPath = `circle(150% at ${cx} ${cy})`;

    setTimeout(() => {
      iris.style.transition = "none";
      iris.style.clipPath = "circle(0% at 50% 50%)";
      setTheme(nextTheme);
      isAnimatingRef.current = false;
    }, 750);
  }, []);

  // ── Phones: the menu ───────────────────────────────────────────────────────
  const [menuOpen, setMenuOpen] = useState(null); // (null: not opened yet, so nothing to crumple up)
  const menuRef = useRef(null);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointer = (e) => { if (!menuRef.current?.contains(e.target)) setMenuOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  // ── Confidence filter (0–100%) ─────────────────────────────────────────────
  const [minConfidence, setMinConfidence] = useState(0);
  const minConfidenceRef = useRef(minConfidence);

  // ── Last detected badge ────────────────────────────────────────────────────
  const [lastDetected, setLastDetected] = useState(null);
  const lastDetectedKeyRef = useRef(null);

  // ── Apply confidence filter to all cached layers ───────────────────────────
  // Confidence may be stored as a fraction or a percentage in existing rows.
  const applyConfidenceFilter = useCallback((thresholdPct) => {
    const map = mapRef.current;
    if (!map) return;
    for (const [hexId, rows] of Object.entries(eventCacheRef.current)) {
      const layers = layerCacheRef.current[hexId];
      if (!layers) continue;
      rows.forEach((row, i) => {
        const marker = layers[i + 1];
        if (!marker) return;
        const rawConf = row.confidence ?? 1; // default show if missing
        const confPct = rawConf <= 1 ? rawConf * 100 : rawConf;
        const shouldShow = confPct >= thresholdPct;
        const has = map.hasLayer(marker);
        if (shouldShow && !has) marker.addTo(map);
        if (!shouldShow && has) map.removeLayer(marker);
      });
    }
  }, []);

  // Called after data loads — just re-apply current threshold
  const recomputeMaxAndApplyFilter = useCallback(() => {
    applyConfidenceFilter(minConfidenceRef.current);
  }, [applyConfidenceFilter]);

  
  const sliderRef = useRef(null);

  const updateSliderFill = useCallback((val) => {
    const el = sliderRef.current;
    if (!el) return;
    const pct = Number(val);
    el.style.background = `linear-gradient(to right, #2cc4b9 ${pct}%, rgba(255,255,255,0.25) ${pct}%)`;
  }, []);

  const handleSliderChange = (e) => {
    const val = parseInt(e.target.value, 10);
    minConfidenceRef.current = val;
    setMinConfidence(val);
    applyConfidenceFilter(val);
    updateSliderFill(val);
  };

  // Set initial fill on mount and on resize
  useEffect(() => {
    const handleResize = () => updateSliderFill(minConfidence);

    updateSliderFill(minConfidence);

    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, [minConfidence, updateSliderFill]);

  const loadGlobalLastDetected = useCallback(async () => {
    const result = await fetchGlobalLastDetected();
    if (!result) return;

    if (lastDetectedKeyRef.current === result.eid) return;
    lastDetectedKeyRef.current = result.eid;

    const { city, locality } = await reverseGeocodeCityLocality(result.lat, result.lon);
    if (!city) return;

    const dateStr = formatISTDate(result.startTime);
    setLastDetected({ city, locality, dateStr, lat: result.lat, lon: result.lon });
  }, []);

  const handleLastDetectedClick = useCallback(() => {
    const map = mapRef.current;
    if (!map || !lastDetected || !Number.isFinite(lastDetected.lat) || !Number.isFinite(lastDetected.lon)) return;
    map.setView([lastDetected.lat, lastDetected.lon], 14, { animate: true, duration: 1.2 });
  }, [lastDetected]);

  // ── Initialize Leaflet ─────────────────────────────────────────────────────
  useEffect(() => {
    if (mapRef.current) return;

    const init = () => {
      const ipLocationPromise = fetchIPLocation();
      const map = L.map(mapDivRef.current, {
        attributionControl: false, // (added below without Leaflet's own flag and link)
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        zoomControl: false,

        // Continuous zoom instead of integer-only steps
        zoomSnap: 0.25,
        zoomDelta: 0.25,

        // Smooth trackpad/wheel zoom (replaces Leaflet's native chunky wheel zoom)
        scrollWheelZoom: false,
        smoothWheelZoom: true,
        smoothSensitivity: 2,

        // One-finger double-tap-and-drag zoom, Google Maps style
        doubleTapDragZoom: "center",
        doubleTapDragZoomOptions: { reverse: true },
      });
      let mapInteracted = false;
      let initialViewportLoaded = false;
      let moveTimer = null;
      map.on("movestart", () => {
        mapInteracted = true;
      });
      map.on("zoomstart", () => {
        mapInteracted = true;
      });

      L.control.attribution({ prefix: false }).addTo(map);
      L.control.zoom({ position: "bottomright" }).addTo(map);

      const tileOptions = {
        subdomains: "abcd",
        maxZoom: 20,
        updateWhenZooming: false,
      };
      // Underneath: the same map two zoom levels out, stretched, and loaded half a tile beyond the
      // edges. A handful of tiles covers everything round the view, so dragging uncovers a soft
      // version of the map at once and the sharp tiles fill in over it.
      const Underlay = L.TileLayer.extend({
        _getTiledPixelBounds(center) {
          const bounds = L.TileLayer.prototype._getTiledPixelBounds.call(this, center);
          const pad = L.point(512, 512);
          return L.bounds(bounds.min.subtract(pad), bounds.max.add(pad));
        },
      });
      new Underlay(
        "https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png?key=cb1_2gzd_1_d14af46dbfbc5d8f214caf08",
        { ...tileOptions, tileSize: 1024, zoomOffset: -2, minZoom: 2, zIndex: 0, updateWhenIdle: false, keepBuffer: 1 }
      ).addTo(map);
      // (the labels have a layer of their own; tiles are fetched while you drag, not after)
      L.tileLayer(
        "https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png?key=cb1_2gzd_1_d14af46dbfbc5d8f214caf08",
        { ...tileOptions, zIndex: 1, updateWhenIdle: false, keepBuffer: 4, attribution: MAP_CREDITS }
      ).addTo(map);

      map.createPane("labelsPane");
      map.getPane("labelsPane").style.zIndex = "250";
      L.tileLayer(
        "https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png?key=cb1_2gzd_1_d14af46dbfbc5d8f214caf08",
        { ...tileOptions, pane: "labelsPane" }
      ).addTo(map);
      
      mapRef.current = map;
      ipLocationPromise.then((ipLoc) => {
        if (mapRef.current !== map) return;
        if (ipLoc && !mapInteracted) {
          map.setView([ipLoc.lat, ipLoc.lon], 12, { animate: false });
        }
        setTimeout(() => {
          if (mapRef.current !== map || initialViewportLoaded) return;
          initialViewportLoaded = true;
          clearTimeout(moveTimer);
          map.invalidateSize();
          loadViewport();
        }, 100);
      });

      setTimeout(() => {
        map.invalidateSize();
        loadGlobalLastDetected();
      }, 100);

      // (said straight away, rather than once the load in progress is done)
      map.on("zoomend", () => setTooZoomedOut(viewTooWide(map)));
      map.on("moveend", () => {
        clearTimeout(moveTimer);
        moveTimer = setTimeout(() => {
          initialViewportLoaded = true;
          loadViewport();
        }, 300);
      });
    };

    const frame = requestAnimationFrame(init);

    return () => {
      cancelAnimationFrame(frame);
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    window.vehnicateRotateFrame = async (eid) => {
      const current = rotationCacheRef.current[eid] || 0;
      const next = (current + 90) % 360;
      rotationCacheRef.current[eid] = next;

      const entry = markersByEidRef.current[eid];
      if (!entry) return;
      const { marker, row, param } = entry;
      const frames = imageCacheRef.current[eid] || [];
      const html = await buildImagePopupHTML(row, param, frames, next, { eid });
      marker.setPopupContent(html); // updates the already-open popup in place
    };
    return () => { delete window.vehnicateRotateFrame; };
  }, []);

  // ── Viewport loader — always full-detail hexagons + defects, at every zoom ──
  function clearDetailLayers() {
    const map = mapRef.current;
    if (!map) return;
    Object.values(layerCacheRef.current).forEach(layers => layers.forEach(l => map.removeLayer(l)));
    layerCacheRef.current = {};
  }

  const loadViewport = useCallback(async () => {
    const map = mapRef.current;
    if (!map) return;
    if (isFetchingRef.current) {
      viewportLoadPendingRef.current = true;
      return;
    }

    const tooWide = viewTooWide(map);
    setTooZoomedOut(tooWide);
    if (tooWide) return; // no polygonToCells, no fetch — instant

    isFetchingRef.current = true;
    try {
      const cells = boundsToH3Cells(map.getBounds());
      if (cells.length > MAX_DETAIL_CELLS) {
        console.warn(`[loadViewport] ${cells.length} cells exceeds detail cap, skipping fetch — zoom in`);
        setTooZoomedOut(true);
        return;
      }

      const minConfidencePct = minConfidenceRef.current;
      const toFetch = cells.filter((c) => {
        const fetchedThreshold = fetchedCells.current.get(c);
        return fetchedThreshold === undefined || fetchedThreshold > minConfidencePct;
      });
      if (!toFetch.length) return;
      const newEvents = await fetchEventsForCells(
        toFetch,
        new Set(),
        minConfidencePct,
      );
      toFetch.forEach((c) => fetchedCells.current.set(c, minConfidencePct));

      const byHex = {};
      for (const ev of newEvents) {
        if (!ev.h3_index) continue;
        if (!byHex[ev.h3_index]) byHex[ev.h3_index] = [];
        byHex[ev.h3_index].push(ev);
      }
      for (const [hexId, events] of Object.entries(byHex)) {
        const cachedRows = eventCacheRef.current[hexId] || [];
        const rowsByLocation = new Map(
          cachedRows.map((row) => [`${row.lat.toFixed(6)},${row.lon.toFixed(6)}`, row]),
        );
        events.forEach((row) => {
          rowsByLocation.set(`${row.lat.toFixed(6)},${row.lon.toFixed(6)}`, row);
        });
        eventCacheRef.current[hexId] = [...rowsByLocation.values()];
        drawHex(hexId, eventCacheRef.current[hexId]);
      }
      recomputeMaxAndApplyFilter();
    } catch (err) {
      console.error("[loadViewport]", err);
    } finally {
      isFetchingRef.current = false;
      if (viewportLoadPendingRef.current) {
        viewportLoadPendingRef.current = false;
        setTimeout(loadViewport, 0);
      }
    }
  }, [recomputeMaxAndApplyFilter]);

  // ── Draw hex ───────────────────────────────────────────────────────────────
  function drawHex(hexId, rows) {
    const map = mapRef.current;
    if (!map) return;

    if (layerCacheRef.current[hexId]) {
      layerCacheRef.current[hexId].forEach(l => map.removeLayer(l));
    }

    const layers = [];

    const latLngs = h3.cellToBoundary(hexId).map(([lat, lng]) => [lat, lng]);
    const hexPolygon = L.polygon(latLngs, {
      color: "#4a71b0",
      fillColor: "#3b82f6",
      fillOpacity: 0.15,
      weight: 1.5,
      opacity: 0.5,
    });
    hexPolygon.addTo(map);
    layers.push(hexPolygon);

    for (const row of rows) {
      const { lat, lon } = row;
      const param   = Number(row.parameter ?? 0);
      const eventIds = row.event_id || [];
      const lastEid = eventIds[eventIds.length - 1];
      const color   = getEventColor(param);
      const rowKey  = `${lat.toFixed(6)},${lon.toFixed(6)}`;

      const marker = L.circle([lat, lon], {
        radius: 4,
        color: color,
        fillColor: color,
        fillOpacity: 0.9,
        weight: 1.5,
      });

      marker.on("mouseover", async (e) => {
        const cachedEventDetails = eventDetailsCacheRef.current[lastEid];
        let tsStr = row.last_confirmed_at
          ? formatISTDate(row.last_confirmed_at)
          : cachedEventDetails?.start_time
            ? formatISTDate(cachedEventDetails.start_time)
            : null;
        let medianSpeedMps = cachedEventDetails?.median_speed_mps ?? null;

        marker.bindTooltip(buildHoverHTML(row, param, tsStr, medianSpeedMps), {
          sticky: true, opacity: 1, className: "rdm-tooltip",
        }).openTooltip(e.latlng);
        marker.setStyle({ fillOpacity: 1, weight: 3 });

        if (lastEid && !eventDetailsCacheRef.current[lastEid]) {
          const fetched = await fetchEventDetails(lastEid);
          if (fetched) eventDetailsCacheRef.current[lastEid] = fetched;
          if (marker.isTooltipOpen()) {
            const resolved = row.last_confirmed_at
              ? formatISTDate(row.last_confirmed_at)
              : fetched?.start_time
                ? formatISTDate(fetched.start_time)
                : null;
            marker.setTooltipContent(buildHoverHTML(
              row,
              param,
              resolved,
              fetched?.median_speed_mps ?? null,
            ));
          }
        }
      });

      marker.on("mouseout", () => {
        marker.closeTooltip();
        marker.setStyle({ fillOpacity: 0.9, weight: 1.5 });
      });

      marker.on("click", async () => {
        let eligibleEid = imageEligibilityCacheRef.current[rowKey];

        if (eligibleEid === undefined) {
          const sessionInfoMap = await fetchEventsSessionInfo(row.event_id || []);
          eligibleEid = pickImageEligibleEventId(row.event_id || [], sessionInfoMap);
          imageEligibilityCacheRef.current[rowKey] = eligibleEid; // may be null — cached either way
        }

        if (!eligibleEid) {
          const html = await buildImagePopupHTML(row, param, [], 0, {});
          marker.bindPopup(html, { maxWidth: 520, maxHeight: 460 }).openPopup();
          return;
        }

        if (!imageCacheRef.current[eligibleEid]) {
          Object.assign(imageCacheRef.current, await fetchFramesForEvents([eligibleEid]));
        }
        markersByEidRef.current[eligibleEid] = { marker, row, param };
        const rotation = rotationCacheRef.current[eligibleEid] || 0;
        const html = await buildImagePopupHTML(
          row, param, imageCacheRef.current[eligibleEid] || [], rotation, { eid: eligibleEid }
        );
        marker.bindPopup(html, { maxWidth: 520, maxHeight: 460 }).openPopup();
      });

      marker.addTo(map);
      layers.push(marker);
    }

    layerCacheRef.current[hexId] = layers;
    applyConfidenceFilter(minConfidence);
  }

  // ── Search → fly to place ──────────────────────────────────────────────────
  const handleSearchSelect = useCallback((lat, lon, label) => {
    const map = mapRef.current;
    if (!map) return;

    map.setView([lat, lon], 14, { animate: true, duration: 1.5 });

    if (searchPinRef.current) {
      map.removeLayer(searchPinRef.current);
      searchPinRef.current = null;
    }

    const pinIcon = L.divIcon({
      className: "",
      html: `
        <div class="rdm-search-pin-wrap">
          <div class="rdm-search-pin-pulse"></div>
          <svg width="26" height="26" viewBox="0 0 26 26" style="position:relative;">
            <path d="M13 2C8.6 2 5 5.6 5 10c0 6 8 14 8 14s8-8 8-14c0-4.4-3.6-8-8-8z"
              fill="#1fa89f" stroke="white" stroke-width="1.2"/>
            <circle cx="13" cy="10" r="3" fill="white"/>
          </svg>
        </div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 24],
    });

    const pin = L.marker([lat, lon], { icon: pinIcon, zIndexOffset: 2000 }).addTo(map);
    if (label) pin.bindTooltip(label, { direction: "top", offset: [0, -22] });
    searchPinRef.current = pin;
  }, []);
  // ── Refresh ────────────────────────────────────────────────────────────────
  const [refreshing, setRefreshing] = useState(false);
  const [tooZoomedOut, setTooZoomedOut] = useState(false);
  
  const handleRefresh = useCallback(async () => {
    const map = mapRef.current;
    if (!map || refreshing) return;
    setRefreshing(true);

    clearDetailLayers();
    eventCacheRef.current = {};
    imageEligibilityCacheRef.current = {};
    fetchedCells.current = new Map();
    isFetchingRef.current = false;

    try {
      await loadViewport();
      loadGlobalLastDetected();
    } catch (err) {
      console.error("[refresh]", err);
    }

    setRefreshing(false);
  }, [refreshing, loadViewport, loadGlobalLastDetected]);

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      <style>{styles}</style>
      <div
        id="rdm-container"
        className={theme === "light" ? "theme-light" : ""}
      >
        <div id="rdm-map" ref={mapDivRef} />

        {/* Iris reveal layer */}
        <div id="rdm-iris-layer" ref={irisLayerRef}>
          <div id="rdm-iris-glow" style={{ position: "absolute", inset: 0 }} />
        </div>

        <SearchBar onSelect={handleSearchSelect} />
        <div
          id="rdm-city-nav"
          className={cityCoverage.length > 12 ? "has-more-cities" : ""}
          aria-label="Covered cities"
          onWheel={(event) => event.stopPropagation()}
        >
          {cityCoverage.map(renderCityBubble)}
          {!cityCoverageLoaded && <span className="rdm-city-sheet-message">Loading cities…</span>}
          {cityCoverageLoaded && cityCoverage.length === 0 && (
            <span className="rdm-city-sheet-message">No city coverage available</span>
          )}
        </div>
        <section
          id="rdm-city-sheet"
          className={[
            citySheetDragging && "is-dragging",
            citySheetBouncing && "is-bouncing",
            citySheetExpanded && "is-expanded",
          ].filter(Boolean).join(" ")}
          style={{ height: `${citySheetHeight}px` }}
          aria-label="Covered cities"
        >
          <button
            type="button"
            className="rdm-city-sheet-handle"
            aria-label={citySheetHeight > CITY_SHEET_COLLAPSED_HEIGHT ? "Collapse city locations" : "Expand city locations"}
            aria-expanded={citySheetHeight > CITY_SHEET_COLLAPSED_HEIGHT}
            onPointerDown={handleCitySheetPointerDown}
            onPointerMove={handleCitySheetPointerMove}
            onPointerUp={handleCitySheetPointerUp}
            onPointerCancel={handleCitySheetPointerUp}
            onClick={handleCitySheetClick}
          >
            <span className="rdm-city-sheet-grip" aria-hidden="true" />
            <span>{citySheetHeight > CITY_SHEET_COLLAPSED_HEIGHT ? "Regions with data" : "Regions with data · swipe up for all"}</span>
          </button>
          <div className="rdm-city-grid">
            {(citySheetExpanded ? cityCoverage : cityCoverage.slice(0, 3)).map(renderCityBubble)}
            {!cityCoverageLoaded && <span className="rdm-city-sheet-message">Loading cities…</span>}
            {cityCoverageLoaded && cityCoverage.length === 0 && (
              <span className="rdm-city-sheet-message">No city coverage available</span>
            )}
          </div>
          <p className="rdm-city-sheet-footer">
            Don&apos;t find your place?{" "}
            <a href="https://play.google.com/store/apps/details?id=com.vehnway.app" target="_blank" rel="noopener noreferrer">
              Download the vehnicate app
            </a>{" "}
            and drive through your area to put it on the map.
          </p>
        </section>

        {/* Only render last-detected when we have a real city */}
        {lastDetected && lastDetected.city && (
          <button
            id="rdm-last-detected"
            type="button"
            onClick={handleLastDetectedClick}
            aria-label={`Go to latest data location: ${lastDetected.city}${lastDetected.locality ? `, ${lastDetected.locality}` : ""}`}
            title="Go to the latest data location"
          >
            last felt: <b>{lastDetected.city}</b>
            {lastDetected.locality ? <>, {lastDetected.locality}</> : null}, {lastDetected.dateStr}
          </button>
        )}

        {/* Controls: theme toggle + refresh (desktop: top-right row; mobile: same but icon-only refresh) */}
        <div id="rdm-controls-row">
          <div
            id="rdm-theme-toggle"
            ref={toggleBtnRef}
            onClick={toggleTheme}
            role="button"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            <div id="rdm-theme-track-icon-top"><SunIcon /></div>
            <div id="rdm-theme-track-icon-bottom"><MoonIcon /></div>
            <div id="rdm-theme-knob">
              {theme === "dark" ? <MoonIcon /> : <SunIcon />}
            </div>
          </div>
          <button id="rdm-refresh" onClick={handleRefresh} disabled={refreshing}>
            <span className={refreshing ? "spin" : ""}>↻</span>
          </button>
          <a
            id="rdm-sign-in"
            href="https://dashboard.vehnicate.com/"
            aria-label="Sign in to Vehnicate"
          >
            Sign in
          </a>
        </div>

        {/* Phones: the same three controls behind one button, on a sheet of crumpled paper */}
        <div id="rdm-menu" ref={menuRef}>
          <button
            id="rdm-menu-button"
            type="button"
            aria-label={menuOpen ? "Close menu" : "Menu"}
            aria-expanded={Boolean(menuOpen)}
            aria-controls="rdm-menu-sheet"
            onClick={() => setMenuOpen((on) => !on)}
          >
            {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
          <div id="rdm-menu-sheet" className={menuOpen ? "is-open" : menuOpen === false ? "is-closed" : ""}>
            <button type="button" onClick={handleRefresh} disabled={refreshing}>
              <RotateCw size={19} className={refreshing ? "spin" : ""} aria-hidden="true" />
              Refresh
            </button>
            <button type="button" onClick={toggleTheme} aria-label={theme === "dark" ? "Light theme" : "Dark theme"}>
              {theme === "dark" ? <SunIcon /> : <MoonIcon />}
              {theme === "dark" ? "Light" : "Dark"}
            </button>
            <a href="https://dashboard.vehnicate.com/" aria-label="Sign in to Vehnicate">
              <LogIn size={19} aria-hidden="true" />
              Sign in
            </a>
          </div>
        </div>

        {/* Confidence filter panel */}
        <div id="rdm-filter-panel">
          <div id="rdm-filter-value-row">
            <span id="rdm-filter-label">confidence ≥</span>
            <span id="rdm-filter-value">{minConfidence}%</span>
          </div>
          <input
            id="rdm-filter-slider"
            ref={sliderRef}
            type="range"
            min={0}
            max={100}
            value={minConfidence}
            onChange={handleSliderChange}
          />
          <div id="rdm-filter-bounds">
            <span>0%</span>
            <span>100%</span>
          </div>
        </div>

        {tooZoomedOut && (
          <div id="rdm-zoom-hint" role="status">Zoom in to view road defects</div>
        )}

        {/* Legend */}
        <div id="rdm-legend">
          <div id="rdm-legend-track-row">
            <LegendTrack />
          </div>
          <div id="rdm-legend-captions">
            <span>least bumpy</span>
            <span>most bumpy</span>
          </div>
        </div>

        <a id="rdm-watermark" href="/">
          vehnicate
        </a>
      </div>
    </>
  );
}
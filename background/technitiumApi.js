// background/technitiumApi.js
// Dieses Modul kapselt alle API-Anfragen an einen Technitium DNS Server.
// Jede Funktion erhält als erstes Argument den Server ({ baseUrl, apiKey }).

import { localizedError } from "./errors.js";

// Chrome beendet Service Worker bei Anfragen über 30 Sekunden.
const REQUEST_TIMEOUT_MS = 25 * 1000;

// Ein ausgeschalteter Server antwortet oft gar nicht. Damit er die übrigen nicht aufhält,
// prüfen wir vorab kurz, ob er überhaupt reagiert.
const PING_TIMEOUT_MS = 3 * 1000;
const PING_TTL_MS = 10 * 1000;
const pings = new Map(); // baseUrl -> { result: Promise<Error|null>, validUntil }

function unreachable(detail) {
  return localizedError("error_unreachable", `Technitium is not reachable: ${detail}`);
}

async function assertReachable(baseUrl) {
  let ping = pings.get(baseUrl);
  if (!ping || ping.validUntil < Date.now()) {
    ping = { validUntil: Infinity };
    pings.set(baseUrl, ping);
    ping.result = fetch(`${baseUrl}/`, {
      method: "HEAD",
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    }).then(
      () => {
        ping.validUntil = Date.now() + PING_TTL_MS;
        return null;
      },
      (e) => {
        // Nur Zeitüberschreitungen merken; ein sofortiger Fehler hält niemanden auf.
        ping.validUntil = e.name === "TimeoutError" ? Date.now() + PING_TTL_MS : 0;
        return e;
      },
    );
  }
  const error = await ping.result;
  if (error) throw unreachable(error.message);
}

// Technitium vor Version 15 kennt den Authorization-Header nicht und erwartet das Token in der URL.
// Nur im Speicher gemerkt, damit ein Server-Update von selbst erkannt wird.
const urlTokenServers = new Set(); // baseUrl

function tokenMissing(data) {
  return (
    data.status === "error" && /parameter 'token' missing/i.test(data.errorMessage)
  );
}

async function fetchJson(url, headers) {
  let response;
  try {
    response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw unreachable(e.message);
  }

  if (!response.ok) {
    throw localizedError("error_http", `HTTP error ${response.status}`, [
      response.status,
    ]);
  }

  try {
    return await response.json();
  } catch (e) {
    throw unreachable(e.message);
  }
}

async function technitiumRequest({ baseUrl, apiKey }, path) {
  const cleanBaseUrl = String(baseUrl).replace(/\/$/, "");
  const url = `${cleanBaseUrl}/api${path}`;
  const separator = path.includes("?") ? "&" : "?";
  const urlWithToken = `${url}${separator}token=${encodeURIComponent(apiKey)}`;

  await assertReachable(cleanBaseUrl);

  let data;
  if (!urlTokenServers.has(cleanBaseUrl)) {
    data = await fetchJson(url, { Authorization: `Bearer ${apiKey}` });
    if (tokenMissing(data)) urlTokenServers.add(cleanBaseUrl);
  }
  if (urlTokenServers.has(cleanBaseUrl)) data = await fetchJson(urlWithToken);

  if (data.status && data.status !== "ok") {
    // Technitium liefert z.B. { status: "error", errorMessage: "..."}
    const error =
      data.status === "invalid-token"
        ? localizedError("error_invalid_token", "Invalid API token")
        : new Error(data.errorMessage || "Technitium API error");
    error.rejected = true; // Der Server hat die Anfrage sicher nicht ausgeführt.
    throw error;
  }

  return data;
}

// ===== Einstellungen / Blockier-Status =====

// Ruft die allgemeinen DNS-Einstellungen ab.
// GET /api/settings/get
export async function getDnsSettings(server) {
  return technitiumRequest(server, `/settings/get`);
}

// Aktiviert oder deaktiviert das Ad-Blocking.
// Setzt `enableBlocking` über den `settings/set`-Endpunkt.
export async function setEnableBlocking(server, enable) {
  // /api/settings/set?enableBlocking=true|false
  return technitiumRequest(
    server,
    `/settings/set?enableBlocking=${enable ? "true" : "false"}`,
  );
}

// Deaktiviert das Blocking für eine bestimmte Anzahl von Minuten.
// GET /api/settings/temporaryDisableBlocking?minutes=5
export async function temporaryDisableBlocking(server, minutes) {
  const m = Math.max(1, Math.floor(minutes || 5));
  return technitiumRequest(server, `/settings/temporaryDisableBlocking?minutes=${m}`);
}

// ===== DNS-Apps =====

// Listet alle installierten DNS-Apps auf.
// GET /api/apps/list
export async function listApps(server) {
  return technitiumRequest(server, `/apps/list`);
}

// ===== Protokolle (Query Logs) =====
// WICHTIG: Der Endpunkt für Query Logs ist `/api/logs/query`, nicht `/api/apps/*`.
export async function queryLogs(server, params) {
  const {
    name,
    classPath,
    pageNumber = 1,
    entriesPerPage = 50,
    descendingOrder = true,
    startIso,
    endIso,
    clientIpAddress,
    responseType,
    rcode,
    qname,
  } = params || {};

  const qs = new URLSearchParams();
  if (name) qs.set("name", name);
  if (classPath) qs.set("classPath", classPath);
  qs.set("pageNumber", String(pageNumber));
  qs.set("entriesPerPage", String(entriesPerPage));
  qs.set("descendingOrder", descendingOrder ? "true" : "false");
  if (startIso) qs.set("start", startIso);
  if (endIso) qs.set("end", endIso);
  if (clientIpAddress) qs.set("clientIpAddress", clientIpAddress);
  if (responseType) qs.set("responseType", responseType);
  if (rcode) qs.set("rcode", rcode);
  if (qname) qs.set("qname", qname);

  return technitiumRequest(server, `/logs/query?${qs.toString()}`);
}

// ===== Erlaubte Zonen (Allowed Zones) =====

// Fügt eine Domain zur Allow-Liste hinzu.
// GET /api/allowed/add?domain=...
export async function allowZone(server, domain) {
  return technitiumRequest(server, `/allowed/add?domain=${encodeURIComponent(domain)}`);
}

// Entfernt eine Domain von der Allow-Liste.
// GET /api/allowed/delete?domain=...
export async function deleteAllowedZone(server, domain) {
  return technitiumRequest(
    server,
    `/allowed/delete?domain=${encodeURIComponent(domain)}`,
  );
}

// Listet die Einträge in den erlaubten Zonen auf.
// GET /api/allowed/list?domain=...
export async function listAllowed(server, domain) {
  const d = domain ? encodeURIComponent(domain) : "";
  return technitiumRequest(server, `/allowed/list?domain=${d}`);
}

// ===== Cache =====

// Löscht eine Domain aus dem DNS-Cache.
// GET /api/cache/delete?domain=...
export async function deleteCachedZone(server, domain) {
  return technitiumRequest(
    server,
    `/cache/delete?domain=${encodeURIComponent(domain)}`,
  );
}

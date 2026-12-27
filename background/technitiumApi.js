// background/technitiumApi.js
// Dieses Modul kapselt alle API-Anfragen an einen Technitium DNS Server.
// Jede Funktion erhält als erstes Argument den Server ({ baseUrl, apiKey, node }).
// Ist `node` gesetzt, leitet der Server die Anfrage an diesen Knoten seines Clusters weiter.

import { localizedError } from "./errors.js";

// Chrome beendet Service Worker bei Anfragen über 30 Sekunden.
const REQUEST_TIMEOUT_MS = 25 * 1000;

// Ein ausgeschalteter Server antwortet oft gar nicht. Damit er die übrigen nicht aufhält,
// prüfen wir vorab kurz, ob er überhaupt reagiert.
const PING_TIMEOUT_MS = 3 * 1000;
const PING_OK_TTL_MS = 2 * 1000;
const PING_FAILED_TTL_MS = 10 * 1000;
const pings = new Map(); // baseUrl, bei Cluster-Knoten mit Name -> { result: Promise<Error|null>, validUntil }

function unreachable(detail) {
  return localizedError("error_unreachable", `Technitium is not reachable: ${detail}`);
}

async function assertReachable(key, sendPing) {
  let ping = pings.get(key);
  if (!ping || ping.validUntil < Date.now()) {
    ping = { validUntil: Infinity };
    pings.set(key, ping);
    const start = Date.now();
    ping.result = sendPing(AbortSignal.timeout(PING_TIMEOUT_MS)).then(
      () => {
        ping.validUntil = Date.now() + PING_OK_TTL_MS;
        return null;
      },
      (e) => {
        // Nur langsame Fehler merken; ein sofortiger hält niemanden auf.
        const slow = Date.now() - start > PING_TIMEOUT_MS / 2;
        ping.validUntil = slow ? Date.now() + PING_FAILED_TTL_MS : 0;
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

async function fetchJson(url, { headers, signal } = {}) {
  let response;
  try {
    response = await fetch(url, {
      headers,
      signal: signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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

function withParam(url, name, value) {
  return `${url}${url.includes("?") ? "&" : "?"}${name}=${encodeURIComponent(value)}`;
}

async function technitiumRequest(server, path, { signal } = {}) {
  const baseUrl = String(server.baseUrl).replace(/\/$/, "");
  await assertReachable(baseUrl, (signal) =>
    fetch(`${baseUrl}/`, { method: "HEAD", signal }),
  );
  if (server.node) {
    // Auf einen ausgefallenen Knoten wartet der weiterleitende Server bis zu 30 Sekunden.
    await assertReachable(`${baseUrl} ${server.node}`, async (signal) => {
      try {
        await sendRequest({ ...server, baseUrl }, "/settings/get", signal);
      } catch (e) {
        if (!e.rejected) throw e; // Eine Ablehnung zeigt, dass der Knoten antwortet.
      }
    });
  }
  return sendRequest({ ...server, baseUrl }, path, signal);
}

async function sendRequest({ baseUrl, apiKey, node }, path, signal) {
  let url = `${baseUrl}/api${path}`;
  if (node) url = withParam(url, "node", node);

  let data;
  if (!urlTokenServers.has(baseUrl)) {
    const headers = { Authorization: `Bearer ${apiKey}` };
    data = await fetchJson(url, { headers, signal });
    if (tokenMissing(data)) urlTokenServers.add(baseUrl);
  }
  if (urlTokenServers.has(baseUrl)) {
    data = await fetchJson(withParam(url, "token", apiKey), { signal });
  }

  if (data.status && data.status !== "ok") {
    // Technitium liefert z.B. { status: "error", errorMessage: "..."}
    if (data.status === "invalid-token") {
      throw Object.assign(
        localizedError("error_invalid_token", "Invalid API token"),
        { rejected: true },
      );
    }
    // Stammt der Fehler nicht vom gewünschten Knoten, kam die Weiterleitung nicht durch.
    if (node && data.server && data.server.toLowerCase() !== node.toLowerCase()) {
      throw unreachable(data.errorMessage);
    }
    const error = new Error(data.errorMessage || "Technitium API error");
    error.rejected = true; // Der Server hat die Anfrage sicher nicht ausgeführt.
    throw error;
  }

  return data;
}

// ===== Sitzung =====

// Liefert Version, Rechte des Tokens und Cluster-Knoten. Benötigt keine besonderen Rechte.
// GET /api/user/session/get
export async function getSession(server) {
  return technitiumRequest(server, `/user/session/get`, {
    signal: AbortSignal.timeout(5000),
  });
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
  const path = `/settings/set?enableBlocking=${enable ? "true" : "false"}`;
  if (!server.secondary) return technitiumRequest(server, path);

  // Ein Secondary übernimmt den Wert sofort und meldet ihn dann dem Primary. Ist dieser
  // ausgefallen, wartet er lange und antwortet mit einem Fehler, obwohl der Wert gilt.
  try {
    return await technitiumRequest(server, path, {
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    const settings = await getDnsSettings(server).catch(() => null);
    if (settings?.response?.enableBlocking !== enable) throw e;
    return settings;
  }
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

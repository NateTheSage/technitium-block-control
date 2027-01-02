// background/servers.js
// Liste der Technitium-Server und gemeinsame Ausführung auf allen Servern.

import { errorResponse, localizedError } from "./errors.js";

const SERVERS_KEY = "servers"; // [{ id, name, baseUrl, apiKey }]
export const FIRST_SERVER_ID = "default";

// Bis 0.4.0 gab es genau einen Server unter `baseUrl` und `apiKey`. Diese Werte bleiben
// erhalten, damit eine Rückkehr zu 0.4.0 möglich ist.
export async function getServers() {
  const { servers, baseUrl, apiKey } = await chrome.storage.local.get([
    SERVERS_KEY,
    "baseUrl",
    "apiKey",
  ]);
  if (servers) return servers;
  if (!baseUrl || !apiKey) return [];
  return [{ id: FIRST_SERVER_ID, name: "", baseUrl, apiKey }];
}

export async function setServers(servers) {
  await chrome.storage.local.set({ [SERVERS_KEY]: servers });
}

export async function requireServers() {
  const servers = await getServers();
  if (servers.length === 0) {
    throw localizedError("error_not_configured", "Technitium is not configured");
  }
  return servers;
}

export function serverName({ name, baseUrl }) {
  if (name) return name;
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

// Führt `fn` parallel auf allen Servern aus. Fällt einer aus, zählen die übrigen.
// Liefert { results: [{ server, value }], failures: [{ server, error }] };
// schlägt es überall fehl, wird der erste Fehler geworfen.
export async function onAllServers(servers, fn) {
  const results = [];
  const failures = [];
  await Promise.all(
    servers.map(async (server) => {
      try {
        results.push({ server, value: await fn(server) });
      } catch (error) {
        failures.push({ server, error });
      }
    }),
  );

  // Reihenfolge der Einstellungen, nicht der Antworten.
  const byPosition = (a, b) =>
    servers.indexOf(a.server) - servers.indexOf(b.server);
  results.sort(byPosition);
  failures.sort(byPosition);

  if (results.length === 0 && failures.length > 0) {
    throw Object.assign(failures[0].error, { failures });
  }
  return { results, failures };
}

// Fehlerliste für das Popup.
export function describeFailures(failures = []) {
  return failures.map(({ server, error }) => ({
    server: serverName(server),
    ...errorResponse(error),
  }));
}

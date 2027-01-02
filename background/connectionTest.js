// background/connectionTest.js
// Prüft die eingetragenen Server für den Verbindungstest in den Einstellungen.

import { probeClientIps } from "./clientIps.js";
import { errorResponse } from "./errors.js";
import { getNetwork } from "./network.js";
import { withQueryLogger } from "./queryLogger.js";
import { serverName } from "./servers.js";
import { getSession, queryLogs } from "./technitiumApi.js";

// Rechte, ohne die einzelne Funktionen fehlen.
const REQUIRED = [
  ["Settings", "View"],
  ["Settings", "Modify"],
  ["Logs", "View"],
  ["Allowed", "View"],
  ["Allowed", "Modify"],
  ["Allowed", "Delete"],
];

function missingPermissions(permissions) {
  if (!permissions) return [];
  return REQUIRED.filter(
    ([section, right]) => !permissions[section]?.[`can${right}`],
  ).map(([section, right]) => `${section}: ${right}`);
}

async function testServer(server) {
  const name = serverName(server);
  try {
    const { info } = await getSession(server);
    const missing = missingPermissions(info?.permissions);
    // Fehlt das Recht auf Logs, nennt das bereits `missing`.
    if (!missing.includes("Logs: View")) {
      await withQueryLogger(server, (app) =>
        queryLogs(server, { ...app, entriesPerPage: 1 }),
      );
    }
    return {
      name,
      version: info?.version,
      missing,
      cluster: info?.clusterInitialized
        ? {
            domain: info.clusterDomain,
            nodes: (info.clusterNodes || []).map((n) => ({
              name: n.name,
              reachable: n.state !== "Unreachable",
            })),
          }
        : null,
    };
  } catch (e) {
    return { name, ...errorResponse(e) };
  }
}

// Firefox fragt bei eigenem verschlüsseltem DNS den normalen DNS-Server nur, wenn es einen Namen
// dort nicht findet. Die Probe käme dann trotz Umgehung an, daher fragen wir Firefox direkt.
async function usesOwnDns() {
  const { dns } = globalThis.browser || {};
  if (!dns) return false;
  try {
    return (await dns.resolve("example.com", ["bypass_cache"])).isTRR;
  } catch {
    return false;
  }
}

async function testDevice(nodes) {
  try {
    const ips = await probeClientIps(nodes);
    return { ips, bypassed: await usesOwnDns() };
  } catch (e) {
    return errorResponse(e);
  }
}

// Liefert { servers: [...], device: { ips, bypassed } | { error } | null }.
// `device` sagt, ob die DNS-Anfragen dieses Browsers bei den Servern ankommen.
export async function testServers(servers) {
  const results = await Promise.all(servers.map(testServer));
  if (results.every((r) => r.error)) return { servers: results, device: null };

  const { nodes } = await getNetwork(servers, { refresh: true });
  return { servers: results, device: await testDevice(nodes) };
}

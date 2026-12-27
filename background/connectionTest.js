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

// Liefert { servers: [...], device: { ips } | { error } | null }.
// `device` sagt, ob die DNS-Anfragen dieses Browsers bei den Servern ankommen.
export async function testServers(servers) {
  const results = await Promise.all(servers.map(testServer));
  if (results.every((r) => r.error)) return { servers: results, device: null };

  const { nodes } = await getNetwork(servers, { refresh: true });
  const device = await probeClientIps(nodes).then(
    (ips) => ({ ips }),
    (e) => errorResponse(e),
  );
  return { servers: results, device };
}

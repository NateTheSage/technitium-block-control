// background/clientIps.js
// Ermittelt, unter welchen IP-Adressen die DNS-Server dieses Gerät sehen.
//
// Trick: Wir lösen einen einmaligen Hostnamen auf und suchen ihn anschließend in den Query Logs.
// Das Betriebssystem fragt meist nur einen der Server; es genügt, wenn dieser ihn protokolliert.
// Mit IPv4 und IPv6 kann dasselbe Gerät unter mehreren Adressen erscheinen.

import { localizedError } from "./errors.js";
import { withQueryLogger } from "./queryLogger.js";
import { onAllServers } from "./servers.js";
import { queryLogs } from "./technitiumApi.js";

const CACHE_KEY = "clientIps"; // { ips: [ip], detectedAt }
const CACHE_TTL_MS = 5 * 60 * 1000; // kurz, damit ein Netzwerkwechsel schnell erkannt wird
const LOG_POLL_MS = 300;
const LOG_POLL_ATTEMPTS = 15;

// `home.arpa` ist für Heimnetze reserviert (RFC 8375) und wird von Technitium
// seit 15.3 standardmäßig selbst beantwortet, die Anfrage verlässt das Netzwerk also nicht.
const PROBE_PREFIX = "tac-probe-";
const PROBE_SUFFIX = ".home.arpa";

export function isProbeName(domain) {
  return domain.startsWith(PROBE_PREFIX) && domain.endsWith(PROBE_SUFFIX);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function probeClientIps(servers) {
  const qname = `${PROBE_PREFIX}${crypto.randomUUID()}${PROBE_SUFFIX}`;
  // Toleranz für abweichende Uhren; der Name ist ohnehin einmalig.
  const startIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  // Das Ergebnis ist egal, nur die DNS-Anfrage zählt.
  fetch(`https://${qname}/`, { mode: "no-cors" }).catch(() => {});

  const seen = new Set();
  let done = false;

  // Jeder Server wird für sich abgefragt, damit ein langsamer die anderen nicht aufhält.
  const poll = async (server) => {
    for (let i = 0; i < LOG_POLL_ATTEMPTS && !done; i++) {
      await sleep(LOG_POLL_MS);
      const foundBefore = seen.size > 0;
      const { response } = await withQueryLogger(server, (app) =>
        queryLogs(server, { ...app, qname, startIso }),
      );
      for (const { clientIpAddress } of response?.entries || []) {
        if (clientIpAddress) seen.add(clientIpAddress);
      }
      // Nach dem ersten Treffer noch eine Runde warten: A- und AAAA-Anfragen
      // können über verschiedene Adressen eintreffen.
      if (foundBefore) done = true;
    }
  };

  // Fertig, sobald Adressen feststehen oder alle Server abgefragt sind.
  await new Promise((resolve, reject) => {
    onAllServers(servers, async (server) => {
      await poll(server);
      if (done) resolve();
    }).then(resolve, reject);
  });
  if (seen.size > 0) return [...seen];

  throw localizedError(
    "error_client_ip",
    "This device's DNS queries were not found in the query logs",
  );
}

let running = null;

export async function getClientIps(servers) {
  const data = await chrome.storage.local.get(CACHE_KEY);
  const cached = data[CACHE_KEY];
  const age = Date.now() - cached?.detectedAt;
  if (cached?.ips?.length && age >= 0 && age < CACHE_TTL_MS) return cached.ips;

  running ??= probeClientIps(servers)
    .then(async (ips) => {
      await chrome.storage.local.set({
        [CACHE_KEY]: { ips, detectedAt: Date.now() },
      });
      return ips;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

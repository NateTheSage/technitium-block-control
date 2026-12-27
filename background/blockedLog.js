// background/blockedLog.js
// Liest geblockte und nicht gefundene Domains aus den Query Logs.

import { queryLogs } from "./technitiumApi.js";
import { isProbeName } from "./clientIps.js";

const ENTRIES_PER_QUERY = 300;

// Der Server filtert pro Anfrage nur nach einem Typ. So verdrängen normale Anfragen
// die geblockten nicht aus dem Ergebnis.
//
// Die Zahlen entsprechen `DnsServerResponseType`. Der Name von 6 weicht zwischen
// API-Dokumentation ("CacheBlocked") und Server ("UpstreamBlockedCached") ab.
const QUERIES = [
  { kind: "blocked", filter: { responseType: "4" } },
  { kind: "upstream", filter: { responseType: "5" } },
  { kind: "upstream", filter: { responseType: "6" } },
  // Tippfehler, aber auch manche Upstream-Server blocken auf diese Weise.
  { kind: "notFound", filter: { rcode: "NxDomain" } },
];
const KIND_ORDER = ["blocked", "upstream", "notFound"];

export function normalizeDomain(name) {
  if (!name) return null;
  return String(name).trim().toLowerCase().replace(/\.$/, "");
}

// Fragt einen Server ab. Liefert [{ kind, entries }] für `aggregateBlocked`.
export async function queryBlocked(
  server,
  { app, startIso, endIso, clientIps, qname },
) {
  const requests = (clientIps || [undefined]).flatMap((clientIpAddress) =>
    QUERIES.map(async ({ kind, filter }) => {
      const res = await queryLogs(server, {
        ...app,
        ...filter,
        entriesPerPage: ENTRIES_PER_QUERY,
        startIso,
        endIso,
        clientIpAddress,
        qname,
      });
      return { kind, entries: res.response?.entries || [] };
    }),
  );

  return Promise.all(requests);
}

// Fasst die Ergebnisse eines oder mehrerer Server zusammen.
// Liefert [{ domain, kind, count, lastSeen }], geblockte Domains zuerst.
// Eine Domain mit mehreren Arten erhält die erste aus KIND_ORDER.
export function aggregateBlocked(groups) {
  const byKind = (a, b) =>
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);

  const items = new Map();
  for (const { kind, entries } of [...groups].sort(byKind)) {
    for (const e of entries) {
      // Lokales Blocking antwortet ebenfalls mit NXDOMAIN und ist bereits gezählt.
      if (kind === "notFound" && /blocked/i.test(e.responseType)) continue;

      const domain = normalizeDomain(e.qname);
      if (!domain || isProbeName(domain)) continue;

      let item = items.get(domain);
      if (!item) {
        item = { domain, kind, count: 0, lastSeen: null };
        items.set(domain, item);
      }
      if (item.kind !== kind) continue;
      item.count += 1;
      if (e.timestamp > (item.lastSeen || "")) item.lastSeen = e.timestamp;
    }
  }

  return [...items.values()].sort(
    (a, b) =>
      byKind(a, b) ||
      b.count - a.count ||
      a.domain.localeCompare(b.domain),
  );
}

// background/network.js
// Ermittelt aus den eingetragenen Servern, wen die Extension ansprechen muss.
//
// Eigenständige Server werden einzeln behandelt. Gehört ein Server zu einem Cluster, finden wir
// die übrigen Knoten selbst und erreichen sie über ihn. Dabei gilt:
// - Query Logs, Cache und Blockier-Status führt jeder Knoten für sich.
// - "Allowed Zones" gehören dem ganzen Cluster und werden nur auf dem Primary geändert.
//   Die übrigen Knoten übernehmen sie nach einigen Sekunden.
// Mehrere eingetragene Server desselben Clusters gelten als ein Cluster mit mehreren Zugängen.

import { serverName } from "./servers.js";
import { getSession } from "./technitiumApi.js";

// Zuletzt gesehene Cluster, damit wir einen Server auch dann zuordnen können,
// wenn er gerade ausgefallen ist: { [baseUrl]: { domain, self, primary, nodes } }
const KNOWN_KEY = "knownClusters";
const TTL_MS = 10 * 1000;

let cache = null; // { key, network: Promise, validUntil }

function readCluster(info) {
  const nodes = info?.clusterNodes;
  if (!info?.clusterInitialized || !nodes?.length) return null;
  const name = (match) => nodes.find(match)?.name;
  return {
    domain: info.clusterDomain,
    self: name((n) => n.state === "Self"),
    primary: name((n) => n.type === "Primary"),
    nodes: nodes.map((n) => n.name),
  };
}

function standalone(server) {
  const node = { ...server, name: serverName(server) };
  return { ...node, ids: [server.id], clustered: false, nodes: [node] };
}

// `members`: [{ server, cluster, reachable }] desselben Clusters
function clusterGroup(members) {
  const ids = members.map(({ server }) => server.id);
  const entry = members.find((m) => m.reachable);
  if (!entry) {
    // Ohne Zugang bleibt nur, die eingetragenen Server als nicht erreichbar zu melden.
    const nodes = members.flatMap(({ server }) => standalone(server).nodes);
    return { ...nodes[0], ids, clustered: true, nodes };
  }

  const { domain, primary, nodes: names } = entry.cluster;
  const nodes = names.map((name) => {
    const own = members.find((m) => m.cluster.self === name);
    const secondary = name !== primary;
    if (own?.reachable) {
      return { ...own.server, name: serverName(own.server), secondary };
    }
    return {
      ...entry.server,
      node: name, // Anfragen leitet der Zugang an diesen Knoten weiter.
      name: own
        ? serverName(own.server)
        : name.endsWith(`.${domain}`)
          ? name.slice(0, -domain.length - 1)
          : name,
      secondary,
    };
  });
  const target = nodes.find((n) => !n.secondary) || nodes[0];
  return { ...target, name: domain, id: ids[0], ids, clustered: true, nodes };
}

async function discover(servers) {
  const { [KNOWN_KEY]: known = {} } = await chrome.storage.local.get(KNOWN_KEY);
  const before = JSON.stringify(known);
  let complete = true;

  const entries = await Promise.all(
    servers.map(async (server) => {
      try {
        const { info } = await getSession(server);
        const cluster = readCluster(info);
        if (cluster) known[server.baseUrl] = cluster;
        else delete known[server.baseUrl];
        return { server, cluster, reachable: true };
      } catch (e) {
        complete = false;
        // Lehnt der Server das Token ab, soll genau dieser Fehler sichtbar werden.
        const cluster = e.rejected ? null : known[server.baseUrl];
        return { server, cluster, reachable: false };
      }
    }),
  );
  if (JSON.stringify(known) !== before) {
    await chrome.storage.local.set({ [KNOWN_KEY]: known });
  }

  const groups = [];
  const seen = new Set();
  for (const { server, cluster } of entries) {
    if (!cluster) {
      groups.push(standalone(server));
    } else if (!seen.has(cluster.domain)) {
      seen.add(cluster.domain);
      groups.push(
        clusterGroup(entries.filter((e) => e.cluster?.domain === cluster.domain)),
      );
    }
  }
  return { network: { groups, nodes: groups.flatMap((g) => g.nodes) }, complete };
}

// Liefert { nodes, groups }:
// `nodes`: alle DNS-Server, `groups`: Cluster und eigenständige Server mit eigener Allow-Liste.
export async function getNetwork(servers, { refresh = false } = {}) {
  const key = JSON.stringify(servers);
  if (refresh || cache?.key !== key || cache.validUntil < Date.now()) {
    const current = { key, validUntil: Infinity };
    current.network = discover(servers).then(({ network, complete }) => {
      current.validUntil = complete ? Date.now() + TTL_MS : 0;
      return network;
    });
    cache = current;
  }
  return cache.network;
}

// Gehören beide Server zum selben Cluster? Nutzt nur das zuletzt Bekannte.
export async function inSameCluster(a, b) {
  const { [KNOWN_KEY]: known = {} } = await chrome.storage.local.get(KNOWN_KEY);
  const domain = known[a.baseUrl]?.domain;
  return !!domain && domain === known[b.baseUrl]?.domain;
}

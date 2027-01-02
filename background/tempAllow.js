// background/tempAllow.js
// Verwaltet Freigaben: Eine Domain wird zu den "Allowed Zones" aller Server hinzugefügt
// und bei temporären Freigaben nach Ablauf wieder entfernt.
//
// Die Funktionen arbeiten mit `groups` aus network.js: Ein Cluster hat eine gemeinsame
// Allow-Liste und zählt deshalb wie ein Server.
//
// Temporäre Freigaben werden pro Server gemerkt. Ein Eintrag bleibt so lange in
// chrome.storage.local, bis der Server die Entfernung bestätigt hat.
// Fehlgeschlagene Versuche werden wiederholt.

import { getNetwork, inSameCluster } from "./network.js";
import {
  FIRST_SERVER_ID,
  getServers,
  onAllServers,
  serverName,
  setServers,
} from "./servers.js";
import {
  allowZone,
  deleteAllowedZone,
  deleteCachedZone,
  listAllowed,
} from "./technitiumApi.js";

const STATE_KEY = "tempAllows"; // { [serverId]: { [domain]: expiresTs } }
const LEGACY_STATE_KEY = "tempAllowState"; // bis 0.4.0: { [domain]: expiresTs }
const CLEANUP_ALARM = "tempAllowCleanup";
const LEGACY_ALARM_PREFIX = "tempAllow::"; // bis 0.3.2: ein Alarm pro Domain
const RETRY_MS = 5 * 60 * 1000;

// Änderungen laufen nacheinander, damit sich parallele Aktionen nicht gegenseitig überschreiben.
let queue = Promise.resolve();
function exclusive(fn) {
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}

async function getState() {
  const data = await chrome.storage.local.get([STATE_KEY, LEGACY_STATE_KEY]);
  const state = data[STATE_KEY] || {};
  const legacy = data[LEGACY_STATE_KEY];
  if (legacy) {
    state[FIRST_SERVER_ID] = { ...legacy, ...state[FIRST_SERVER_ID] };
  }
  return state;
}

function isOverdue(expiresTs) {
  // Beschädigte Zeitstempel gelten als abgelaufen.
  return !(Number(expiresTs) > Date.now());
}

// Speichert den Zustand und plant den nächsten Aufräum-Lauf.
async function saveState(state) {
  for (const id of Object.keys(state)) {
    if (Object.keys(state[id]).length === 0) delete state[id];
  }
  await chrome.storage.local.set({ [STATE_KEY]: state });
  await chrome.storage.local.remove(LEGACY_STATE_KEY);

  const due = Object.values(state)
    .flatMap((domains) => Object.values(domains))
    .map((ts) => (isOverdue(ts) ? Date.now() + RETRY_MS : Number(ts)));
  if (due.length === 0) {
    await chrome.alarms.clear(CLEANUP_ALARM);
  } else {
    await chrome.alarms.create(CLEANUP_ALARM, { when: Math.min(...due) });
  }
}

function getExpiry(state, group, domain) {
  for (const id of group.ids) {
    if (state[id]?.[domain] !== undefined) return state[id][domain];
  }
  return undefined;
}

function forget(state, group, domain) {
  for (const id of group.ids) {
    if (state[id]) delete state[id][domain];
  }
}

function remember(state, group, domain, expiresTs) {
  forget(state, group, domain);
  (state[group.id] ??= {})[domain] = expiresTs;
}

async function clearCache(group, domain) {
  await Promise.all(
    group.nodes.map((node) => deleteCachedZone(node, domain).catch(() => {})),
  );
}

// Der Server steigt bei genau einer Subzone selbstständig zu dieser ab.
// Daher zählt nur eine Antwort, die exakt zur angefragten Domain gehört.
export async function isDomainAllowed(server, domain) {
  const { response } = await listAllowed(server, domain);
  const names = [response?.domain, response?.domainIdn].map((n) =>
    String(n || "").toLowerCase(),
  );
  return names.includes(domain) && response.records?.length > 0;
}

export function isCleanupAlarm(name) {
  return name === CLEANUP_ALARM || name.startsWith(LEGACY_ALARM_PREFIX);
}

// Liefert { active: { [domain]: expiresTs }, overdue: [{ domain, server }] }.
// Läuft eine Freigabe auf den Servern verschieden lange, zählt das späteste Ende.
export async function getTempAllows() {
  const names = new Map((await getServers()).map((s) => [s.id, serverName(s)]));
  const active = {};
  const overdue = [];
  for (const [id, domains] of Object.entries(await getState())) {
    for (const [domain, ts] of Object.entries(domains)) {
      if (isOverdue(ts)) overdue.push({ domain, server: names.get(id) });
      else active[domain] = Math.max(active[domain] || 0, Number(ts));
    }
  }
  return { active, overdue };
}

// Entfernt Freigaben eines Servers, für die `shouldRemove(expiresTs)` gilt.
async function removeFrom(group, state, shouldRemove) {
  const tickets = group.ids.flatMap((id) => Object.entries(state[id] || {}));
  for (const [domain, ts] of tickets) {
    if (!shouldRemove(ts)) continue;
    try {
      await deleteAllowedZone(group, domain);
    } catch (e) {
      console.warn("[Technitium] Temp allow cleanup failed:", domain, e);
      if (e.rejected) continue;
      break; // Server nicht erreichbar -> weitere Versuche sind jetzt zwecklos.
    }
    await clearCache(group, domain);
    forget(state, group, domain);
  }
}

// Entfernt abgelaufene Freigaben und plant den nächsten Lauf.
export function cleanUpTempAllows() {
  return exclusive(async () => {
    const state = await getState();
    if (Object.values(state).some((d) => Object.values(d).some(isOverdue))) {
      const { groups } = await getNetwork(await getServers());
      await Promise.all(groups.map((g) => removeFrom(g, state, isOverdue)));
    }
    await saveState(state);
  });
}

// Stellt die Planung nach Installation, Update oder Browser-Start wieder her.
export async function restoreTempAllows() {
  for (const { name } of await chrome.alarms.getAll()) {
    if (name.startsWith(LEGACY_ALARM_PREFIX)) await chrome.alarms.clear(name);
  }
  await cleanUpTempAllows();
}

async function addToGroup(group, state, domain, expiresTs) {
  const previous = getExpiry(state, group, domain);

  if (previous === undefined) {
    let allowed;
    try {
      allowed = await isDomainAllowed(group, domain);
    } catch (e) {
      // Ohne diese Prüfung könnten wir später eine dauerhafte Freigabe löschen.
      if (e.rejected) e.key ??= "error_temp_allow_needs_view";
      throw e;
    }
    if (allowed) return { alreadyAllowed: true };
  }

  // Zuerst speichern: Wird der Service Worker unterbrochen, bleibt die Freigabe bekannt.
  remember(state, group, domain, expiresTs);
  await saveState(state);

  try {
    await allowZone(group, domain);
  } catch (e) {
    if (previous !== undefined) remember(state, group, domain, previous);
    else if (e.rejected) forget(state, group, domain);
    // Ohne Antwort ist unklar, ob der Server die Freigabe gesetzt hat -> aufräumen.
    else remember(state, group, domain, Date.now());
    await saveState(state);
    throw e;
  }

  await clearCache(group, domain);
  return { alreadyAllowed: false };
}

// Alle folgenden Funktionen liefern das Ergebnis von `onAllServers`.
export function addTempAllow(groups, domain, minutes) {
  return exclusive(async () => {
    const state = await getState();
    const expiresTs = Date.now() + minutes * 60 * 1000;
    return onAllServers(groups, (group) =>
      addToGroup(group, state, domain, expiresTs),
    );
  });
}

export function allowPermanently(groups, domain) {
  return changeAllow(groups, domain, allowZone);
}

export function removeAllow(groups, domain) {
  return changeAllow(groups, domain, deleteAllowedZone);
}

function changeAllow(groups, domain, change) {
  return exclusive(async () => {
    const state = await getState();
    return onAllServers(groups, async (group) => {
      await change(group, domain);
      forget(state, group, domain);
      await saveState(state);
      await clearCache(group, domain);
    });
  });
}

// Speichert eine neue Serverliste. Temporäre Freigaben auf entfernten Servern werden vorher
// beendet, sonst blieben sie dort dauerhaft bestehen. Gelingt das nicht, wird nur mit
// `force` gespeichert. Liefert die betroffenen Freigaben als [{ domain, server }].
export function replaceServers(servers, force) {
  return exclusive(async () => {
    const state = await getState();
    const removed = (await getServers()).filter(
      (old) => !servers.some((s) => s.id === old.id && s.baseUrl === old.baseUrl),
    );
    // Bleibt ein anderer Server desselben Clusters eingetragen, führt dieser sie weiter.
    const heirs = new Map();
    const ended = [];
    for (const old of removed) {
      const same = await Promise.all(servers.map((s) => inSameCluster(old, s)));
      const heir = servers[same.indexOf(true)];
      if (heir) heirs.set(old.id, heir.id);
      else ended.push(old);
    }
    await Promise.all(
      ended.map((s) =>
        removeFrom({ ...s, ids: [s.id], nodes: [s] }, state, () => true),
      ),
    );

    const leftover = ended.flatMap((s) =>
      Object.keys(state[s.id] || {}).map((domain) => ({
        domain,
        server: serverName(s),
      })),
    );
    const save = leftover.length === 0 || force;
    if (save) {
      for (const { id } of ended) delete state[id];
      for (const [from, to] of heirs) {
        const domains = state[from];
        delete state[from];
        if (domains) state[to] = { ...domains, ...state[to] };
      }
      await setServers(servers);
    }
    await saveState(state);
    return save ? [] : leftover;
  });
}

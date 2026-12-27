// background/tempAllow.js
// Verwaltet Freigaben: Eine Domain wird zu den "Allowed Zones" aller Server hinzugefügt
// und bei temporären Freigaben nach Ablauf wieder entfernt.
//
// Temporäre Freigaben werden pro Server gemerkt. Ein Eintrag bleibt so lange in
// chrome.storage.local, bis der Server die Entfernung bestätigt hat.
// Fehlgeschlagene Versuche werden wiederholt.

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

function remember(state, server, domain, expiresTs) {
  (state[server.id] ??= {})[domain] = expiresTs;
}

function forget(state, server, domain) {
  if (state[server.id]) delete state[server.id][domain];
}

async function clearCache(server, domain) {
  try {
    await deleteCachedZone(server, domain);
  } catch (_) {}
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
async function removeFrom(server, state, shouldRemove) {
  for (const [domain, ts] of Object.entries(state[server.id] || {})) {
    if (!shouldRemove(ts)) continue;
    try {
      await deleteAllowedZone(server, domain);
    } catch (e) {
      console.warn("[Technitium] Temp allow cleanup failed:", domain, e);
      if (e.rejected) continue;
      break; // Server nicht erreichbar -> weitere Versuche sind jetzt zwecklos.
    }
    await clearCache(server, domain);
    forget(state, server, domain);
  }
}

// Entfernt abgelaufene Freigaben und plant den nächsten Lauf.
export function cleanUpTempAllows() {
  return exclusive(async () => {
    const state = await getState();
    const servers = await getServers();
    await Promise.all(servers.map((s) => removeFrom(s, state, isOverdue)));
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

async function addOnServer(server, state, domain, expiresTs) {
  const previous = state[server.id]?.[domain];

  if (previous === undefined) {
    let allowed;
    try {
      allowed = await isDomainAllowed(server, domain);
    } catch (e) {
      // Ohne diese Prüfung könnten wir später eine dauerhafte Freigabe löschen.
      if (e.rejected) e.key ??= "error_temp_allow_needs_view";
      throw e;
    }
    if (allowed) return { alreadyAllowed: true };
  }

  // Zuerst speichern: Wird der Service Worker unterbrochen, bleibt die Freigabe bekannt.
  remember(state, server, domain, expiresTs);
  await saveState(state);

  try {
    await allowZone(server, domain);
  } catch (e) {
    if (previous !== undefined) remember(state, server, domain, previous);
    else if (e.rejected) forget(state, server, domain);
    // Ohne Antwort ist unklar, ob der Server die Freigabe gesetzt hat -> aufräumen.
    else remember(state, server, domain, Date.now());
    await saveState(state);
    throw e;
  }

  await clearCache(server, domain);
  return { alreadyAllowed: false };
}

// Alle folgenden Funktionen liefern das Ergebnis von `onAllServers`.
export function addTempAllow(servers, domain, minutes) {
  return exclusive(async () => {
    const state = await getState();
    const expiresTs = Date.now() + minutes * 60 * 1000;
    return onAllServers(servers, (server) =>
      addOnServer(server, state, domain, expiresTs),
    );
  });
}

export function allowPermanently(servers, domain) {
  return changeAllow(servers, domain, allowZone);
}

export function removeAllow(servers, domain) {
  return changeAllow(servers, domain, deleteAllowedZone);
}

function changeAllow(servers, domain, change) {
  return exclusive(async () => {
    const state = await getState();
    return onAllServers(servers, async (server) => {
      await change(server, domain);
      forget(state, server, domain);
      await saveState(state);
      await clearCache(server, domain);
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
    await Promise.all(removed.map((s) => removeFrom(s, state, () => true)));

    const leftover = removed.flatMap((s) =>
      Object.keys(state[s.id] || {}).map((domain) => ({
        domain,
        server: serverName(s),
      })),
    );
    const save = leftover.length === 0 || force;
    if (save) {
      for (const { id } of removed) delete state[id];
      await setServers(servers);
    }
    await saveState(state);
    return save ? [] : leftover;
  });
}

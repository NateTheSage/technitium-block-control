// background/tempAllow.js
// Verwaltet temporäre Freigaben: Eine Domain wird zu den "Allowed Zones" hinzugefügt
// und nach Ablauf wieder entfernt.
//
// Ein Eintrag bleibt so lange in chrome.storage.local, bis der Server die Entfernung
// bestätigt hat. Fehlgeschlagene Versuche werden wiederholt.

import {
  allowZone,
  deleteAllowedZone,
  deleteCachedZone,
  listAllowed,
} from "./technitiumApi.js";

const STATE_KEY = "tempAllowState"; // { [domain]: expiresTs }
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
  const data = await chrome.storage.local.get(STATE_KEY);
  return data[STATE_KEY] || {};
}

function isOverdue(expiresTs) {
  // Beschädigte Zeitstempel gelten als abgelaufen.
  return !(Number(expiresTs) > Date.now());
}

// Speichert den Zustand und plant den nächsten Aufräum-Lauf.
async function saveState(state) {
  await chrome.storage.local.set({ [STATE_KEY]: state });

  const due = Object.values(state).map((ts) =>
    isOverdue(ts) ? Date.now() + RETRY_MS : Number(ts),
  );
  if (due.length === 0) {
    await chrome.alarms.clear(CLEANUP_ALARM);
  } else {
    await chrome.alarms.create(CLEANUP_ALARM, { when: Math.min(...due) });
  }
}

async function clearCache(domain) {
  try {
    await deleteCachedZone(domain);
  } catch (_) {}
}

// Der Server steigt bei genau einer Subzone selbstständig zu dieser ab.
// Daher zählt nur eine Antwort, die exakt zur angefragten Domain gehört.
export async function isDomainAllowed(domain) {
  const { response } = await listAllowed(domain);
  const names = [response?.domain, response?.domainIdn].map((n) =>
    String(n || "").toLowerCase(),
  );
  return names.includes(domain) && response.records?.length > 0;
}

export function isCleanupAlarm(name) {
  return name === CLEANUP_ALARM || name.startsWith(LEGACY_ALARM_PREFIX);
}

// Liefert { active: { [domain]: expiresTs }, overdue: [domain] }.
export async function getTempAllows() {
  const active = {};
  const overdue = [];
  for (const [domain, ts] of Object.entries(await getState())) {
    if (isOverdue(ts)) overdue.push(domain);
    else active[domain] = Number(ts);
  }
  return { active, overdue };
}

// Entfernt abgelaufene Freigaben und plant den nächsten Lauf.
export function cleanUpTempAllows() {
  return exclusive(async () => {
    const state = await getState();
    for (const [domain, ts] of Object.entries(state)) {
      if (!isOverdue(ts)) continue;
      try {
        await deleteAllowedZone(domain);
      } catch (e) {
        console.warn("[Technitium] Temp allow cleanup failed:", domain, e);
        if (e.rejected) continue;
        break; // Server nicht erreichbar -> weitere Versuche sind jetzt zwecklos.
      }
      await clearCache(domain);
      delete state[domain];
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

export function addTempAllow(domain, minutes) {
  return exclusive(async () => {
    const state = await getState();
    const previous = state[domain];

    if (previous === undefined) {
      let allowed;
      try {
        allowed = await isDomainAllowed(domain);
      } catch (e) {
        // Ohne diese Prüfung könnten wir später eine dauerhafte Freigabe löschen.
        if (e.rejected) e.key ??= "error_temp_allow_needs_view";
        throw e;
      }
      if (allowed) return { alreadyAllowed: true };
    }

    // Zuerst speichern: Wird der Service Worker unterbrochen, bleibt die Freigabe bekannt.
    const expiresTs = Date.now() + minutes * 60 * 1000;
    state[domain] = expiresTs;
    await saveState(state);

    try {
      await allowZone(domain);
    } catch (e) {
      if (previous !== undefined) state[domain] = previous;
      else if (e.rejected) delete state[domain];
      // Ohne Antwort ist unklar, ob der Server die Freigabe gesetzt hat -> aufräumen.
      else state[domain] = Date.now();
      await saveState(state);
      throw e;
    }

    await clearCache(domain);
    return { expiresTs };
  });
}

async function forget(domain) {
  const state = await getState();
  if (!(domain in state)) return;
  delete state[domain];
  await saveState(state);
}

export function allowPermanently(domain) {
  return exclusive(async () => {
    await allowZone(domain);
    await forget(domain);
    await clearCache(domain);
  });
}

export function removeAllow(domain) {
  return exclusive(async () => {
    await deleteAllowedZone(domain);
    await forget(domain);
    await clearCache(domain);
  });
}

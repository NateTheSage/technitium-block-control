// background/serviceWorker.js
// Dieses Skript läuft im Hintergrund und steuert die Kernlogik der Extension.

import {
  getDnsSettings,
  setEnableBlocking,
  temporaryDisableBlocking,
} from "./technitiumApi.js";
import {
  aggregateBlocked,
  normalizeDomain,
  queryBlocked,
} from "./blockedLog.js";
import { getClientIps } from "./clientIps.js";
import { errorResponse, localizedError } from "./errors.js";
import { testServers } from "./connectionTest.js";
import { getNetwork } from "./network.js";
import { withQueryLogger } from "./queryLogger.js";
import { describeFailures, onAllServers, requireServers } from "./servers.js";
import {
  addTempAllow,
  allowPermanently,
  cleanUpTempAllows,
  getTempAllows,
  isCleanupAlarm,
  isDomainAllowed,
  removeAllow,
  replaceServers,
  restoreTempAllows,
} from "./tempAllow.js";

const TEMP_ALLOW_MINUTES_KEY = "tempAllowMinutes";
const LOG_WINDOW_SECONDS_KEY = "logWindowSeconds";

// Stellt den Zustand nach Installation, Update oder Browser-Neustart wieder her.
async function restoreScheduledState() {
  // Bis 0.3.2 beendete die Extension Pausen selbst. Das übernimmt allein der Server.
  await chrome.alarms.clear("reEnableBlocking");
  await chrome.storage.local.remove([
    "blockingTempUntil",
    "clientIpAddress",
    "clientIpDetectedAt",
    "queryLoggerApp",
  ]);

  await restoreTempAllows();
}

chrome.runtime.onInstalled.addListener(() => {
  restoreScheduledState().catch((e) =>
    console.warn("[Technitium] restoreScheduledState (onInstalled) failed:", e),
  );
});

chrome.runtime.onStartup.addListener(() => {
  restoreScheduledState().catch((e) =>
    console.warn("[Technitium] restoreScheduledState (onStartup) failed:", e),
  );
});

// --- Alarm-Listener ---
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (isCleanupAlarm(alarm.name)) await cleanUpTempAllows();
});

async function getOptionNumber(key, defaultValue) {
  const data = await chrome.storage.local.get(key);
  const v = data[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return defaultValue;
}

// Zeitraum aus der Nachricht, sonst die in den Einstellungen gewählten letzten Sekunden.
async function getLogWindow({ startIso, endIso }) {
  if (startIso && endIso) return { startIso, endIso };
  const seconds = await getOptionNumber(LOG_WINDOW_SECONDS_KEY, 120);
  const now = Date.now();
  return {
    startIso: new Date(now - seconds * 1000).toISOString(),
    endIso: new Date(now).toISOString(),
  };
}

async function areDomainsAllowed(server, domains) {
  const allowed = {};
  const pending = [...domains];
  const worker = async () => {
    while (pending.length > 0) {
      const domain = pending.pop();
      allowed[domain] = await isDomainAllowed(server, domain);
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  return allowed;
}

// Liefert { allowed, partlyAllowed, tempAllowed }. `allowed` gilt nur, wenn die Domain auf
// allen erreichbaren Servern erlaubt ist, sonst nennt `partlyAllowed` die Server.
// Im Cluster zählt der Primary, die übrigen Knoten folgen von selbst.
async function allowedStatusBatch(groups, domains) {
  const unique = [...new Set(domains.map(normalizeDomain).filter(Boolean))];

  let results = [];
  try {
    ({ results } = await onAllServers(groups, (server) =>
      areDomainsAllowed(server, unique),
    ));
  } catch (e) {
    // Ohne "Allowed: View" bleibt der Status unbekannt, das Popup funktioniert trotzdem.
    console.warn("[Technitium] Allow status unavailable:", e);
  }

  const allowed = {};
  const partlyAllowed = {};
  for (const domain of unique) {
    const on = results.filter(({ value }) => value[domain]);
    allowed[domain] = on.length > 0 && on.length === results.length;
    if (on.length > 0 && !allowed[domain]) {
      partlyAllowed[domain] = on.map(({ server }) => server.name);
    }
  }

  const { active } = await getTempAllows();
  return { allowed, partlyAllowed, tempAllowed: active };
}

async function getStatus() {
  const { nodes } = await getNetwork(await requireServers(), { refresh: true });
  const { results, failures } = await onAllServers(nodes, async (server) => {
    const { response } = await getDnsSettings(server);
    // Der Server liefert das Ende einer Pause, egal wo sie gestartet wurde.
    const tempUntil = Date.parse(response?.temporaryDisableBlockingTill);
    return {
      enableBlocking: !!response?.enableBlocking,
      tempUntil: Number.isFinite(tempUntil) ? tempUntil : null,
    };
  });

  const off = results.filter(({ value }) => !value.enableBlocking);
  // Ein Ende nennen wir nur, wenn alle abgeschalteten Server von selbst zurückkehren.
  const ends = off.map(({ value }) => value.tempUntil);
  return {
    enableBlocking: off.length === 0,
    offOnlyOn:
      off.length < results.length
        ? off.map(({ server }) => server.name)
        : [],
    tempUntil: ends.length > 0 && ends.every(Boolean) ? Math.max(...ends) : null,
    failures: describeFailures(failures),
  };
}

// Fragt alle Server ab und fasst die Einträge zusammen.
async function findBlocked(nodes, query) {
  const { results, failures } = await onAllServers(nodes, (server) =>
    withQueryLogger(server, (app) => queryBlocked(server, { ...query, app })),
  );
  return {
    items: aggregateBlocked(results.flatMap(({ value }) => value)),
    failures: describeFailures(failures),
  };
}

// Firefox beendet das Hintergrundskript nach 30 Sekunden ohne API-Aufruf, auch wenn eine Antwort
// noch aussteht. Daher halten wir es wach, solange eine Nachricht bearbeitet wird.
const KEEP_ALIVE_MS = 10 * 1000;
function keepAlive() {
  const timer = setInterval(() => chrome.alarms.getAll(), KEEP_ALIVE_MS);
  return () => clearInterval(timer);
}

function invalidDomain() {
  return localizedError("error_invalid_domain", "Invalid domain");
}

// ===== Nachrichten-Listener =====
// Behandelt eingehende Nachrichten von anderen Teilen der Extension (z.B. dem Popup).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const release = keepAlive();
  (async () => {
    try {
      if (msg.action === "status") {
        const status = await getStatus().catch((e) => ({
          ...errorResponse(e),
          failures: describeFailures(e.failures),
        }));
        await cleanUpTempAllows();
        const { overdue } = await getTempAllows();
        sendResponse({ ok: !status.error, ...status, overdue });
        return;
      }

      // Speichern ist auch ohne eingerichteten Server möglich.
      if (msg.action === "saveServers") {
        const leftover = await replaceServers(msg.servers, !!msg.force);
        sendResponse({ ok: leftover.length === 0, leftover });
        return;
      }

      if (msg.action === "testServers") {
        sendResponse({ ok: true, ...(await testServers(msg.servers)) });
        return;
      }

      const { nodes, groups } = await getNetwork(await requireServers());
      // Im Cluster gelten Freigaben auf den übrigen Knoten erst nach einigen Sekunden.
      const respondAllow = (res, extra) =>
        respond(res, {
          syncing: res.results.some(({ server }) => server.nodes.length > 1),
          ...extra,
        });
      const respond = ({ failures }, extra) =>
        sendResponse({ ok: true, failures: describeFailures(failures), ...extra });

      if (msg.action === "enable") {
        respond(await onAllServers(nodes, (s) => setEnableBlocking(s, true)));
        return;
      }

      if (msg.action === "disable") {
        respond(await onAllServers(nodes, (s) => setEnableBlocking(s, false)));
        return;
      }

      if (msg.action === "tempDisable") {
        const minutes = Math.max(1, Math.floor(msg.minutes || 5));
        respond(
          await onAllServers(nodes, (s) => temporaryDisableBlocking(s, minutes)),
        );
        return;
      }

      // ===== Liste der geblockten Domains abrufen =====
      if (msg.action === "blockedList") {
        // Nur Anfragen dieses Geräts anzeigen, nicht die des ganzen Netzwerks.
        const res = await findBlocked(nodes, {
          clientIps: await getClientIps(nodes),
          ...(await getLogWindow(msg)),
        });
        sendResponse({ ok: true, ...res });
        return;
      }

      // ===== Geblockte Einträge für eine spezifische Domain abrufen =====
      if (msg.action === "blockedForDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) {
          sendResponse({ ok: true, item: null });
          return;
        }

        // Bewusst ohne Client-IP-Filter: robuste Fallback-Abfrage für die aktuelle Seite,
        // auch wenn der DNS-Server das Gerät unter einer anderen Adresse protokolliert.
        const { items } = await findBlocked(nodes, {
          qname: domain,
          ...(await getLogWindow(msg)),
        });
        sendResponse({ ok: true, item: items[0] || null });
        return;
      }

      // ===== Domain dauerhaft erlauben =====
      if (msg.action === "allowDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) throw invalidDomain();

        respondAllow(await allowPermanently(groups, domain));
        return;
      }

      // ===== Dauerhafte Freigabe entfernen =====
      if (msg.action === "removeAllowDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) throw invalidDomain();

        respondAllow(await removeAllow(groups, domain));
        return;
      }

      // ===== Domain temporär erlauben =====
      if (msg.action === "tempAllowDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) throw invalidDomain();

        const minutesDefault = await getOptionNumber(
          TEMP_ALLOW_MINUTES_KEY,
          30,
        );
        const minutes = Math.max(1, Math.floor(msg.minutes || minutesDefault));

        const res = await addTempAllow(groups, domain, minutes);
        respondAllow(res, {
          alreadyAllowed: res.results.every(({ value }) => value.alreadyAllowed),
        });
        return;
      }

      // ===== Batch-Prüfung des Allow-Status =====
      if (msg.action === "allowedStatusBatch") {
        const domains = Array.isArray(msg.domains) ? msg.domains : [];
        const res = await allowedStatusBatch(groups, domains);
        sendResponse({ ok: true, ...res });
        return;
      }

      sendResponse({ error: `Unknown action: ${msg.action}` });
    } catch (e) {
      sendResponse({
        ...errorResponse(e),
        failures: describeFailures(e.failures),
      });
    }
  })().finally(release);

  return true;
});

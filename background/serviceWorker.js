// background/serviceWorker.js
// Dieses Skript läuft im Hintergrund und steuert die Kernlogik der Extension.

import {
  getDnsSettings,
  setEnableBlocking,
  temporaryDisableBlocking,
  listApps,
  queryLogs,
} from "./technitiumApi.js";
import { findBlocked, normalizeDomain } from "./blockedLog.js";
import { getClientIps } from "./clientIps.js";
import {
  addTempAllow,
  allowPermanently,
  cleanUpTempAllows,
  getTempAllows,
  isCleanupAlarm,
  isDomainAllowed,
  removeAllow,
  restoreTempAllows,
} from "./tempAllow.js";

const QUERY_LOGGER_CACHE_KEY = "queryLoggerApp"; // Zwischenspeicher für die Query Logger App { name, classPath }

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

async function getOptionBool(key, defaultValue = false) {
  const data = await chrome.storage.local.get(key);
  const v = data[key];
  if (typeof v === "boolean") return v;
  return defaultValue;
}

async function getCachedQueryLogger() {
  const data = await chrome.storage.local.get(QUERY_LOGGER_CACHE_KEY);
  const q = data[QUERY_LOGGER_CACHE_KEY];
  if (q?.name && q?.classPath) return q;
  return null;
}

async function setCachedQueryLogger(app) {
  await chrome.storage.local.set({ [QUERY_LOGGER_CACHE_KEY]: app });
}

async function detectQueryLoggerApp() {
  const cached = await getCachedQueryLogger();
  if (cached) return cached;

  const res = await listApps();
  const apps = res.response?.apps || [];

  for (const app of apps) {
    const dnsApps = app.dnsApps || [];
    for (const da of dnsApps) {
      if (da.isQueryLogger) {
        const found = { name: app.name, classPath: da.classPath };
        await setCachedQueryLogger(found);
        return found;
      }
    }
  }

  throw new Error("Kein Query Logger DNS App gefunden (apps/list).");
}

async function findOwnClientIps(app) {
  return getClientIps(async (qname, startIso) => {
    const res = await queryLogs({ ...app, qname, startIso });
    return res.response?.entries || [];
  });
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

// Führt eine Batch-Überprüfung für mehrere Domains mit begrenzter Parallelität durch.
async function allowedStatusBatch(domains) {
  const list = (domains || []).map(normalizeDomain).filter(Boolean);
  const unique = Array.from(new Set(list));

  const allowed = {};
  const concurrency = 5;
  let idx = 0;

  async function worker() {
    while (idx < unique.length) {
      const i = idx++;
      const d = unique[i];
      try {
        allowed[d] = await isDomainAllowed(d);
      } catch (_) {
        allowed[d] = false;
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, unique.length) },
    () => worker(),
  );
  await Promise.all(workers);

  const { active } = await getTempAllows();
  return { enabled: true, allowed, tempAllowed: active };
}

// ===== Nachrichten-Listener =====
// Behandelt eingehende Nachrichten von anderen Teilen der Extension (z.B. dem Popup).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.action === "status") {
        let settings;
        try {
          settings = (await getDnsSettings()).response || {};
        } catch (e) {
          const { overdue } = await getTempAllows();
          sendResponse({ error: e.message, overdue });
          return;
        }

        await cleanUpTempAllows();
        const { overdue } = await getTempAllows();

        // Der Server liefert das Ende einer Pause, egal wo sie gestartet wurde.
        const tempUntil = Date.parse(settings.temporaryDisableBlockingTill);

        sendResponse({
          ok: true,
          enableBlocking: !!settings.enableBlocking,
          tempUntil: Number.isFinite(tempUntil) ? tempUntil : null,
          overdue,
        });
        return;
      }

      if (msg.action === "enable") {
        await setEnableBlocking(true);
        sendResponse({ ok: true });
        return;
      }

      if (msg.action === "disable") {
        await setEnableBlocking(false);
        sendResponse({ ok: true });
        return;
      }

      if (msg.action === "tempDisable") {
        const minutes = Math.max(1, Math.floor(msg.minutes || 5));
        await temporaryDisableBlocking(minutes);
        sendResponse({ ok: true });
        return;
      }

      // ===== Liste der geblockten Domains abrufen =====
      if (msg.action === "blockedList") {
        // Nur Anfragen dieses Geräts anzeigen, nicht die des ganzen Netzwerks.
        const app = await detectQueryLoggerApp();
        const clientIps = await findOwnClientIps(app);
        const items = await findBlocked({
          app,
          clientIps,
          ...(await getLogWindow(msg)),
        });

        sendResponse({ ok: true, items });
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
        const items = await findBlocked({
          app: await detectQueryLoggerApp(),
          qname: domain,
          ...(await getLogWindow(msg)),
        });

        sendResponse({ ok: true, item: items[0] || null });
        return;
      }

      // ===== Domain dauerhaft erlauben =====
      if (msg.action === "allowDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) {
          sendResponse({ error: "Ungültige Domain" });
          return;
        }

        await allowPermanently(domain);
        sendResponse({ ok: true });
        return;
      }

      // ===== Dauerhafte Freigabe entfernen =====
      if (msg.action === "removeAllowDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) {
          sendResponse({ error: "Ungültige Domain" });
          return;
        }

        await removeAllow(domain);
        sendResponse({ ok: true });
        return;
      }

      // ===== Domain temporär erlauben =====
      if (msg.action === "tempAllowDomain") {
        const domain = normalizeDomain(msg.domain);
        if (!domain) {
          sendResponse({ error: "Ungültige Domain" });
          return;
        }

        const minutesDefault = await getOptionNumber(
          TEMP_ALLOW_MINUTES_KEY,
          30,
        );
        const minutes = Math.max(1, Math.floor(msg.minutes || minutesDefault));

        const res = await addTempAllow(domain, minutes);
        sendResponse({ ok: true, ...res });
        return;
      }

      // ===== Batch-Prüfung des Allow-Status =====
      if (msg.action === "allowedStatusBatch") {
        const domains = Array.isArray(msg.domains) ? msg.domains : [];
        const res = await allowedStatusBatch(domains);
        sendResponse({ ok: true, ...res });
        return;
      }

      sendResponse({ error: "Unbekannte Aktion" });
    } catch (e) {
      sendResponse({ error: e.message || "Fehler", errorKey: e.key });
    }
  })();

  return true;
});

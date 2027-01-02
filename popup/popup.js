const state = document.getElementById("state");
const toggle = document.getElementById("toggle");
const timerState = document.getElementById("timerState");
const toolbarSub = document.querySelector(".toolbarSub");

const customMinutesInput = document.getElementById("customMinutes");
const startCustomBtn = document.getElementById("startCustom");

const refreshAllBtn = document.getElementById("refreshAll");
const toggleSinceLoad = document.getElementById("toggleSinceLoad");
const toggleOnlyHits = document.getElementById("toggleOnlyHits");

const serverNotice = document.getElementById("serverNotice");
const actionNotice = document.getElementById("actionNotice");
const syncNotice = document.getElementById("syncNotice");
const overdueNotice = document.getElementById("overdueNotice");
const pageStatus = document.getElementById("pageStatus");
const pageBlockedList = document.getElementById("pageBlockedList");
const blockedList = document.getElementById("blockedList");
const themeToggleBtn = document.getElementById("themeToggle");

const t = (key, subs) => {
  try {
    return window.TAC_I18N ? window.TAC_I18N.t(key, subs) : key;
  } catch {
    return key;
  }
};

// Fehler aus dem Service Worker tragen, wenn möglich, einen Übersetzungsschlüssel.
function errorText(res) {
  return res.errorKey ? t(res.errorKey, res.errorArgs) : res.error;
}

function showNotice(el, lines) {
  el.textContent = lines.join("\n");
  el.hidden = lines.length === 0;
}

// Ausgefallene Server aus Status- und Listenabfrage, ohne Wiederholungen.
const failuresBySource = { status: [], list: [] };
function showServerFailures(source, failures = []) {
  failuresBySource[source] = failures;
  const lines = [...failuresBySource.status, ...failuresBySource.list].map((f) =>
    t("popup_server_failed", [f.server, errorText(f)]),
  );
  showNotice(serverNotice, [...new Set(lines)]);
}

// Führt eine Aktion auf allen Servern aus und meldet, wo sie nicht angekommen ist.
async function runAction(action, extra) {
  const res = await send(action, extra);
  const failures = res?.failures || [];
  showNotice(syncNotice, res?.syncing ? [t("popup_cluster_syncing")] : []);
  if (failures.length > 0) {
    showNotice(
      actionNotice,
      failures.map((f) => t("popup_action_failed", [f.server, errorText(f)])),
    );
  } else {
    showNotice(actionNotice, res?.error ? [errorText(res)] : []);
  }
  return !!res?.ok;
}

const THEME_CYCLE = ["light", "gray", "dark"];
const THEME_ICON = {
  light: "☀",
  gray: "☾",
  dark: "✦",
};

function nextThemeMode(mode) {
  const idx = THEME_CYCLE.indexOf(mode);
  return (
    THEME_CYCLE[(idx + 1 + THEME_CYCLE.length) % THEME_CYCLE.length] || "light"
  );
}

function resolvedThemeMode(stored) {
  if (stored === "light" || stored === "gray" || stored === "dark")
    return stored;
  // auto (follow system/browser)
  try {
    return window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}

async function refreshThemeToggle() {
  if (!themeToggleBtn) return;
  try {
    const data = await chrome.storage.local.get({ uiTheme: "auto" });
    const current = resolvedThemeMode(data.uiTheme || "auto");
    const next = nextThemeMode(current);
    // Show the NEXT theme icon (what clicking will switch to)
    themeToggleBtn.textContent = THEME_ICON[next] || "☀";
  } catch {
    // ignore
  }
}

async function cycleTheme() {
  try {
    const data = await chrome.storage.local.get({ uiTheme: "auto" });
    const current = resolvedThemeMode(data.uiTheme || "auto");
    const next = nextThemeMode(current);

    await chrome.storage.local.set({ uiTheme: next });

    // Apply immediately in this popup
    if (window.TAC_THEME && window.TAC_THEME.apply) {
      window.TAC_THEME.apply(next);
    } else {
      document.documentElement.dataset.theme = next;
    }

    // After switching, show icon for the NEXT theme (the next click action)
    const after = nextThemeMode(next);
    themeToggleBtn.textContent = THEME_ICON[after] || "☀";
  } catch {
    // ignore
  }
}

const LAST_MINUTES_KEY = "lastCustomMinutes";
const UI_SINCE_LOAD_KEY = "uiSinceLoad";
const UI_ONLY_HITS_KEY = "uiOnlyHits";

function send(action, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action, ...extra }, (res) => resolve(res));
  });
}

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (data) => resolve(data));
  });
}

function storageSet(obj) {
  return new Promise((resolve) => {
    chrome.storage.local.set(obj, () => resolve());
  });
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function renderTimer(tempUntil) {
  if (!timerState) return;

  if (!tempUntil) {
    timerState.textContent = "";
    if (toolbarSub) toolbarSub.style.display = "none";
    return;
  }

  const now = Date.now();
  const leftMs = tempUntil - now;

  if (leftMs <= 0) {
    timerState.textContent = "";
    if (toolbarSub) toolbarSub.style.display = "none";
    return;
  }

  const leftMin = Math.ceil(leftMs / 60000);
  timerState.textContent = t("popup_temp_until", [fmtTime(tempUntil), leftMin]);
  if (toolbarSub) toolbarSub.style.display = "flex";
}

function clampMinutes(n) {
  if (!Number.isFinite(n)) return null;
  const m = Math.floor(n);
  if (m < 1) return 1;
  if (m > 1440) return 1440;
  return m;
}

function normalizeDomain(s) {
  if (!s) return null;
  return String(s).trim().toLowerCase().replace(/\.$/, "");
}

function hostMatchesBlocked(host, blockedDomain) {
  const h = normalizeDomain(host);
  const d = normalizeDomain(blockedDomain);
  if (!h || !d) return false;
  return h === d || h.endsWith("." + d);
}

function baseDomain(hostname) {
  const h = normalizeDomain(hostname);
  if (!h) return null;
  const parts = h.split(".");
  if (parts.length <= 2) return h;
  return parts.slice(-2).join(".");
}

// Resource-Typ-Abzeichen (abgeleitet von Performance-Einträgen der Seite)
const TYPE_LABEL = {
  img: "IMG",
  image: "IMG",
  script: "JS",
  css: "CSS",
  link: "LINK",
  font: "FONT",
  fetch: "XHR",
  xmlhttprequest: "XHR",
  beacon: "BEACON",
  iframe: "FRAME",
  frame: "FRAME",
  audio: "MEDIA",
  video: "MEDIA",
  other: "OTHER",
};

const TYPE_PRIORITY = [
  "img",
  "image",
  "script",
  "css",
  "font",
  "fetch",
  "xmlhttprequest",
  "iframe",
  "frame",
  "audio",
  "video",
  "link",
  "beacon",
  "other",
];

function typeLabelsForDomain(blockedDomain, hostTypesObj) {
  const out = new Set();
  for (const [host, types] of Object.entries(hostTypesObj || {})) {
    if (!hostMatchesBlocked(host, blockedDomain)) continue;
    for (const t of types || []) {
      const key = String(t || "other").toLowerCase();
      out.add(TYPE_LABEL[key] || TYPE_LABEL.other);
    }
  }

  // Nach Priorität der zugrunde liegenden Typen sortieren (stabil und vorhersagbar)
  const ordered = [];
  const seen = new Set();
  for (const pri of TYPE_PRIORITY) {
    const label = TYPE_LABEL[pri];
    if (!label || !out.has(label) || seen.has(label)) continue;
    ordered.push(label);
    seen.add(label);
  }
  // Verbleibende Labels (unbekannte Typen) am Ende hinzufügen
  for (const label of out) {
    if (!seen.has(label)) ordered.push(label);
  }

  // Hält die Benutzeroberfläche kompakt: Zeigt bis zu 2 Labels an, danach "+N".
  if (ordered.length <= 2) return ordered;
  return [ordered[0], ordered[1], `+${ordered.length - 2}`];
}

function isRestrictedUrl(url) {
  if (!url) return true;
  const u = url.toLowerCase();

  // Optionale Unterstützung für file://-URLs (erfordert manuelle Freigabe in den Extension-Einstellungen)
  if (u.startsWith("file://")) return false;

  return (
    u.startsWith("chrome://") ||
    u.startsWith("chrome-extension://") ||
    u.startsWith("moz-extension://") ||
    u.startsWith("vivaldi://") ||
    u.startsWith("edge://") ||
    u.startsWith("brave://") ||
    u.startsWith("about:")
  );
}

let timerInterval = null;

async function loadLastMinutes() {
  const data = await storageGet([LAST_MINUTES_KEY]);
  const last = data[LAST_MINUTES_KEY];
  customMinutesInput.value =
    typeof last === "number" && last >= 1 && last <= 1440 ? String(last) : "5";
}

async function loadUiToggles() {
  const data = await storageGet([UI_SINCE_LOAD_KEY, UI_ONLY_HITS_KEY]);
  toggleSinceLoad.checked = !!data[UI_SINCE_LOAD_KEY];
  toggleOnlyHits.checked = !!data[UI_ONLY_HITS_KEY];
}

async function refreshStatus() {
  const res = await send("status");

  showNotice(
    overdueNotice,
    res?.overdue?.length
      ? [
          t("popup_temp_allow_overdue", [
            res.overdue
              .map(({ domain, server }) => (server ? `${domain} (${server})` : domain))
              .join(", "),
          ]),
        ]
      : [],
  );

  state.classList.remove("status-on", "status-off", "status-partial");
  if (res?.error) {
    // Bei einem einzigen Server genügt die Meldung in der Statuszeile.
    showServerFailures("status", res.failures?.length > 1 ? res.failures : []);
    state.textContent = errorText(res);
    toggle.style.display = "none";
    return;
  }
  showServerFailures("status", res.failures);

  const enabled = !!res.enableBlocking;
  const partial = res.offOnlyOn.length > 0;
  if (partial) {
    state.classList.add("status-partial");
    state.textContent = `⚠️ ${t("popup_state_partial", [res.offOnlyOn.join(", ")])}`;
  } else {
    state.classList.add(enabled ? "status-on" : "status-off");
    // Visualisiert den Status mit einem Emoji (Fallback ist weiterhin lesbarer Text).
    const emoji = enabled ? "✅" : "⛔";
    state.textContent = `${emoji} ${enabled ? t("popup_state_on") : t("popup_state_off")}`;
  }

  toggle.textContent = enabled ? t("popup_btn_disable") : t("popup_btn_enable");
  toggle.style.display = "inline-block";

  toggle.onclick = async () => {
    await runAction(enabled ? "disable" : "enable");
    await refreshStatus();
    await refreshAll();
  };

  const tempUntil = res.tempUntil || null;
  renderTimer(tempUntil);

  if (timerInterval) clearInterval(timerInterval);
  if (tempUntil) {
    timerInterval = setInterval(() => renderTimer(tempUntil), 1000);
  }
}

async function startCustomTimer() {
  const minutes = clampMinutes(Number(customMinutesInput.value));
  if (!minutes) return;

  await storageSet({ [LAST_MINUTES_KEY]: minutes });
  await runAction("tempDisable", { minutes });
  await refreshStatus();
}

// ===== Seiten-Analyse =====

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0] || null;
}

async function collectPageSnapshot(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const hostTypes = new Map();
      for (const e of performance.getEntriesByType("resource")) {
        try {
          const u = new URL(e.name, location.href);
          const host = u.hostname.toLowerCase();
          if (!host) continue;
          const type = String(e.initiatorType || "other").toLowerCase();
          let set = hostTypes.get(host);
          if (!set) {
            set = new Set();
            hostTypes.set(host, set);
          }
          set.add(type);
        } catch {}
      }

      const hostTypesObj = {};
      for (const [host, set] of hostTypes.entries()) {
        hostTypesObj[host] = Array.from(set);
      }

      return {
        pageHost: location.hostname.toLowerCase(),
        pageStartEpoch: Date.now() - performance.now(),
        hosts: Object.keys(hostTypesObj),
        hostTypes: hostTypesObj,
      };
    },
  });

  return result;
}

// ===== UI-Rendering =====

function renderList(
  container,
  items,
  pageHost,
  { allowed = {}, partlyAllowed = {}, tempAllowed = {} },
  typesByDomain,
  { onAllow, onRemoveAllow, onTempAllow },
) {
  container.innerHTML = "";

  if (!items || items.length === 0) {
    container.innerHTML = `<div class="empty">${t("popup_empty")}</div>`;
    return;
  }

  const pageBase = baseDomain(pageHost);

  for (const it of items) {
    const row = document.createElement("div");
    row.className = "rowItem";

    // Markierung für "heiße" Domains (z.B. bei mehr als 20 Block-Vorgängen)
    if ((it.count || 0) >= 20) row.classList.add("hot");

    const left = document.createElement("div");
    left.className = "left";

    const domain = document.createElement("div");
    domain.className = "domain";
    domain.textContent = it.domain;

    const count = document.createElement("div");
    count.className = "count";
    count.textContent = `${it.count}×`;

    // Allow umgeht nur das Blocking von Technitium selbst, nicht das von Upstream-Servern.
    const canAllow = it.kind === "blocked";
    if (!canAllow) {
      const key = it.kind === "upstream" ? "tag_upstream" : "tag_not_found";
      const tag = document.createElement("span");
      tag.className = "tag kind";
      tag.textContent = t(key);
      tag.title = t(`${key}_title`);
      count.appendChild(tag);
    }

    const dBase = baseDomain(it.domain);
    if (pageBase && dBase && pageBase !== dBase) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = t("tag_third_party");
      count.appendChild(tag);
    }

    // Abzeichen für Ressourcen-Typen (IMG/JS/CSS/...), falls aus den Ressourcen-Timings des Tabs ableitbar
    const typeLabels = typesByDomain?.[it.domain] || [];
    for (const lbl of typeLabels) {
      const tag = document.createElement("span");
      tag.className = "tag type";
      tag.textContent = lbl;
      count.appendChild(tag);
    }

    left.appendChild(domain);
    left.appendChild(count);

    const btnWrap = document.createElement("div");
    btnWrap.className = "btnRow";

    const isAllowed = !!allowed[normalizeDomain(it.domain)];
    const allowedOn = partlyAllowed[normalizeDomain(it.domain)];
    if (isAllowed) row.classList.add("allowed");

    const tempUntil = tempAllowed[normalizeDomain(it.domain)];
    if ((isAllowed || allowedOn) && tempUntil) {
      const tag = document.createElement("span");
      tag.className = "tag allowed temp";
      tag.textContent = t("tag_temp_until", [fmtTime(tempUntil)]);
      count.appendChild(tag);
    }

    if (allowedOn) {
      const tag = document.createElement("span");
      tag.className = "tag allowed partial";
      tag.textContent = t("tag_allowed_on", [allowedOn.join(", ")]);
      count.appendChild(tag);
    }

    // Eine temporäre Freigabe kann entfernt oder dauerhaft übernommen werden.
    if (isAllowed || allowedOn) {
      const btnRemove = document.createElement("button");
      btnRemove.className = "actionBtn";
      btnRemove.textContent = t("btn_remove_allow");
      btnRemove.onclick = () => onRemoveAllow(it.domain);
      btnWrap.appendChild(btnRemove);
    }
    if (isAllowed ? tempUntil : canAllow) {
      const btnAllow = document.createElement("button");
      btnAllow.className = "actionBtn";
      btnAllow.textContent = t("btn_allow");
      btnAllow.onclick = () => onAllow(it.domain);
      btnWrap.appendChild(btnAllow);
    }

    // Button für "Temporär Erlauben" nur anzeigen, wenn die Domain nicht bereits erlaubt ist.
    if (!isAllowed && canAllow) {
      const btnTemp = document.createElement("button");
      btnTemp.className = "actionBtn";
      btnTemp.textContent = t("btn_temp_allow");
      btnTemp.onclick = () => onTempAllow(it.domain);
      btnWrap.appendChild(btnTemp);
    }

    row.appendChild(left);
    row.appendChild(btnWrap);
    container.appendChild(row);
  }
}

// ===== Haupt-Aktualisierungsfunktion =====

async function refreshAll() {
  pageStatus.textContent = "";

  const act = (action) => async (domain) => {
    await runAction(action, { domain });
    await refreshAll();
  };
  const actions = {
    onAllow: act("allowDomain"),
    onRemoveAllow: act("removeAllowDomain"),
    onTempAllow: act("tempAllowDomain"),
  };

  const tab = await getActiveTab();
  if (!tab || isRestrictedUrl(tab.url)) {
    pageStatus.textContent = t("popup_page_cannot_analyze");
    pageBlockedList.innerHTML = `<div class="empty">${t("popup_empty")}</div>`;
    blockedList.innerHTML = `<div class="empty">${t("popup_empty")}</div>`;
    return;
  }

  let pageTabHost = "";
  try {
    pageTabHost = new URL(tab.url).hostname.toLowerCase();
  } catch {
    pageTabHost = "";
  }

  let snapshot;
  try {
    snapshot = await collectPageSnapshot(tab.id);
  } catch {
    // Auf Fehlerseiten (z.B. chrome-error://...) kann die Performance-API fehlschlagen.
    // In diesem Fall greifen wir auf ein minimales Snapshot-Objekt zurück,
    // verwenden aber weiterhin die Tab-URL für das Domain-Matching.
    snapshot = {
      pageHost: pageTabHost,
      pageStartEpoch: Date.now(),
      hosts: [],
      hostTypes: {},
    };
  }

  const sinceLoad = toggleSinceLoad.checked;

  let blockedRes;
  // Ohne Angabe gilt der Zeitraum aus den Einstellungen.
  const logWindow = sinceLoad
    ? {
        startIso: new Date(snapshot.pageStartEpoch - 2000).toISOString(),
        endIso: new Date().toISOString(),
      }
    : {};
  try {
    blockedRes = await send("blockedList", logWindow);
  } catch (e) {
    blockedRes = { error: e?.message || t("popup_generic_error") };
  }

  showServerFailures(
    "list",
    blockedRes.error && !(blockedRes.failures?.length > 1)
      ? []
      : blockedRes.failures,
  );

  if (blockedRes?.error) {
    pageStatus.textContent = t("popup_error_prefix", [errorText(blockedRes)]);
    pageBlockedList.innerHTML = `<div class="empty">${t("popup_empty")}</div>`;
    blockedList.innerHTML = `<div class="empty">${t("popup_empty")}</div>`;
    return;
  }

  const allItems = blockedRes.items || [];
  const pageHosts = snapshot.hosts || [];

  // Berechnet die Abzeichen für Ressourcen-Typen pro geblockter Domain vorab (falls möglich).
  const typesByDomain = {};
  const hostTypesObj = snapshot.hostTypes || {};
  for (const it of allItems) {
    typesByDomain[it.domain] = typeLabelsForDomain(it.domain, hostTypesObj);
  }

  // 1) Filtern der geblockten Domains, die zu den Ressourcen-Hosts der aktuellen Seite passen.
  let pageRelevant = allItems.filter((it) =>
    pageHosts.some((h) => hostMatchesBlocked(h, it.domain)),
  );

  // 2) Sicherstellen, dass die Haupt-Domain der Seite selbst berücksichtigt wird,
  //    auch wenn sie keine expliziten Ressourcen geladen hat (z.B. bei einer komplett geblockten Seite).
  const pageNorm = normalizeDomain(pageTabHost || snapshot.pageHost);
  if (pageNorm) {
    const already = new Set(pageRelevant.map((x) => normalizeDomain(x.domain)));
    for (const it of allItems) {
      if (already.has(normalizeDomain(it.domain))) continue;
      if (hostMatchesBlocked(pageNorm, it.domain)) {
        pageRelevant.push(it);
        already.add(normalizeDomain(it.domain));
      }
    }

    // 3) Wenn die Haupt-Domain der Seite geblockt wurde, aber in der Liste `allItems` fehlt
    //    (z.B. weil nur eine NXDOMAIN-Antwort für die Top-Level-Domain protokolliert wurde),
    //    fragen wir die Logs explizit für diese Domain ab und fügen bei Bedarf einen synthetischen Eintrag hinzu.
    const existsInAll = allItems.some(
      (it) => normalizeDomain(it.domain) === pageNorm,
    );
    if (!existsInAll) {
      const extraRes = await send("blockedForDomain", {
        domain: pageNorm,
        ...logWindow,
      });

      if (extraRes?.ok && extraRes.item) {
        allItems.push(extraRes.item);
        if (!already.has(pageNorm)) {
          pageRelevant.push(extraRes.item);
        }
      }
    }
  }

  // Fragt den Allow-Status für alle gefundenen Domains in einem Batch-Aufruf ab.
  const domainsForCheck = Array.from(new Set(allItems.map((x) => x.domain)));
  const allowStatus = await send("allowedStatusBatch", {
    domains: domainsForCheck,
  });

  const pageHost = pageTabHost || snapshot.pageHost;
  renderList(
    pageBlockedList,
    pageRelevant,
    pageHost,
    allowStatus,
    typesByDomain,
    actions,
  );

  if (!toggleOnlyHits.checked) {
    renderList(blockedList, allItems, pageHost, allowStatus, typesByDomain, actions);
  } else {
    blockedList.innerHTML = `<div class="empty">${t("popup_hidden_only_hits")}</div>`;
  }
}

// ===== Event-Listener initialisieren =====

startCustomBtn.addEventListener("click", startCustomTimer);
refreshAllBtn.addEventListener("click", refreshAll);

toggleSinceLoad.addEventListener("change", async () => {
  await storageSet({ [UI_SINCE_LOAD_KEY]: !!toggleSinceLoad.checked });
  await refreshAll();
});

toggleOnlyHits.addEventListener("change", async () => {
  await storageSet({ [UI_ONLY_HITS_KEY]: !!toggleOnlyHits.checked });
  await refreshAll();
});

// Initialisierung
(async () => {
  await window.TAC_I18N.init();
  window.TAC_I18N.localizePage();

  // Initialisiert den Button zum Umschalten des Themes.
  if (themeToggleBtn) {
    await refreshThemeToggle();
    themeToggleBtn.addEventListener("click", cycleTheme);
  }

  // Aktualisiert das Icon, wenn das Theme an anderer Stelle geändert wird (z.B. auf der Optionsseite).
  if (chrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.uiTheme) refreshThemeToggle();
    });
  }
  await loadLastMinutes();
  await loadUiToggles();
  await refreshStatus();
  await refreshAll();
})();

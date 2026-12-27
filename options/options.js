const serverList = document.getElementById("servers");
const serverTemplate = document.getElementById("serverTemplate");
const logWindowSecondsInput = document.getElementById("logWindowSeconds");
const tempAllowMinutesInput = document.getElementById("tempAllowMinutes");
const uiLanguageSelect = document.getElementById("uiLanguage");
const uiThemeSelect = document.getElementById("uiTheme");
const status = document.getElementById("status");

const t = (key, subs) => {
  try {
    return window.TAC_I18N ? window.TAC_I18N.t(key, subs) : key;
  } catch {
    return key;
  }
};

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const x = Math.floor(n);
  if (x < min) return min;
  if (x > max) return max;
  return x;
}

// ===== Serverliste =====

function addServer({ id = crypto.randomUUID(), name = "", baseUrl = "", apiKey = "" } = {}) {
  const el = serverTemplate.content.firstElementChild.cloneNode(true);
  el.dataset.id = id;
  el.querySelector(".serverName").value = name;
  el.querySelector(".serverUrl").value = baseUrl;
  el.querySelector(".serverKey").value = apiKey;
  el.querySelector(".removeServer").onclick = () => {
    el.remove();
    if (!serverList.children.length) addServer();
  };
  window.TAC_I18N.localizePage(el);
  serverList.append(el);
  return el;
}

// Liest die Serverliste aus dem Formular. Leere Einträge werden übersprungen.
function readServers() {
  const servers = [];
  for (const el of serverList.children) {
    const value = (cls) => el.querySelector(cls).value.trim();
    const name = value(".serverName");
    const url = value(".serverUrl");
    const apiKey = value(".serverKey");
    if (!name && !url && !apiKey) continue;

    let parsed = null;
    try {
      parsed = new URL(url);
    } catch {}
    if (!/^https?:$/.test(parsed?.protocol)) {
      throw new Error(t("options_error_url", [url || name]));
    }
    if (!apiKey) throw new Error(t("options_error_apikey", [name || url]));

    const baseUrl = url.replace(/\/+$/, "");
    if (servers.some((s) => s.baseUrl.toLowerCase() === baseUrl.toLowerCase())) {
      throw new Error(t("options_error_duplicate", [baseUrl]));
    }
    servers.push({ id: el.dataset.id, name, baseUrl, apiKey });
  }
  return servers;
}

// Liefert false, wenn die Rückfrage abgelehnt wurde.
async function saveServers(servers) {
  const send = async (force) => {
    const res = await chrome.runtime.sendMessage({
      action: "saveServers",
      servers,
      force,
    });
    if (res.error) throw new Error(res.error);
    return res;
  };

  const { leftover } = await send(false);
  if (!leftover.length) return true;

  const list = leftover.map((l) => `${l.domain} (${l.server})`).join(", ");
  if (!window.confirm(t("options_confirm_leftover", [list]))) return false;
  await send(true);
  return true;
}

// ===== Laden und Speichern =====

async function load() {
  const data = await chrome.storage.local.get([
    "servers",
    "baseUrl",
    "apiKey",
    "logWindowSeconds",
    "tempAllowMinutes",
    "uiLanguage",
    "uiTheme",
  ]);

  // Bis 0.4.0 gab es genau einen Server (siehe background/servers.js).
  const servers =
    data.servers ||
    (data.baseUrl || data.apiKey
      ? [{ id: "default", baseUrl: data.baseUrl, apiKey: data.apiKey }]
      : []);
  for (const server of servers.length ? servers : [{}]) addServer(server);

  logWindowSecondsInput.value =
    typeof data.logWindowSeconds === "number" ? data.logWindowSeconds : 120;
  tempAllowMinutesInput.value =
    typeof data.tempAllowMinutes === "number" ? data.tempAllowMinutes : 30;
  uiLanguageSelect.value = data.uiLanguage || "system";
  uiThemeSelect.value = data.uiTheme || "auto";
}

let statusTimer = null;
function showStatus(text, isError = false) {
  clearTimeout(statusTimer);
  status.textContent = text;
  status.classList.toggle("error", isError);
  if (!isError) statusTimer = setTimeout(() => (status.textContent = ""), 2000);
}

async function save() {
  if (!(await saveServers(readServers()))) return;

  await chrome.storage.local.set({
    logWindowSeconds: clampNumber(logWindowSecondsInput.value, 10, 3600, 120),
    tempAllowMinutes: clampNumber(tempAllowMinutesInput.value, 1, 1440, 30),
    uiLanguage: uiLanguageSelect.value,
    uiTheme: uiThemeSelect.value,
  });

  // Sprach- und Theme-Wechsel sofort anwenden
  await window.TAC_I18N.init();
  window.TAC_I18N.localizePage();
  window.TAC_THEME.apply(uiThemeSelect.value);
  showStatus(t("options_saved"));
}

const saveButton = document.getElementById("save");
saveButton.addEventListener("click", async () => {
  // Das Beenden temporärer Freigaben kann einige Sekunden dauern.
  saveButton.disabled = true;
  showStatus("");
  try {
    await save();
  } catch (e) {
    showStatus(e.message, true);
  } finally {
    saveButton.disabled = false;
  }
});

document.getElementById("addServer").addEventListener("click", () => {
  addServer().querySelector("input").focus();
});

(async () => {
  await window.TAC_I18N.init();
  window.TAC_I18N.localizePage();
  await load();
})();

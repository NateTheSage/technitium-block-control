// Loads the unpacked extension in Chromium, connected to a mock Technitium server.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { startMockTechnitium } = require("./mockTechnitium.js");

const EXTENSION_DIR = path.resolve(__dirname, "../..");

// Without `names`, one server is set up in the format used until 0.4.0.
async function launch(t, { names } = {}) {
  const servers = await Promise.all((names || [""]).map(startMockTechnitium));
  const [server] = servers;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tac-test-"));
  let context;
  t.after(async () => {
    await context?.close();
    await Promise.all(servers.map((s) => s.close()));
    fs.rmSync(profile, { recursive: true, force: true });
  });

  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    locale: "en-US",
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      // Keeps the client IP probe from leaving the machine.
      "--no-proxy-server",
      "--host-resolver-rules=MAP *.home.arpa ~NOTFOUND",
    ],
  });

  context.setDefaultTimeout(5000);

  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const origin = `chrome-extension://${worker.url().split("/")[2]}`;

  const page = await context.newPage();
  await page.goto(`${origin}/options/options.html`);
  await page.evaluate(
    (settings) => chrome.storage.local.set({ ...settings, uiLanguage: "en" }),
    names
      ? {
          servers: servers.map(({ baseUrl }, i) => ({
            id: names[i].toLowerCase(),
            name: names[i],
            baseUrl,
            apiKey: "token",
          })),
        }
      : { baseUrl: server.baseUrl, apiKey: "token" },
  );

  return {
    server,
    servers,
    async openOptions() {
      const options = await context.newPage();
      await options.goto(`${origin}/options/options.html`);
      await options.locator(".server").first().waitFor();
      return options;
    },
    send: (msg) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg),
    storageGet: (key) =>
      page.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key),
    storageSet: (obj) => page.evaluate((o) => chrome.storage.local.set(o), obj),
    alarms: () => page.evaluate(() => chrome.alarms.getAll()),
    createAlarm: (name, when) =>
      page.evaluate(([n, w]) => chrome.alarms.create(n, { when: w }), [name, when]),

    // Opens the popup in a tab, as if it had been opened on the mock server's /page.
    async openPopup() {
      const site = await context.newPage();
      await site.goto(`${server.baseUrl}/page`);
      const popup = await context.newPage();
      await popup.addInitScript(() => {
        const query = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = async () =>
          (await query({})).filter((tab) => tab.url?.endsWith("/page"));
      });
      await popup.goto(`${origin}/popup/popup.html`);
      return popup;
    },
  };
}

async function waitFor(check, message, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out: ${message}`);
}

module.exports = { launch, waitFor };

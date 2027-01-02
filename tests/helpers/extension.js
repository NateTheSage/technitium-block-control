// Loads the extension in a browser, connected to a mock Technitium server.
// TAC_BROWSER=firefox runs the tests in Firefox instead of Chromium.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startMockTechnitium } = require("./mockTechnitium.js");

const startBrowser =
  process.env.TAC_BROWSER === "firefox"
    ? require("./firefox.js").startFirefox
    : require("./chromium.js").startChromium;

// Without `names`, one server is set up in the format used until 0.4.0.
async function launch(t, { names, firefoxPrefs } = {}) {
  const servers = await Promise.all((names || [""]).map(startMockTechnitium));
  const [server] = servers;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tac-test-"));
  let browser;
  t.after(async () => {
    await browser?.close();
    await Promise.all(servers.map((s) => s.close()));
    fs.rmSync(profile, { recursive: true, force: true });
  });

  browser = await startBrowser(profile, firefoxPrefs);
  const { origin } = browser;

  const page = await browser.newPage();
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
    origin,
    server,
    servers,
    async openOptions() {
      const options = await browser.newPage();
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
      const site = await browser.newPage();
      await site.goto(`${server.baseUrl}/page`);
      return browser.openPopup();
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

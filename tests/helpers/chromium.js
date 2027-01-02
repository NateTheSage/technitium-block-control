// Starts Chromium with the unpacked extension.
const path = require("node:path");
const { chromium } = require("playwright");

const EXTENSION_DIR = path.resolve(__dirname, "../..");

async function startChromium(profile) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    locale: "en-US",
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      // Keeps the client IP probe from leaving the machine.
      "--no-proxy-server",
      "--host-resolver-rules=MAP *.home.arpa ~NOTFOUND, MAP *.test 127.0.0.1",
    ],
  });
  context.setDefaultTimeout(5000);

  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const origin = `chrome-extension://${worker.url().split("/")[2]}`;

  return {
    origin,
    newPage: () => context.newPage(),
    // Opens the popup in a tab, as if it had been opened on the site's page.
    async openPopup() {
      const popup = await context.newPage();
      await popup.addInitScript(() => {
        const query = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = async () =>
          (await query({})).filter((tab) => tab.url?.endsWith("/page"));
      });
      await popup.goto(`${origin}/popup/popup.html`);
      return popup;
    },
    close: () => context.close(),
  };
}

module.exports = { startChromium };

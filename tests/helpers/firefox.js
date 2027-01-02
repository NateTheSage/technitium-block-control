// Starts Firefox with the extension. Playwright can't load extensions in Firefox, so this uses
// Selenium and offers the few Playwright functions that the tests need.
const fs = require("node:fs");
const path = require("node:path");
const { Builder } = require("selenium-webdriver");
const { Command } = require("selenium-webdriver/lib/command");
const firefox = require("selenium-webdriver/firefox");
const { buildFirefox } = require("../../scripts/buildFirefox.js");

const TIMEOUT = 5000;
const UUID = "7c0f5b1e-51ab-4c0c-9b0e-2f1f0a5d7e11";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page: finds the elements a locator describes.
function findElements(steps) {
  const text = (el) => el.textContent.replace(/\s+/g, " ").trim().toLowerCase();
  let found = [document];
  for (const step of steps) {
    if (step.nth !== undefined) {
      found = found.slice(step.nth, step.nth + 1);
      continue;
    }
    found = found.flatMap((root) => [...root.querySelectorAll(step.css)]);
    if (step.hasText) found = found.filter((el) => text(el).includes(step.hasText));
    if (step.name) {
      found = found.filter((el) =>
        step.exact ? text(el) === step.name : text(el).includes(step.name),
      );
    }
  }
  return found;
}

class Locator {
  constructor(page, steps) {
    this.page = page;
    this.steps = steps;
  }
  #with(step) {
    return new Locator(this.page, [...this.steps, step]);
  }
  locator(css, { hasText } = {}) {
    return this.#with({ css, hasText: hasText?.toLowerCase() });
  }
  getByRole(role, { name, exact } = {}) {
    return this.#with({ css: role, name: name?.toLowerCase(), exact });
  }
  nth(nth) {
    return this.#with({ nth });
  }
  first() {
    return this.nth(0);
  }
  all() {
    return this.page.run((d) =>
      d.executeScript(`return (${findElements})(arguments[0])`, this.steps),
    );
  }
  // Repeats `fn` until it succeeds on a visible element; pages re-render at any time.
  async #onVisible(fn, timeout = TIMEOUT) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      const [element] = await this.all();
      if (element) {
        try {
          const done = await this.page.run(async () => {
            if (!(await element.isDisplayed())) return false;
            return { value: await fn(element) };
          });
          if (done) return done.value;
        } catch (e) {
          last = e;
        }
      }
      await sleep(30);
    }
    throw new Error(`Timed out: ${JSON.stringify(this.steps)} ${last?.message || ""}`);
  }
  waitFor({ timeout } = {}) {
    return this.#onVisible(() => {}, timeout);
  }
  click() {
    return this.#onVisible(async (el) => {
      if (!(await el.isEnabled())) throw new Error("disabled");
      await el.click();
    });
  }
  fill(value) {
    return this.#onVisible(async (el) => {
      await el.clear();
      if (value) await el.sendKeys(value);
    });
  }
  inputValue() {
    return this.#onVisible((el) => el.getProperty("value"));
  }
  innerText() {
    return this.#onVisible((el) => el.getProperty("innerText"));
  }
  async allInnerTexts() {
    const elements = await this.all();
    return this.page.run(() => Promise.all(elements.map((e) => e.getProperty("innerText"))));
  }
  async count() {
    return (await this.all()).length;
  }
  async isVisible() {
    const [element] = await this.all();
    return !!element && this.page.run(() => element.isDisplayed());
  }
  async isHidden() {
    return !(await this.isVisible());
  }
}

class Page {
  constructor(session, handle) {
    this.session = session;
    this.handle = handle;
  }
  // WebDriver has one current tab, so commands for different tabs must not overlap.
  run(fn) {
    return this.session.exclusive(async (driver) => {
      await driver.switchTo().window(this.handle);
      return fn(driver);
    });
  }
  goto(url) {
    return this.run((d) => d.get(url));
  }
  reload() {
    return this.run((d) => d.navigate().refresh());
  }
  locator(css, options) {
    return new Locator(this, []).locator(css, options);
  }
  getByRole(role, options) {
    return new Locator(this, []).getByRole(role, options);
  }
  click(css) {
    return this.locator(css).click();
  }
  // Starts `fn` and polls for its result, so that several calls can run at the same time.
  async evaluate(fn, arg) {
    const id = `r${++this.session.calls}`;
    await this.run((d) =>
      d.executeScript(
        `const [id, arg] = arguments;
         const results = (window.tacResults ??= {});
         (async () => (${fn})(arg))().then(
           (value) => (results[id] = { value }),
           (e) => (results[id] = { error: String(e) }),
         );`,
        id,
        arg,
      ),
    );
    for (;;) {
      const res = await this.run((d) =>
        d.executeScript("return window.tacResults[arguments[0]]", id),
      );
      if (res?.error) throw new Error(res.error);
      if (res) return res.value ?? undefined;
      await sleep(20);
    }
  }
  async waitForEvent(name) {
    if (name !== "dialog") throw new Error(`Not supported: ${name}`);
    const end = Date.now() + TIMEOUT;
    while (Date.now() < end) {
      const message = await this.run((d) => d.switchTo().alert().getText()).catch(() => null);
      if (message !== null) {
        return {
          message: () => message,
          accept: () => this.run((d) => d.switchTo().alert().accept()),
          dismiss: () => this.run((d) => d.switchTo().alert().dismiss()),
        };
      }
      await sleep(30);
    }
    throw new Error("Timed out: dialog");
  }
}

// The popup asks for the active tab. In the tests it runs in a tab itself, so it gets the
// site's page instead.
function addTabsShim(dir) {
  fs.writeFileSync(
    path.join(dir, "popup/testShim.js"),
    `const query = chrome.tabs.query.bind(chrome.tabs);
     chrome.tabs.query = async () =>
       (await query({})).filter((tab) => tab.url?.endsWith("/page"));`,
  );
  const file = path.join(dir, "popup/popup.html");
  const html = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, html.replace("<script", '<script src="testShim.js"></script><script'));
}

async function startFirefox(profile, prefs = {}) {
  const extension = buildFirefox(path.join(profile, "extension"));
  addTabsShim(extension);
  const { id } = JSON.parse(
    fs.readFileSync(path.join(extension, "manifest.json"), "utf8"),
  ).browser_specific_settings.gecko;

  const options = new firefox.Options()
    .addArguments("-headless")
    .setPreference("extensions.webextensions.uuids", JSON.stringify({ [id]: UUID }))
    .setPreference("intl.accept_languages", "en-US")
    .setPreference("network.proxy.type", 0)
    // Keeps the client IP probe from leaving the machine.
    .setPreference("network.dns.native-is-localhost", true)
    .setAlertBehavior("ignore");
  for (const [name, value] of Object.entries(prefs)) options.setPreference(name, value);
  options.setAcceptInsecureCerts(true);
  if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY);

  // GECKOWEBDRIVER is the folder that GitHub's runners provide.
  const { GECKODRIVER, GECKOWEBDRIVER } = process.env;
  const service = new firefox.ServiceBuilder(
    GECKODRIVER || (GECKOWEBDRIVER && path.join(GECKOWEBDRIVER, "geckodriver")),
  ).addArguments("--allow-system-access"); // required to open extension pages
  const driver = await new Builder()
    .forBrowser("firefox")
    .setFirefoxOptions(options)
    .setFirefoxService(service)
    .build();

  let queue = Promise.resolve();
  const session = {
    calls: 0,
    exclusive(fn) {
      const result = queue.then(() => fn(driver));
      queue = result.catch(() => {});
      return result;
    },
  };

  try {
    await driver.execute(
      new Command("install addon").setParameter("path", extension).setParameter("temporary", true),
    );
  } catch (e) {
    await driver.quit();
    throw e;
  }

  const origin = `moz-extension://${UUID}`;
  const newPage = () =>
    session.exclusive(async () => {
      await driver.switchTo().newWindow("tab");
      return new Page(session, await driver.getWindowHandle());
    });
  return {
    origin,
    newPage,
    async openPopup() {
      const popup = await newPage();
      await popup.goto(`${origin}/popup/popup.html`);
      return popup;
    },
    close: () => driver.quit(),
  };
}

module.exports = { startFirefox };

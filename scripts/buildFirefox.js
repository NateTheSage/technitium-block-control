// Creates the Firefox version in dist/firefox. The code is the same as for Chrome,
// only the manifest differs.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SOURCES = ["_locales", "background", "common", "icons", "options", "popup", "LICENSE.txt"];

function firefoxManifest(manifest) {
  const { options_page, background, ...rest } = manifest;
  return {
    ...rest,
    // For the connection test: shows whether Firefox uses its own encrypted DNS.
    permissions: [...rest.permissions, "dns"],
    options_ui: { page: options_page, open_in_tab: true },
    // Firefox runs background code in a page, not in a service worker.
    background: { scripts: [background.service_worker], type: background.type },
    // Firefox's default policy would turn requests to http:// servers into https://.
    content_security_policy: { extension_pages: "script-src 'self'" },
    browser_specific_settings: {
      gecko: {
        id: "technitium-block-control@natethesage.github.io",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
    },
  };
}

function buildFirefox(target = path.join(ROOT, "dist/firefox")) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  for (const name of SOURCES) {
    fs.cpSync(path.join(ROOT, name), path.join(target, name), { recursive: true });
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  fs.writeFileSync(
    path.join(target, "manifest.json"),
    `${JSON.stringify(firefoxManifest(manifest), null, 2)}\n`,
  );
  return target;
}

module.exports = { buildFirefox };

if (require.main === module) console.log(`Created ${buildFirefox()}`);

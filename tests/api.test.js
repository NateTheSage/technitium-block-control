const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch } = require("./helpers/extension.js");

test("the token is sent in the header, never in the URL", async (t) => {
  const ext = await launch(t);
  assert.ok((await ext.send({ action: "status" })).ok);
  await ext.send({ action: "blockedList" });
  ext.server.token = "changed"; // also not after the server rejects it
  assert.equal((await ext.send({ action: "status" })).errorKey, "error_invalid_token");
  for (const { header, params } of ext.server.requests) {
    assert.equal(header, "Bearer token");
    assert.ok(!params.has("token"));
  }
});

test("servers before version 15 get the token in the URL", async (t) => {
  const ext = await launch(t);
  ext.server.acceptsHeader = false;
  await ext.send({ action: "disable" });
  assert.equal(ext.server.blocking, false);
  const withHeader = () => ext.server.requests.filter((r) => r.header).length;
  const before = withHeader();
  await ext.send({ action: "enable" });
  assert.equal(ext.server.blocking, true);
  assert.equal(withHeader(), before, "remembered after the first request");
});

for (const [uiLanguage, notReachable, invalid] of [
  ["en", "Technitium server returned HTTP error 500.", "The API token is invalid."],
  ["de", "Der Technitium-Server meldet HTTP-Fehler 500.", "Das API-Token ist ungültig."],
]) {
  test(`errors are shown in the selected language (${uiLanguage})`, async (t) => {
    const ext = await launch(t);
    await ext.storageSet({ uiLanguage });
    ext.server.failing.set("/api/settings/get", "down");
    const popup = await ext.openPopup();
    await popup.locator("#state", { hasText: notReachable }).waitFor();
    ext.server.failing.clear();
    ext.server.token = "changed";
    await popup.reload();
    await popup.locator("#state", { hasText: invalid }).waitFor();
    await popup.locator("#pageStatus", { hasText: invalid }).waitFor();
  });
}

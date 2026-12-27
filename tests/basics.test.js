const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch } = require("./helpers/extension.js");

const blocked = (qname) => ({ qname, responseType: "Blocked", rcode: "NxDomain" });

test("blocking can be switched off and on", async (t) => {
  const ext = await launch(t);
  assert.equal((await ext.send({ action: "status" })).enableBlocking, true);
  await ext.send({ action: "disable" });
  assert.equal(ext.server.blocking, false);
  await ext.send({ action: "enable" });
  assert.equal(ext.server.blocking, true);
});

test("the popup lists blocked domains", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [blocked("ads.test"), blocked("ads.test")];
  const popup = await ext.openPopup();
  const row = popup.locator("#blockedList .rowItem");
  await row.waitFor();
  assert.equal(await row.locator(".domain").innerText(), "ads.test");
  assert.match(await row.locator(".count").innerText(), /^2×/);
});

test("allow and remove allow update the server", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "allowDomain", domain: "Ads.Test." });
  assert.deepEqual([...ext.server.allowed], ["ads.test"]);
  await ext.send({ action: "removeAllowDomain", domain: "ads.test" });
  assert.deepEqual([...ext.server.allowed], []);
});

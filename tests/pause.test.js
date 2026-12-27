const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch } = require("./helpers/extension.js");

const MINUTE = 60_000;

test("a pause started elsewhere shows its countdown", async (t) => {
  const ext = await launch(t);
  ext.server.blocking = false;
  ext.server.pausedUntil = Date.now() + 10 * MINUTE;
  const status = await ext.send({ action: "status" });
  assert.equal(status.tempUntil, ext.server.pausedUntil);
  const popup = await ext.openPopup();
  await popup.locator("#timerState", { hasText: "10 min" }).waitFor({ timeout: 5000 });
});

test("the server alone ends a pause", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempDisable", minutes: 5 });
  assert.equal(ext.server.blocking, false);
  assert.equal((await ext.send({ action: "status" })).tempUntil, ext.server.pausedUntil);
  // An own alarm would end the pause early if it were extended elsewhere.
  assert.deepEqual(await ext.alarms(), []);
});

test("no countdown is shown once blocking is back on", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempDisable", minutes: 5 });
  ext.server.blocking = true; // re-enabled in the web console
  assert.equal((await ext.send({ action: "status" })).tempUntil, null);
});

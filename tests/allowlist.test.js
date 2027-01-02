const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch, waitFor } = require("./helpers/extension.js");

const MINUTE = 60_000;
const STATE = "tempAllows";
const LEGACY_STATE = "tempAllowState"; // until 0.4.0

const expire = async (ext, domain) => {
  const state = await ext.storageGet(STATE);
  state.default[domain] = Date.now() - 1000;
  await ext.storageSet({ [STATE]: state });
};
const stored = async (ext) => (await ext.storageGet(STATE))?.default || {};

test("a temporary allow is removed when it expires", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 30 });
  assert.ok(ext.server.allowed.has("ads.test"));

  const [alarm] = await ext.alarms();
  await expire(ext, "ads.test");
  await ext.createAlarm(alarm.name, Date.now());
  await waitFor(() => !ext.server.allowed.has("ads.test"), "allow removed");
  await waitFor(
    async () => !(await stored(ext))["ads.test"],
    "state cleared",
  );
});

test("failed cleanup is retried and shown in the popup", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 30 });
  ext.server.failing.set("/api/allowed/delete", "down");

  const [alarm] = await ext.alarms();
  await expire(ext, "ads.test");
  const before = Date.now();
  await ext.createAlarm(alarm.name, before);
  const deletes = () =>
    ext.server.requests.filter((r) => r.path === "/api/allowed/delete").length;
  await waitFor(() => deletes() > 0, "first attempt");
  await waitFor(async () => {
    const [retry] = await ext.alarms();
    return retry && retry.scheduledTime > before + 1000;
  }, "retry scheduled");
  assert.ok(ext.server.allowed.has("ads.test"));

  const popup = await ext.openPopup();
  const notice = popup.locator("#overdueNotice");
  await notice.waitFor({ timeout: 5000 });
  assert.match(await notice.innerText(), /ads\.test/);

  ext.server.failing.clear();
  const status = await ext.send({ action: "status" });
  assert.deepEqual(status.overdue, []);
  assert.ok(!ext.server.allowed.has("ads.test"));
  assert.deepEqual(await ext.alarms(), []);
});

test("overdue allows are still reported while the server is unreachable", async (t) => {
  const ext = await launch(t);
  await ext.storageSet({ [LEGACY_STATE]: { "ads.test": Date.now() - 1000 } });
  ext.server.failing.set("/api/settings/get", "down");
  ext.server.failing.set("/api/allowed/delete", "down");
  const status = await ext.send({ action: "status" });
  assert.ok(status.error);
  assert.deepEqual(status.overdue.map((o) => o.domain), ["ads.test"]);
});

test("a permanent allow cancels the temporary one", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 30 });
  await ext.send({ action: "allowDomain", domain: "ads.test" });
  assert.ok(ext.server.allowed.has("ads.test"));
  assert.deepEqual(await stored(ext), {});
  assert.deepEqual(await ext.alarms(), []);
});

test("removing an allow cancels the temporary one", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 30 });
  await ext.send({ action: "removeAllowDomain", domain: "ads.test" });
  assert.ok(!ext.server.allowed.has("ads.test"));
  assert.deepEqual(await stored(ext), {});
  assert.deepEqual(await ext.alarms(), []);
});

test("temp allow leaves an existing permanent allow alone", async (t) => {
  const ext = await launch(t);
  ext.server.allowed.add("ads.test");
  const res = await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.ok(res.ok);
  assert.deepEqual(await stored(ext), {});
  assert.deepEqual(await ext.alarms(), []);
});

test("temp allow is refused when existing allows can't be checked", async (t) => {
  const ext = await launch(t);
  ext.server.failing.set("/api/allowed/list", "denied");
  const res = await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.ok(res.error);
  assert.deepEqual([...ext.server.allowed], []);
});

test("repeating temp allow extends it", async (t) => {
  const ext = await launch(t);
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 5 });
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 60 });
  const until = (await stored(ext))["ads.test"];
  assert.ok(until > Date.now() + 59 * MINUTE);
});

test("simultaneous temp allows are all remembered", async (t) => {
  const ext = await launch(t);
  const domains = ["a.test", "b.test", "c.test", "d.test"];
  await Promise.all(
    domains.map((domain) => ext.send({ action: "tempAllowDomain", domain })),
  );
  assert.deepEqual(Object.keys(await stored(ext)).sort(), domains);
});

test("a temp allow the server may have applied is still cleaned up", async (t) => {
  const ext = await launch(t);
  ext.server.failing.set("/api/allowed/add", "down");
  const res = await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.ok(res.error);
  ext.server.allowed.add("ads.test"); // applied, but the response got lost
  ext.server.failing.clear();
  await ext.send({ action: "status" });
  assert.ok(!ext.server.allowed.has("ads.test"));
});

test("only exactly matching domains count as allowed", async (t) => {
  const ext = await launch(t);
  ext.server.allowed.add("tracker.ads.test");
  const { allowed } = await ext.send({
    action: "allowedStatusBatch",
    domains: ["ads.test", "tracker.ads.test", "other.test"],
  });
  assert.deepEqual(allowed, {
    "ads.test": false,
    "tracker.ads.test": true,
    "other.test": false,
  });
});

test("a temporary allow can be made permanent from the popup", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [{ qname: "ads.test", responseType: "Blocked" }];
  await ext.send({ action: "tempAllowDomain", domain: "ads.test", minutes: 30 });
  const popup = await ext.openPopup();
  const row = popup.locator("#blockedList .rowItem");
  await row.locator(".tag.temp").waitFor({ timeout: 5000 });
  await row.getByRole("button", { name: "Allow", exact: true }).click();
  await waitFor(
    async () => !(await stored(ext))["ads.test"],
    "timer cancelled",
  );
  assert.ok(ext.server.allowed.has("ads.test"));
});

test("an alarm left over from 0.3.2 still triggers cleanup", async (t) => {
  const ext = await launch(t);
  ext.server.allowed.add("ads.test");
  await ext.storageSet({ [LEGACY_STATE]: { "ads.test": Date.now() - 1000 } });
  await ext.createAlarm("tempAllow::ads.test", Date.now());
  await waitFor(() => !ext.server.allowed.has("ads.test"), "allow removed");
});

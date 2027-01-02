const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch, waitFor } = require("./helpers/extension.js");

const names = ["Primary", "Backup"];
const blocked = (qname, extra) => ({ qname, responseType: "Blocked", ...extra });
const failedOn = (res) => res.failures.map((f) => f.server);

test("the blocked list combines all servers", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  primary.logEntries = [blocked("both.test"), blocked("one.test")];
  backup.logEntries = [
    blocked("both.test"),
    blocked("both.test"),
    { qname: "one.test", responseType: "Recursive", rcode: "NxDomain" },
    blocked("two.test", { clientIpAddress: "10.0.0.9" }), // another device
  ];
  const res = await ext.send({ action: "blockedList" });
  assert.deepEqual(
    res.items.map((i) => [i.domain, i.kind, i.count]),
    [["both.test", "blocked", 3], ["one.test", "blocked", 1]],
  );
  assert.deepEqual(res.failures, []);
});

test("one server seeing this device is enough", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  primary.clientIps = [];
  backup.logEntries = [blocked("ads.test")];
  const res = await ext.send({ action: "blockedList" });
  assert.deepEqual(res.items.map((i) => i.domain), ["ads.test"]);
});

test("changes apply to all servers", async (t) => {
  const ext = await launch(t, { names });
  const all = (check) => assert.ok(ext.servers.every(check));
  await ext.send({ action: "allowDomain", domain: "ads.test" });
  all((s) => s.allowed.has("ads.test"));
  await ext.send({ action: "removeAllowDomain", domain: "ads.test" });
  all((s) => !s.allowed.has("ads.test"));
  await ext.send({ action: "tempDisable", minutes: 5 });
  all((s) => !s.blocking && s.pausedUntil);
  await ext.send({ action: "enable" });
  all((s) => s.blocking);
});

test("temp allow tracks each server separately", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  backup.allowed.add("ads.test"); // permanent there
  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.deepEqual(Object.keys(await ext.storageGet("tempAllows")), ["primary"]);

  await ext.storageSet({ tempAllows: { primary: { "ads.test": 1 } } });
  const status = await ext.send({ action: "status" });
  assert.deepEqual(status.overdue, []);
  assert.ok(!primary.allowed.has("ads.test"));
  assert.ok(backup.allowed.has("ads.test"));
});

test("cleanup on one server doesn't wait for the other", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  await ext.storageSet({
    tempAllows: { primary: { "ads.test": 1 }, backup: { "ads.test": 1 } },
  });
  backup.failing.set("/api/allowed/delete", "down");
  const status = await ext.send({ action: "status" });
  assert.deepEqual(status.overdue, [{ domain: "ads.test", server: "Backup" }]);
  assert.ok(!primary.allowed.has("ads.test"));
});

test("a server that is off doesn't stop the others", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  await backup.close();
  primary.logEntries = [blocked("ads.test")];

  const status = await ext.send({ action: "status" });
  assert.equal(status.enableBlocking, true);
  assert.deepEqual(failedOn(status), ["Backup"]);

  const popup = await ext.openPopup();
  await popup.locator("#serverNotice", { hasText: "Backup" }).waitFor();
  const row = popup.locator("#blockedList .rowItem");
  await row.getByRole("button", { name: "Allow", exact: true }).click();
  await popup.locator("#actionNotice", { hasText: "Not applied on Backup" }).waitFor();
  await row.getByRole("button", { name: "Remove Allow" }).waitFor();
  assert.ok(primary.allowed.has("ads.test"));
  assert.match(await popup.locator("#actionNotice").innerText(), /Backup/);
});

test("a server that hangs only delays the popup briefly", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  backup.hanging = true;
  primary.logEntries = [blocked("ads.test")];
  const start = Date.now();
  assert.deepEqual(failedOn(await ext.send({ action: "status" })), ["Backup"]);
  const list = await ext.send({ action: "blockedList" });
  assert.deepEqual(failedOn(list), ["Backup"]);
  assert.equal(list.items.length, 1);
  assert.ok(Date.now() - start < 6000, `took ${Date.now() - start} ms`);
});

test("all servers failing is an error that names each one", async (t) => {
  const ext = await launch(t, { names });
  await Promise.all(ext.servers.map((s) => s.close()));
  const status = await ext.send({ action: "status" });
  assert.equal(status.errorKey, "error_unreachable");
  assert.deepEqual(failedOn(status), names);
});

test("the popup shows when servers differ", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  backup.blocking = false;
  primary.allowed.add("ads.test");
  primary.logEntries = [blocked("ads.test")];

  const popup = await ext.openPopup();
  await popup.locator("#state", { hasText: "OFF on Backup" }).waitFor();
  const row = popup.locator("#blockedList .rowItem");
  await row.locator(".tag.partial", { hasText: "allowed on Primary" }).waitFor();
  await row.getByRole("button", { name: "Remove Allow" }).waitFor();
  await row.getByRole("button", { name: "Allow", exact: true }).click();
  await waitFor(() => backup.allowed.has("ads.test"), "allowed on both");
  await popup.locator("#toggle", { hasText: "Enable" }).click();
  await waitFor(() => backup.blocking, "blocking on again");
});

test("a replaced query log app is found again", async (t) => {
  const ext = await launch(t, { names });
  await ext.send({ action: "blockedList" });
  const [primary] = ext.servers;
  primary.loggerClass = "QueryLogsMySql.App";
  primary.logEntries = [blocked("ads.test")];
  const res = await ext.send({ action: "blockedList" });
  assert.deepEqual(res.failures, []);
  assert.equal(res.items.length, 1);
});

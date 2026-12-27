const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch } = require("./helpers/extension.js");
const { joinCluster, startMockTechnitium } = require("./helpers/mockTechnitium.js");

const blocked = (qname) => ({ qname, responseType: "Blocked" });
const failedOn = (res) => res.failures.map((f) => f.server);

// `entries` cluster members are in the settings; `size` is the size of the cluster.
async function launchCluster(t, { entries = ["Primary"], size = 2, extra = [] } = {}) {
  const ext = await launch(t, { names: [...entries, ...extra] });
  const nodes = ext.servers.slice(0, entries.length);
  while (nodes.length < size) {
    const mock = await startMockTechnitium();
    t.after(() => mock.closed || mock.close());
    nodes.push(mock);
  }
  return { ext, nodes, others: ext.servers.slice(entries.length), ...joinCluster(nodes) };
}

test("one entry covers the logs and blocking of the whole cluster", async (t) => {
  const { ext, nodes } = await launchCluster(t);
  const [primary, secondary] = nodes;
  primary.clientIps = []; // only the secondary sees this device
  primary.logEntries = [blocked("both.test")];
  secondary.logEntries = [blocked("both.test"), blocked("two.test")];
  const list = await ext.send({ action: "blockedList" });
  assert.deepEqual(
    list.items.map((i) => [i.domain, i.count]).sort(),
    [["both.test", 2], ["two.test", 1]],
  );

  await ext.send({ action: "disable" });
  assert.ok(nodes.every((n) => !n.blocking));
  primary.blocking = true;
  assert.deepEqual((await ext.send({ action: "status" })).offOnlyOn, ["n2"]);
});

test("allows go to the primary, also through a secondary", async (t) => {
  const { ext, nodes, sync } = await launchCluster(t);
  nodes.reverse(); // the server in the settings becomes the secondary
  joinCluster(nodes);
  const [primary, secondary] = nodes;

  const res = await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.equal(res.syncing, true);
  assert.deepEqual(res.failures, []);
  assert.ok(primary.allowed.has("ads.test"));

  // The secondary hasn't caught up yet; that isn't a difference between servers.
  assert.ok(!secondary.allowed.has("ads.test"));
  const status = await ext.send({ action: "allowedStatusBatch", domains: ["ads.test"] });
  assert.equal(status.allowed["ads.test"], true);
  assert.deepEqual(status.partlyAllowed, {});

  await ext.storageSet({ tempAllows: { primary: { "ads.test": 1 } } });
  assert.deepEqual((await ext.send({ action: "status" })).overdue, []);
  assert.ok(!primary.allowed.has("ads.test"));
  sync();
});

test("two entries of one cluster count as one, and either is enough", async (t) => {
  const { ext, nodes } = await launchCluster(t, { entries: ["Primary", "Backup"] });
  const [primary, backup] = nodes;
  for (const n of nodes) n.logEntries = [blocked("ads.test")];
  assert.equal((await ext.send({ action: "blockedList" })).items[0].count, 2);
  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.deepEqual(Object.keys(await ext.storageGet("tempAllows")), ["primary"]);

  await primary.close();
  const status = await ext.send({ action: "status" });
  assert.equal(status.enableBlocking, true);
  assert.deepEqual(failedOn(status), ["Primary"]);
  assert.equal((await ext.send({ action: "blockedList" })).items[0].count, 1);

  // Without the primary, nothing can be allowed, and the popup has to say so.
  const allow = await ext.send({ action: "allowDomain", domain: "x.test" });
  assert.equal(allow.errorKey, "error_unreachable");
  assert.deepEqual(failedOn(allow), ["lab.test"]);
  assert.ok(!backup.allowed.has("x.test"));
});

test("cleanup is retried when the primary couldn't be reached", async (t) => {
  const { ext, nodes } = await launchCluster(t, { entries: ["Primary", "Backup"] });
  await ext.send({ action: "status" });
  await ext.storageSet({ tempAllows: { primary: { "ads.test": 1 } } });
  await nodes[0].close();
  const { overdue } = await ext.send({ action: "status" });
  assert.deepEqual(overdue.map((o) => o.domain), ["ads.test"]);
  assert.ok((await ext.alarms()).some((a) => (a.name || a) === "tempAllowCleanup"));
});

test("a node that hangs only delays the popup briefly", async (t) => {
  const { ext, nodes } = await launchCluster(t);
  nodes[0].logEntries = [blocked("ads.test")];
  nodes[1].hanging = true;
  const start = Date.now();
  assert.deepEqual(failedOn(await ext.send({ action: "status" })), ["n2"]);
  const list = await ext.send({ action: "blockedList" });
  assert.deepEqual(failedOn(list), ["n2"]);
  assert.equal(list.items.length, 1);
  assert.ok(Date.now() - start < 6000, `took ${Date.now() - start} ms`);
});

test("a cluster and an independent server work together", async (t) => {
  const { ext, nodes, others } = await launchCluster(t, { extra: ["Attic"] });
  const all = [...nodes, ...others];
  for (const n of all) n.logEntries = [blocked("ads.test")];
  assert.equal((await ext.send({ action: "blockedList" })).items[0].count, 3);

  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  assert.ok(nodes[0].allowed.has("ads.test") && others[0].allowed.has("ads.test"));
  assert.deepEqual(
    Object.keys(await ext.storageGet("tempAllows")).sort(),
    ["attic", "primary"],
  );

  others[0].allowed.clear();
  const status = await ext.send({ action: "allowedStatusBatch", domains: ["ads.test"] });
  assert.deepEqual(status.partlyAllowed, { "ads.test": ["lab.test"] });
});

test("removing one of two cluster entries keeps its temporary allows", async (t) => {
  const { ext, nodes } = await launchCluster(t, { entries: ["Primary", "Backup"] });
  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  const servers = (await ext.storageGet("servers")).slice(1);
  assert.equal((await ext.send({ action: "saveServers", servers })).ok, true);
  assert.ok(nodes[0].allowed.has("ads.test"));
  assert.deepEqual(Object.keys(await ext.storageGet("tempAllows")), ["backup"]);
});

test("the popup says that the other cluster servers follow later", async (t) => {
  const { ext, nodes } = await launchCluster(t);
  nodes[0].logEntries = [blocked("ads.test")];
  const popup = await ext.openPopup();
  await popup
    .locator("#blockedList .rowItem")
    .getByRole("button", { name: "Allow", exact: true })
    .click();
  await popup.locator("#syncNotice", { hasText: "10 seconds" }).waitFor();
  assert.ok(await popup.locator("#actionNotice").isHidden());
});

test("the connection test reports cluster, permissions and device", async (t) => {
  const { ext, nodes } = await launchCluster(t);
  const all = { canView: true, canModify: true, canDelete: true };
  nodes[0].permissions = { Settings: all, Logs: all, Allowed: { canView: true } };
  const options = await ext.openOptions();
  const results = options.locator("#testResults");
  await options.click("#test");
  await results.locator("li", { hasText: "seen as 10.0.0.5" }).waitFor();
  const text = await results.innerText();
  assert.match(text, /Primary: connected \(Technitium 15\.6\.2\)/);
  assert.match(text, /Cluster lab\.test detected: n1\.lab\.test, n2\.lab\.test/);
  assert.match(text, /lacks these permissions: Allowed: Modify, Allowed: Delete/);
});

test("the connection test warns if the browser bypasses the servers", async (t) => {
  const ext = await launch(t, { names: ["Primary", "Backup"] });
  for (const s of ext.servers) s.clientIps = [];
  ext.servers[1].token = "other";
  const before = await ext.storageGet("servers");
  const options = await ext.openOptions();
  await options.click("#test");
  const results = options.locator("#testResults");
  await results.locator("li", { hasText: "secure DNS" }).waitFor();
  assert.match(await results.innerText(), /⚠️ Backup: .*token/i);
  assert.deepEqual(await ext.storageGet("servers"), before);
});

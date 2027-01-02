const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch } = require("./helpers/extension.js");

const names = ["Primary", "Backup"];
const field = (options, i, cls) => options.locator(".server").nth(i).locator(cls);
const save = async (options, message) => {
  await options.click("#save");
  await options.locator("#status", { hasText: message }).waitFor();
};

test("settings from 0.4.0 become the first server and stay in place", async (t) => {
  const ext = await launch(t);
  const options = await ext.openOptions();
  assert.equal(await field(options, 0, ".serverUrl").inputValue(), ext.server.baseUrl);
  await options.click("#addServer");
  await field(options, 1, ".serverName").fill("Backup");
  await field(options, 1, ".serverUrl").fill("http://127.0.0.1:1/");
  await field(options, 1, ".serverKey").fill("key");
  await save(options, "Saved");

  const servers = await ext.storageGet("servers");
  assert.equal(servers[0].id, "default");
  assert.deepEqual({ ...servers[1], id: "" }, {
    id: "",
    name: "Backup",
    baseUrl: "http://127.0.0.1:1",
    apiKey: "key",
  });
  assert.equal(await ext.storageGet("baseUrl"), ext.server.baseUrl);
  assert.equal(await ext.storageGet("apiKey"), "token");
});

test("invalid entries are not saved", async (t) => {
  const ext = await launch(t, { names });
  const before = await ext.storageGet("servers");
  const options = await ext.openOptions();
  const url = field(options, 1, ".serverUrl");

  await url.fill("10.0.0.2:5380");
  await save(options, "not a valid URL");
  await url.fill(`${ext.server.baseUrl}/`);
  await save(options, "more than once");
  await url.fill("http://10.0.0.2:5380");
  await field(options, 1, ".serverKey").fill("");
  await save(options, "is missing");
  assert.deepEqual(await ext.storageGet("servers"), before);
});

test("removing a server ends its temporary allows first", async (t) => {
  const ext = await launch(t, { names });
  const [primary, backup] = ext.servers;
  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  const options = await ext.openOptions();
  await field(options, 1, ".removeServer").click();
  await save(options, "Saved");
  assert.ok(!backup.allowed.has("ads.test"));
  assert.ok(primary.allowed.has("ads.test"));
  assert.deepEqual(Object.keys(await ext.storageGet("tempAllows")), ["primary"]);
});

test("removing an unreachable server with temporary allows asks first", async (t) => {
  const ext = await launch(t, { names });
  const [, backup] = ext.servers;
  await ext.send({ action: "tempAllowDomain", domain: "ads.test" });
  await backup.close();
  const options = await ext.openOptions();
  await field(options, 1, ".removeServer").click();

  const answer = async (accept) => {
    const [dialog] = await Promise.all([
      options.waitForEvent("dialog"),
      options.click("#save", { noWaitAfter: true }),
    ]);
    assert.match(dialog.message(), /ads\.test \(Backup\)/);
    await (accept ? dialog.accept() : dialog.dismiss());
  };
  await answer(false);
  await options.locator("#save:enabled").waitFor();
  assert.equal((await ext.storageGet("servers")).length, 2);
  assert.ok((await ext.storageGet("tempAllows")).backup);

  await answer(true);
  await options.locator("#status", { hasText: "Saved" }).waitFor();
  assert.equal((await ext.storageGet("servers")).length, 1);
  assert.deepEqual(Object.keys(await ext.storageGet("tempAllows")), ["primary"]);
});

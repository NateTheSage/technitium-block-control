const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const keys = (locale) =>
  Object.keys(JSON.parse(read(`_locales/${locale}/messages.json`))).sort();

test("both languages have the same messages", () => {
  assert.deepEqual(keys("de"), keys("en"));
});

test("every background error has a message", () => {
  const source = fs
    .readdirSync(path.join(root, "background"))
    .map((f) => read(`background/${f}`))
    .join("\n");
  const used = source.match(/(?<=")error_\w+(?=")/g);
  assert.deepEqual([...new Set(used)].sort(), keys("en").filter((k) => k.startsWith("error_")));
});

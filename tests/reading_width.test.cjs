const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openReader } = require("./reader.cjs");

test("reading width previews, cancels, saves and follows the available pane", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reader-width-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "paper.md"), "# Paper\n\nText");
  const config = path.join(dir, "config.json");
  fs.writeFileSync(config, JSON.stringify({ preferences: { content_width: "medium", theme: "dark" } }));
  const page = await openReader(t, dir);
  const input = page.locator("#reader-width");
  const reader = page.locator("#reader-container");
  const width = async () => (await reader.boundingBox()).width;
  const assertPercent = async percent => {
    const available = await page.locator("#reader-scroll").evaluate(el => {
      const css = getComputedStyle(el);
      return el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    });
    assert.ok(Math.abs(await width() - available * percent / 100) < 1);
  };
  const save = async (percent, key) => {
    await input.fill(String(percent));
    const response = page.waitForResponse(r => r.url().endsWith("/api/preferences"));
    await input.press(key);
    assert.ok((await response).ok());
    assert.equal(JSON.parse(fs.readFileSync(config, "utf8")).preferences.content_width, percent);
  };

  await page.waitForSelector(".annotatable-body");
  await page.setViewportSize({ width: 1800, height: 800 });
  await page.reload();
  await page.waitForSelector(".annotatable-body");
  assert.ok(Math.abs(await width() - 880) < 6);
  const initial = await input.inputValue();
  await input.fill("63");
  await assertPercent(63);
  await input.press("Escape");
  assert.equal(await input.inputValue(), initial);
  await assertPercent(Number(initial));
  assert.equal(JSON.parse(fs.readFileSync(config, "utf8")).preferences.content_width, "medium");
  await save(Number(initial), "Enter");
  await save(73, "Enter");
  await page.reload();
  await page.waitForSelector(".annotatable-body");
  assert.equal(await input.inputValue(), "73");
  await assertPercent(73);
  await page.click("#btn-toggle-left");
  await page.click("#btn-toggle-right");
  await assertPercent(73);
  for (const invalid of ["", "0", "101", "52.5"]) {
    await input.fill(invalid);
    await input.press("Tab");
    assert.equal(await input.inputValue(), "73");
    await assertPercent(73);
  }
  await save(100, "Tab");
  await assertPercent(100);

  const preset = page.getByRole("button", { name: "切换阅读宽度" });
  const cycle = async expected => {
    const response = page.waitForResponse(r => r.url().endsWith("/api/preferences"));
    await preset.click();
    assert.equal((await response).request().postDataJSON().content_width, expected);
    assert.equal(await input.inputValue(), String(expected));
    await assertPercent(expected);
  };
  for (const percent of [25, 50, 75, 100, 25]) await cycle(percent);
  await input.fill("63");
  await cycle(75);
  await page.reload();
  await page.waitForSelector(".annotatable-body");
  assert.equal(await input.inputValue(), "75");
  await assertPercent(75);
});

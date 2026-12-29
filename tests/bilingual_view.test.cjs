const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openReader } = require("./reader.cjs");

test("each bilingual card can switch language independently of the document default", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reader-language-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = fs.readFileSync("examples/01-bilingual.md", "utf8")
    + "\n\n<!-- source-block: wait:03 -->\n\nEnglish only.\n";
  fs.writeFileSync(path.join(dir, "a.md"), source);
  fs.writeFileSync(path.join(dir, "b.md"), "Plain Markdown.");
  fs.mkdirSync(path.join(dir, "_annotations"));
  const file = path.join(dir, "_annotations", "annotations.json");
  const original = JSON.stringify({ annotations: [{
    id: "first", file: "a.md", block_id: "wait:01", lang: "en", anchor_mode: "selection",
    quote: "ten minutes", status: "open", comment: "检查", tag: "润色",
  }] });
  fs.writeFileSync(file, original);
  const page = await openReader(t, dir);
  const cards = page.locator(".bilingual-card");
  const first = cards.nth(0), second = cards.nth(1), third = cards.nth(2);
  const expectView = async (card, view) => {
    assert.equal(await card.locator('.block-view button[aria-pressed="true"]').getAttribute("data-block-view"), view);
    assert.equal(await card.locator('.lang-pane[data-lang="en"]').isVisible(), view !== "zh");
    assert.equal(await card.locator('.lang-pane[data-lang="zh"]').isVisible(), view !== "en");
  };
  await first.locator("mark").waitFor();
  await first.getByRole("button", { name: "中文" }).click();
  await expectView(first, "zh");
  await expectView(second, "both");
  await second.getByRole("button", { name: "英文" }).click();
  await page.click("#btn-font-inc");
  await page.click("#btn-width");
  await page.click("#btn-theme");
  await expectView(first, "zh");
  await expectView(second, "en");
  assert.equal(await second.locator(".katex-display").isVisible(), false);
  await page.click('[data-card-id="first"]');
  await first.locator("mark").waitFor();
  await expectView(first, "en");
  await expectView(second, "en");
  await page.click('[data-biview="both"]');
  await expectView(first, "both");
  await expectView(second, "both");
  await page.click('[data-biview="zh"]');
  await expectView(first, "zh");
  await expectView(second, "zh");
  assert.equal(await third.locator(".block-view").count(), 0);
  assert.ok(await third.locator(".lang-pane").isVisible());
  await second.getByRole("button", { name: "对照" }).click();
  await expectView(first, "zh");
  await expectView(second, "both");
  assert.ok(await second.locator(".katex-display").isVisible());
  await page.click('[data-file="b.md"]');
  await page.waitForSelector(".generic-block");
  assert.equal(await page.locator(".block-view").count(), 0);
  await page.click('[data-file="a.md"]');
  await expectView(second, "zh");
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

// Optional browser regressions. Run node --test tests/*.test.cjs with playwright-core and Chrome.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { openReader, selectContent } = require("./reader.cjs");

test("dark panes, tag filters and replacing a bilingual annotation without duplicating it", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reader-edit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = fs.readFileSync("examples/01-bilingual.md", "utf8");
  fs.writeFileSync(path.join(dir, "a.md"), source);
  for (let i = 1; i <= 20; i++) fs.writeFileSync(path.join(dir, i + ".md"), "# Other");
  const item = { id: "original", file: "a.md", block_id: "wait:01", lang: "en",
    anchor_mode: "selection", quote: "ten minutes", tag: "润色", comment: "检查时间", status: "open" };
  const annotations = [item, ...Array.from({ length: 8 }, (_, i) => ({
    ...item, id: "other" + i, anchor_mode: "block", lang: "both", quote: "", tag: "逻辑",
  }))];
  fs.mkdirSync(path.join(dir, "_annotations"));
  const file = path.join(dir, "_annotations", "annotations.json");
  const original = JSON.stringify({ annotations });
  fs.writeFileSync(file, original);
  const page = await openReader(t, dir);
  await page.click('[data-file="a.md"]');
  await page.waitForSelector(".katex-display");
  await page.click("#btn-theme");
  await page.click("#btn-theme");
  for (const id of ["#left-files-pane", "#reader-scroll", "#anno-list"]) {
    const style = await page.locator(id).evaluate(el => ({
      overflow: el.scrollHeight > el.clientHeight,
      track: getComputedStyle(el).scrollbarColor,
      scheme: getComputedStyle(el).colorScheme,
    }));
    assert.ok(style.overflow, id);
    assert.equal(style.scheme, "dark");
    assert.ok(style.track.endsWith(id === "#reader-scroll" ? "rgb(18, 19, 20)" : "rgb(25, 26, 27)"));
  }
  const edit = '[data-card-id="original"] [data-action="edit"]';
  await page.selectOption("#filter-tag", "润色");
  assert.equal(await page.locator(".anno-card").count(), 1);
  await page.click(edit);
  await page.fill("#composer-textarea", "检查公式");
  await page.fill("#custom-tag", "  公式核验  ");
  await page.click("#btn-reselect");
  await page.keyboard.press("Escape");
  assert.equal(await page.textContent("#composer-quote"), item.quote);
  await page.click("#btn-reselect");
  await selectContent(page.locator(".katex-display .mfrac").first());
  await page.click("#selection-fab");
  const quote = await page.textContent("#composer-quote");
  assert.ok(quote.startsWith("$$") && quote.endsWith("$$") && quote.includes("6.25"));
  assert.equal(await page.inputValue("#composer-textarea"), "检查公式");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  await page.keyboard.press("Control+Enter");
  await page.waitForSelector('mark[data-anno-id="original"] .katex-display');
  const saved = JSON.parse(fs.readFileSync(file, "utf8")).annotations;
  assert.equal(saved.length, annotations.length);
  assert.deepEqual(saved.slice(1), annotations.slice(1));
  assert.equal(saved[0].id, item.id);
  assert.equal(saved[0].block_id, "wait:02");
  assert.equal(saved[0].lang, "zh");
  assert.equal(saved[0].quote, quote);
  assert.equal(saved[0].end_offset - saved[0].start_offset, quote.length);
  assert.equal(saved[0].tag, "公式核验");
  assert.equal(await page.inputValue("#filter-tag"), "");
  await page.reload();
  await page.click('[data-file="a.md"]');
  await page.waitForSelector("mark .katex-display");
  assert.equal(await page.textContent('#filter-tag option[value="公式核验"]'), "公式核验 (1)");
  await page.selectOption("#filter-tag", "公式核验");
  assert.equal(await page.locator(".anno-card").count(), 1);
  await page.click("#btn-export");
  await page.waitForFunction(() => document.querySelector("#export-preview").value.includes("公式核验"));
  assert.ok((await page.inputValue("#export-preview")).includes(quote.replaceAll("\n", " ")));
  await page.click("[data-close=modal-export]");
  await page.click(edit);
  assert.equal(await page.textContent(".tag-pill.active"), "公式核验");
  await page.click("#btn-reselect");
  await page.click('[data-block-annotate="wait:01"]');
  await page.click("#btn-composer-save");
  await page.waitForSelector('[data-card-id="original"] .mode-tag');
  const block = JSON.parse(fs.readFileSync(file, "utf8")).annotations[0];
  assert.equal(block.anchor_mode, "block");
  assert.equal(block.lang, "both");
  assert.equal(block.quote, "");
  assert.equal(block.start_offset, null);
  assert.equal(await page.locator("mark.anno-mark").count(), 0);
  assert.equal(fs.readFileSync(path.join(dir, "a.md"), "utf8"), source);
});

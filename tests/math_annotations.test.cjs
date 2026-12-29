// Optional browser regression test. Requires Node.js, playwright-core and Chrome.
// Run from the repository root with: node --test tests/math_annotations.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { openReader, selectContent } = require("./reader.cjs");

test("formula selections, overlapping highlights and read-only legacy export", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reader-math-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tex = String.raw`\frac{a}{b}<2`;
  const sentence = `First $x$ then $x$ and $` + tex + "$ end.";
  fs.writeFileSync(path.join(dir, "a.md"), sentence + "\n\n$$\n" + tex + "\n$$\n\nAfter math.");
  fs.writeFileSync(path.join(dir, "b.md"), "Before $1+2<4$ after.");
  fs.mkdirSync(path.join(dir, "_annotations"));
  const file = path.join(dir, "_annotations", "annotations.json");
  const old = { file: "b.md", block_id: "b:b001", lang: "text", anchor_mode: "selection",
    status: "open", tag: "note", comment: "check" };
  const legacy = JSON.stringify({ annotations: [
    { ...old, id: "one", quote: "1+2<4", start_offset: null, end_offset: null },
    { ...old, id: "two", quote: "Before  after.", start_offset: 0, end_offset: 14, suffix: "\n" },
  ] });
  fs.writeFileSync(file, legacy);

  const page = await openReader(t, dir);
  const p = page.locator(".annotatable-body p").first();
  await p.waitFor();

  // Export an unopened chapter without rewriting its legacy anchors.
  await page.click("#btn-export");
  await page.waitForFunction(() => document.querySelector("#export-preview").value.length);
  const md = await page.inputValue("#export-preview");
  assert.equal(md.split("$1+2<4$").length - 1, 2);
  assert.ok(md.includes("Before $1+2<4$ after."));
  await page.click("[data-close=modal-export]");
  await page.click('[data-file="b.md"]');
  await page.waitForSelector("mark mark .katex");
  assert.equal(await page.locator(".anno-orphan-badge").count(), 0);
  assert.equal(fs.readFileSync(file, "utf8"), legacy);
  // A comment-only edit must not write the reconstructed TeX into the legacy quote.
  await page.click('[data-card-id="one"] [data-action="edit"]');
  assert.equal(await page.textContent("#composer-quote"), "$1+2<4$");
  await page.fill("#composer-textarea", "revised");
  await page.click("#btn-composer-save");
  await page.waitForSelector("#composer-popover.hidden", { state: "attached" });
  const edited = JSON.parse(fs.readFileSync(file, "utf8")).annotations[0];
  assert.equal(edited.comment, "revised");
  assert.equal(edited.quote, "1+2<4");
  assert.equal(edited.start_offset, null);
  await page.click('[data-file="a.md"]');
  await page.waitForSelector(".katex-display");

  async function annotate(locator, expected) {
    await selectContent(locator);
    await page.click("#selection-fab");
    assert.equal(await page.textContent("#composer-quote"), expected);
    await page.fill("#composer-textarea", "test");
    const response = page.waitForResponse(r => r.url().endsWith("/api/annotations") &&
      r.request().method() === "POST");
    await page.click("#btn-composer-save");
    const { annotation } = await (await response).json();
    assert.equal(annotation.quote, expected);
    assert.equal(annotation.end_offset - annotation.start_offset, expected.length);
    await page.waitForSelector('mark[data-anno-id="' + annotation.id + '"]');
    return annotation;
  }

  const second = await annotate(p.locator(".katex-html").nth(1), "$x$");
  assert.equal(second.start_offset, sentence.lastIndexOf("$x$"));
  await annotate(p.locator(".mfrac").first(), "$" + tex + "$");
  await annotate(p, sentence);
  await annotate(page.locator(".katex-display .katex-html"), "$$" + tex + "$$");
  await annotate(page.locator(".annotatable-body p").last(), "After math.");
  await page.reload();
  await page.waitForSelector("mark .katex-display");
  assert.equal(await page.locator(".anno-orphan-badge, .katex mark").count(), 0);
  assert.equal(await page.locator(".katex").count(), 4);
  assert.equal(await p.locator(".katex").nth(1).evaluate(el => el.closest("mark").dataset.annoId), second.id);
});

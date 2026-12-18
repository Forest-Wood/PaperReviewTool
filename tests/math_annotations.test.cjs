// Optional browser regression test. Requires Node.js, playwright-core and Chrome.
// Run from the repository root with: node --test tests/math_annotations.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { chromium } = require("playwright-core");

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

  // Keep all preferences and test data out of the user's workspace.
  const server = spawn("python", ["-B", "-c", `
import server, sys
from pathlib import Path
server.CONFIG_FILE = Path(sys.argv[1]) / "config.json"
manager = server.WorkspaceManager(sys.argv[1])
httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(manager))
print(httpd.server_port, flush=True)
httpd.serve_forever()
`, dir], { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => server.kill());
  const [port] = await once(server.stdout, "data");
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:" + port.toString().trim());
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
  await page.click('[data-file="a.md"]');
  await page.waitForSelector(".katex-display");

  async function annotate(locator, expected) {
    await locator.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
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

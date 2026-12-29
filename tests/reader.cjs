const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { chromium } = require("playwright-core");

async function openReader(t, dir) {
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
  const browser = await chromium.launch({ channel: "chrome", ignoreDefaultArgs: ["--hide-scrollbars"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:" + port.toString().trim());
  return page;
}

async function selectContent(locator) {
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
}

module.exports = { openReader, selectContent };

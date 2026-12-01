const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { estimateWeeklyPace } = require("../src/quota-projection");

const root = path.join(__dirname, "..");
const port = Number.parseInt(process.env.PREVIEW_PORT || "4187", 10);
const types = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml"
};

function send(response, status, body, type = "text/plain; charset=utf-8") {
  response.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store"
  });
  response.end(body);
}

http.createServer((request, response) => {
  const requestPath = new URL(request.url, `http://127.0.0.1:${port}`).pathname;
  if (requestPath === "/") {
    const htmlPath = path.join(root, "src", "renderer", "index.html");
    const html = fs.readFileSync(htmlPath, "utf8")
      .replace("./styles.css", "/src/renderer/styles.css")
      .replace("./workbench.js", "/src/renderer/workbench.js")
      .replace("./manual-combobox.js", "/src/renderer/manual-combobox.js")
      .replaceAll('src="./assets/', 'src="/src/renderer/assets/')
      .replace("./reset-calendar.js", "/src/renderer/reset-calendar.js")
      .replace("./crop-geometry.js", "/src/renderer/crop-geometry.js")
      .replace("../token-usage.js", "/src/token-usage.js")
      .replace("../usage-ledgers.js", "/src/usage-ledgers.js")
      .replace("../manual-usage-operations.js", "/src/manual-usage-operations.js")
      .replace("../refresh-policy.js", "/src/refresh-policy.js")
      .replace(
        '<script src="./renderer.js"></script>',
        '<script src="/scripts/renderer-preview-mock.js"></script><script src="/src/renderer/renderer.js"></script>'
      );
    send(response, 200, html.replace("<html ", `<html data-preview-version="${require("../package.json").version}" `), types[".html"]);
    return;
  }

  const relative = decodeURIComponent(requestPath).replace(/^\/+/, "");
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(`${root}${path.sep}`) || !fs.existsSync(absolute) || fs.statSync(absolute).isDirectory()) {
    send(response, 404, "Not found");
    return;
  }
  if (requestPath === "/scripts/renderer-preview-mock.js") {
    const now = Math.floor(Date.now() / 1000);
    const weekly = { usedPercent: 36.75, remainingPercent: 63.25, resetsAt: now + 5 * 86400, windowDurationMins: 10080 };
    const earlier = { ...weekly, usedPercent: 35.75, remainingPercent: 64.25 };
    const seed = estimateWeeklyPace(earlier, null, "plus", now - 3600);
    const { forecast } = estimateWeeklyPace(weekly, seed.history, "plus", now);
    const fixture = JSON.stringify({ weekly, forecast });
    send(response, 200, `const previewWeeklySample = ${fixture};\n${fs.readFileSync(absolute, "utf8")}`, types[".js"]);
    return;
  }
  send(response, 200, fs.readFileSync(absolute), types[path.extname(absolute).toLowerCase()] || "application/octet-stream");
}).listen(port, "127.0.0.1", () => {
  console.log(`Renderer preview: http://127.0.0.1:${port}`);
});

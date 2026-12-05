const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const destination = path.resolve(process.argv[2] || path.join(root, "dist", "firefox"));
if (destination.toLowerCase() === root.toLowerCase()) {
  throw new Error("不能覆盖 Chrome 开发目录中的 manifest.json");
}

const files = [
  "capture-controller.js",
  "png-stitch.js",
  "firefox-background.js",
  "content.js",
  "content.css",
  "options.html",
  "options.js",
  "options.css",
  "icons/icon-16.png",
  "icons/icon-32.png",
  "icons/icon-48.png",
  "icons/icon-128.png"
];

fs.mkdirSync(destination, { recursive: true });
for (const file of files) {
  const target = path.join(destination, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, file), target);
}
const chromeManifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const firefoxManifest = {
  ...chromeManifest,
  description: "用快捷键截取 X/Twitter 帖子，并将完整 PNG 复制到剪贴板。",
  permissions: ["activeTab", "clipboardWrite", "scripting"],
  host_permissions: chromeManifest.content_scripts.flatMap(({ matches }) => matches),
  content_scripts: chromeManifest.content_scripts.map((script) => ({
    ...script, js: script.js.filter((file) => file !== "post-snapshot.js")
  })),
  background: { scripts: ["capture-controller.js", "png-stitch.js", "firefox-background.js"] },
  browser_specific_settings: {
    gecko: {
      id: "x-post-screenshot@vivowalker.github.io",
      data_collection_permissions: { required: ["none"] }
    }
  }
};
fs.writeFileSync(path.join(destination, "manifest.json"), JSON.stringify(firefoxManifest, null, 2) + "\n");
process.stdout.write(`Firefox 扩展目录：${destination}\n`);

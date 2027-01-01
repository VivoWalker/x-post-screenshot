const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const distDir = path.join(root, "dist");
const ZIP_DATE = 0x21; // 1980-01-01, the earliest representable DOS date.
const KEY_FILE = /\.(pem|key|p12|pfx|p8)$/i;

const CHROME_FILES = [
  "manifest.json",
  "background.js",
  "capture-controller.js",
  "offscreen.html",
  "offscreen.js",
  "png-stitch.js",
  "png-encode-worker.js",
  "post-render.js",
  "dom-shared.js",
  "post-snapshot.js",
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

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name.replace(/\\/g, "/"), "utf8");
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(ZIP_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(ZIP_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function protoBytes(fieldNumber, payload) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

function crxIdFromPublicKey(publicKeyDer) {
  return crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
}

function extensionIdFromCrxId(crxId) {
  let id = "";
  for (const byte of crxId) {
    id += String.fromCharCode(97 + ((byte >> 4) & 0x0f));
    id += String.fromCharCode(97 + (byte & 0x0f));
  }
  return id;
}

function signingKey(value) {
  const key = value instanceof crypto.KeyObject ? value : crypto.createPrivateKey(value);
  if (key.asymmetricKeyType !== "rsa") throw new Error("CRX3 签名需要 RSA 私钥");
  return key;
}

function createCrx3Buffer(zipBuffer, signingKeyInput) {
  const privateKey = signingKey(signingKeyInput);
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const crxId = crxIdFromPublicKey(publicKeyDer);
  const signedHeaderData = protoBytes(1, crxId);

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(signedHeaderData.length, 0);
  const signedInput = Buffer.concat([
    Buffer.from("CRX3 SignedData\0", "ascii"),
    lenBuf,
    signedHeaderData,
    zipBuffer
  ]);
  const signature = crypto.sign("sha256", signedInput, privateKey);

  const proof = Buffer.concat([
    protoBytes(1, publicKeyDer),
    protoBytes(2, signature)
  ]);
  const header = Buffer.concat([
    protoBytes(2, proof),
    protoBytes(10000, signedHeaderData)
  ]);

  const preamble = Buffer.alloc(12);
  preamble.write("Cr24", 0, "ascii");
  preamble.writeUInt32LE(3, 4);
  preamble.writeUInt32LE(header.length, 8);
  return {
    crxBuffer: Buffer.concat([preamble, header, zipBuffer]),
    extensionId: extensionIdFromCrxId(crxId),
    publicKeyDer
  };
}

function loadOrCreateSigningKey(keyPath, explicit) {
  if (keyPath && fs.existsSync(keyPath)) {
    return signingKey(fs.readFileSync(keyPath));
  }
  if (explicit) throw new Error("找不到指定的签名私钥，请检查 --key 路径");
  if (keyPath && fs.existsSync(path.dirname(keyPath)) &&
      fs.readdirSync(path.dirname(keyPath)).some(name => /^x-post-screenshot-chrome-v.*\.crx$/i.test(name))) {
    throw new Error("已有 CRX 但找不到原签名私钥，请用 --key 指定备份，避免更换扩展 ID");
  }
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  if (keyPath) {
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600, flag: "wx" });
  }
  return signingKey(privateKey);
}

function collectFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, base));
    else out.push({ name: path.relative(base, full).replace(/\\/g, "/"), data: fs.readFileSync(full) });
  }
  return out.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function checkSigningPaths(keyPath, buildDirs, outputs) {
  // Never clear a previous build containing a key, even if --key was omitted.
  for (const dir of buildDirs) {
    if (!fs.existsSync(dir)) continue;
    if (fs.readdirSync(dir, { recursive: true }).some(name => KEY_FILE.test(name))) {
      throw new Error("构建目录中含有密钥文件，请先移出并备份");
    }
  }
  if (!keyPath || !fs.existsSync(keyPath)) return;
  const key = fs.realpathSync(keyPath);
  for (const dir of buildDirs) {
    if (!fs.existsSync(dir)) continue;
    const relative = path.relative(fs.realpathSync(dir), key);
    if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) {
      throw new Error("签名私钥不能保存在构建目录中");
    }
  }
  if (outputs.some(file => fs.existsSync(file) && fs.realpathSync(file) === key)) {
    throw new Error("发行文件与签名私钥路径冲突");
  }
}

function packAll(outDir = distDir, { keyPath = null, writeFiles = true } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const version = require("../package.json").version;
  // Reserve 1.0.0 for the stable update. Only explicitly mapped RCs may diverge.
  const numeric = version === "1.0.0-rc.1" ? "0.9.8" : version;
  if (!/^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){0,3}$/.test(numeric) ||
      numeric.split(".").some(part => Number(part) > 65535) ||
      !numeric.split(".").some(Number) || manifest.version !== numeric ||
      manifest.version_name !== (numeric === version ? undefined : version)) {
    throw new Error("package.json 与 Chrome 清单版本不匹配或版本无效");
  }
  const chromeDir = path.join(outDir, "chrome");
  const firefoxDir = path.join(outDir, "firefox");
  const chromeZip = path.join(outDir, `x-post-screenshot-chrome-v${version}.zip`);
  const chromeCrx = path.join(outDir, `x-post-screenshot-chrome-v${version}.crx`);
  const firefoxZip = path.join(outDir, `x-post-screenshot-firefox-v${version}.zip`);
  const checksums = path.join(outDir, "SHA256SUMS");
  const resolvedKeyPath = keyPath || (writeFiles ? path.join(outDir, "x-post-screenshot.pem") : null);
  checkSigningPaths(resolvedKeyPath, [chromeDir, firefoxDir], [chromeZip, chromeCrx, firefoxZip, checksums]);
  const privateKey = loadOrCreateSigningKey(resolvedKeyPath, keyPath != null);

  fs.rmSync(chromeDir, { recursive: true, force: true });
  fs.mkdirSync(chromeDir, { recursive: true });
  for (const file of CHROME_FILES) {
    const src = path.join(root, file);
    if (!fs.existsSync(src)) throw new Error(`缺少 Chrome 发行文件：${file}`);
    const dst = path.join(chromeDir, file);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  fs.rmSync(firefoxDir, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(root, "build-firefox.js"), firefoxDir], { stdio: "pipe" });

  const chromeEntries = collectFiles(chromeDir);
  const firefoxEntries = collectFiles(firefoxDir);
  const firefox = JSON.parse(fs.readFileSync(path.join(firefoxDir, "manifest.json"), "utf8"));
  if (firefox.version !== numeric || "version_name" in firefox) {
    throw new Error("Firefox 清单版本不匹配");
  }
  for (const { name, data } of [...chromeEntries, ...firefoxEntries]) {
    if (KEY_FILE.test(name) || /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(data.toString("latin1"))) {
      throw new Error("发行包中检测到私钥或密钥文件");
    }
  }
  const chromeZipBuf = createZipBuffer(chromeEntries);
  const firefoxZipBuf = createZipBuffer(firefoxEntries);

  const { crxBuffer: chromeCrxBuf, extensionId } = createCrx3Buffer(chromeZipBuf, privateKey);

  if (writeFiles) {
    const artifacts = [[chromeZip, chromeZipBuf], [chromeCrx, chromeCrxBuf], [firefoxZip, firefoxZipBuf]];
    const sums = artifacts.map(([file, bytes]) => {
      fs.writeFileSync(file, bytes);
      return crypto.createHash("sha256").update(bytes).digest("hex") + "  " + path.basename(file);
    });
    fs.writeFileSync(checksums, sums.join("\n") + "\n");
  }
  return {
    version,
    extensionId,
    keyPath: resolvedKeyPath,
    chromeZip,
    chromeCrx,
    firefoxZip,
    checksums,
    chromeEntries,
    firefoxEntries,
    chromeZipBuf,
    chromeCrxBuf,
    firefoxZipBuf
  };
}

if (require.main === module) {
  const os = require("node:os");
  const { values } = require("node:util").parseArgs({
    options: { key: { type: "string" }, check: { type: "boolean" } }
  });
  const checkOnly = values.check;
  const explicitKey = values.key === undefined ? null : path.resolve(values.key);
  const targetDir = checkOnly ? fs.mkdtempSync(path.join(os.tmpdir(), "x-shot-pack-check-")) : distDir;
  try {
    const result = packAll(targetDir, { keyPath: explicitKey, writeFiles: !checkOnly });
    if (checkOnly) {
      process.stdout.write(`打包校验通过 v${result.version}：Chrome ${result.chromeEntries.length} 文件 (ZIP ${result.chromeZipBuf.length} B / CRX3 ${result.chromeCrxBuf.length} B)，Firefox ${result.firefoxEntries.length} 文件 (${result.firefoxZipBuf.length} B)\n`);
    } else {
      process.stdout.write(`Chrome ZIP：${result.chromeZip} (${result.chromeZipBuf.length} B)\n`);
      process.stdout.write(`Chrome CRX3：${result.chromeCrx} (${result.chromeCrxBuf.length} B，ID: ${result.extensionId})\n`);
      process.stdout.write(`Firefox ZIP：${result.firefoxZip} (${result.firefoxZipBuf.length} B)\n`);
      process.stdout.write(`SHA-256 校验和：${result.checksums}\n`);
    }
  } finally {
    if (checkOnly) fs.rmSync(targetDir, { recursive: true, force: true });
  }
}

module.exports = { CHROME_FILES, createZipBuffer, createCrx3Buffer, packAll };

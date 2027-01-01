const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { packAll } = require("../scripts/pack");

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xshot-release-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("an explicitly named signing key must already exist even in check mode", t => {
  const dir = scratch(t);
  const missing = path.join(dir, "mistyped.pem");
  for (const writeFiles of [false, true]) {
    assert.throws(() => packAll(dir, { keyPath: missing, writeFiles }), /找不到|不存在/);
    assert.equal(fs.existsSync(missing), false);
  }
});

test("a signing key in a build directory is never erased or packed", t => {
  for (const name of ["chrome", "firefox"]) {
    const dir = scratch(t);
    const keyPath = path.join(dir, name, "signing.pem");
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, "preserve this file");
    assert.throws(() => packAll(dir, { keyPath }), /构建目录/);
    assert.equal(fs.readFileSync(keyPath, "utf8"), "preserve this file");
  }
});

test("CRX3 rejects non-RSA signing keys before touching the distribution", t => {
  const dir = scratch(t);
  const keyPath = path.join(dir, "wrong-format.pem");
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  fs.writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }));
  assert.throws(() => packAll(dir, { keyPath }), /RSA/);
  assert.deepEqual(fs.readdirSync(dir), ["wrong-format.pem"]);
});

test("two clean release builds with the same key have identical verified artifacts", t => {
  const dir = scratch(t);
  const first = packAll(path.join(dir, "first"), { writeFiles: true });
  const out = path.join(dir, "second");
  const second = packAll(out, { keyPath: first.keyPath, writeFiles: true });
  assert.equal(second.extensionId, first.extensionId);
  const artifacts = [second.chromeZip, second.chromeCrx, second.firefoxZip];
  const expected = artifacts.map(file => {
    const name = path.basename(file);
    const data = fs.readFileSync(file);
    assert.ok(data.equals(fs.readFileSync(path.join(dir, "first", name))), name);
    const hash = crypto.createHash("sha256").update(data).digest("hex");
    return hash + "  " + name;
  });
  assert.deepEqual(fs.readFileSync(path.join(out, "SHA256SUMS"), "utf8").trim().split("\n"), expected);
  for (const zip of [second.chromeZipBuf, second.firefoxZipBuf]) {
    const central = zip.readUInt32LE(zip.length - 6);
    assert.equal(zip.readUInt16LE(12), 0x21); // 1980-01-01, earliest valid DOS date.
    assert.equal(zip.readUInt16LE(central + 14), 0x21);
  }
});

test("an existing CRX requires the original key instead of silently changing extension ID", t => {
  const dir = scratch(t);
  const first = packAll(dir);
  const backup = path.join(dir, "backup.pem");
  fs.renameSync(first.keyPath, backup);
  assert.throws(() => packAll(dir), /已有 CRX/);
  assert.equal(fs.existsSync(first.keyPath), false);
  assert.ok(fs.readFileSync(first.chromeCrx).equals(first.chromeCrxBuf));
  const next = packAll(dir, { keyPath: backup });
  assert.equal(next.extensionId, first.extensionId);
  assert.ok(next.chromeCrxBuf.equals(first.chromeCrxBuf));
});

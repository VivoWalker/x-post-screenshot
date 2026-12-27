const shortcutElement = document.getElementById("current-shortcut");
const statusElement = document.getElementById("shortcut-status");
const openButton = document.getElementById("open-shortcuts");
const hintElement = document.getElementById("shortcut-hint");
const firefoxShortcuts = typeof chrome.commands.openShortcutSettings === "function";

hintElement.textContent = firefoxShortcuts
  ? "Firefox 会在扩展快捷键页面中保存设置。修改后返回本页即可看到新快捷键。"
  : "Chrome 会在扩展快捷键页面中保存设置。修改后返回本页即可看到新快捷键。";

async function refreshShortcut() {
  try {
    const commands = await chrome.commands.getAll();
    const captureCommand = commands.find((command) => command.name === "start-capture");
    const shortcut = captureCommand?.shortcut || "";

    shortcutElement.textContent = shortcut || "未设置";
    shortcutElement.classList.toggle("unassigned", !shortcut);
    statusElement.textContent = shortcut
      ? ""
      : "当前没有绑定快捷键，请点击下方按钮进行设置。";
  } catch (error) {
    shortcutElement.textContent = "读取失败";
    shortcutElement.classList.add("unassigned");
    statusElement.textContent = error?.message || String(error);
  }
}

openButton.addEventListener("click", async () => {
  if (firefoxShortcuts) {
    await chrome.commands.openShortcutSettings();
  } else {
    await chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  }
});

async function setupSettingControl({ prefix, controlId, key, parse, readControl, writeControl, enabled, beforeSave }) {
  if (!enabled) return;
  document.getElementById(`${prefix}-settings`).hidden = false;
  const control = document.getElementById(controlId);
  const status = document.getElementById(`${prefix}-status`);
  const storage = chrome.storage.local;
  let saved;
  try {
    saved = parse((await storage.get(key))[key]);
  } catch {
    status.textContent = "读取设置失败，请刷新页面后重试。";
    return;
  }

  writeControl(control, saved);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[key]) return;
    saved = parse(changes[key].newValue);
    writeControl(control, saved);
  });
  control.addEventListener("change", async () => {
    control.disabled = true;
    status.textContent = "";
    const nextValue = readControl(control);
    try {
      if (beforeSave) {
        const check = await beforeSave(nextValue);
        if (check?.cancel) {
          writeControl(control, saved);
          if (check.message) status.textContent = check.message;
          return;
        }
        if (check?.message) status.textContent = check.message;
      }
      await storage.set({ [key]: nextValue });
      saved = nextValue;
    } catch {
      writeControl(control, saved);
      status.textContent = "保存设置失败，请重试。";
    } finally {
      control.disabled = false;
    }
  });
  control.disabled = false;
}

const checkboxSetting = {
  readControl: (el) => el.checked,
  writeControl: (el, val) => { el.checked = val; }
};

const selectSetting = (allowed, fallback) => ({
  parse: (val) => allowed.includes(val) ? val : fallback,
  readControl: (el) => el.value,
  writeControl: (el, val) => { el.value = val; }
});

const manifest = chrome.runtime.getManifest();
const permissions = manifest.permissions || [];
const optionalPermissions = manifest.optional_permissions || [];
const hasStorage = permissions.includes("storage") && Boolean(chrome.storage?.local);
const supportsMp4 = (permissions.includes("tabCapture") || optionalPermissions.includes("tabCapture")) && hasStorage;

async function ensureOptionalPermissions(needed) {
  const missing = needed.filter((name) => !permissions.includes(name));
  if (!missing.length || typeof chrome.permissions?.request !== "function") return true;
  return Boolean(await chrome.permissions.request({ permissions: missing }));
}

window.addEventListener("focus", refreshShortcut);
refreshShortcut();
setupSettingControl({
  prefix: "output-action",
  controlId: "output-action",
  key: "outputAction",
  ...selectSetting(["copy", "both", "download"], "copy"),
  enabled: hasStorage,
  beforeSave: async (value) => {
    if ((value === "download" || value === "both") && optionalPermissions.includes("downloads")) {
      const granted = await ensureOptionalPermissions(["downloads"]);
      if (!granted) return { cancel: false, message: "未授予扩展下载权限，将使用页面方式直接下载到默认下载目录。" };
    }
    return null;
  }
});
setupSettingControl({
  prefix: "download-format",
  controlId: "download-format",
  key: "downloadFormat",
  ...selectSetting(["png", "webp", "jpeg"], "png"),
  enabled: hasStorage
});
setupSettingControl({
  prefix: "filename-timestamp",
  controlId: "filename-timestamp-enabled",
  key: "filenameTimestamp",
  parse: (v) => v === true,
  ...checkboxSetting,
  enabled: hasStorage
});
setupSettingControl({
  prefix: "background-png",
  controlId: "background-png-enabled",
  key: "backgroundPng",
  parse: (v) => v !== false,
  ...checkboxSetting,
  enabled: hasStorage
});
setupSettingControl({
  prefix: "hide-metrics",
  controlId: "hide-metrics-enabled",
  key: "hideMetrics",
  parse: (v) => v === true,
  ...checkboxSetting,
  enabled: hasStorage
});
setupSettingControl({
  prefix: "card-padding",
  controlId: "card-padding-enabled",
  key: "cardPadding",
  parse: (v) => v === true,
  ...checkboxSetting,
  enabled: hasStorage
});
setupSettingControl({
  prefix: "gallery-layout",
  controlId: "gallery-layout",
  key: "galleryLayout",
  ...selectSetting(["smart", "original"], "smart"),
  enabled: hasStorage
});
setupSettingControl({
  prefix: "export-scale",
  controlId: "export-scale",
  key: "exportScale",
  ...selectSetting(["auto", "1", "2", "3"], "auto"),
  enabled: hasStorage
});
setupSettingControl({
  prefix: "mp4",
  controlId: "mp4-enabled",
  key: "mp4Enabled",
  parse: (v) => v === true,
  ...checkboxSetting,
  enabled: supportsMp4,
  beforeSave: async (value) => {
    if (value === true) {
      const granted = await ensureOptionalPermissions(["tabCapture", "downloads"]);
      if (!granted) return { cancel: true, message: "未授予录屏和下载权限，无法开启 MP4 录制。" };
    }
    return null;
  }
});

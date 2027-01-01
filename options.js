const ext = globalThis.browser ?? chrome;
const PENDING_PERMISSION_KEY = "xShotPendingPermissionSetting";
const SUPPORTED_URL = /^https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//i;

const shortcutElement = document.getElementById("current-shortcut");
const popupShortcutElement = document.getElementById("popup-shortcut");
const statusElement = document.getElementById("shortcut-status");
const openButton = document.getElementById("open-shortcuts");
const hintElement = document.getElementById("shortcut-hint");
const versionElement = document.getElementById("ext-version");
const startCaptureButton = document.getElementById("start-capture-btn");
const captureStatusElement = document.getElementById("capture-status");

const firefoxShortcuts = typeof ext.commands?.openShortcutSettings === "function";
const manifest = ext.runtime.getManifest();
const permissions = manifest.permissions || [];
const optionalPermissions = manifest.optional_permissions || [];
const mp4Grants = ["tabCapture", "downloads"];
const hasStorage = permissions.includes("storage") && Boolean(ext.storage?.local);
const supportsMp4 = (permissions.includes("tabCapture") || optionalPermissions.includes("tabCapture")) && hasStorage;

let isPopupMode = false;
let activeTargetTab = null;

if (versionElement && manifest.version) {
  versionElement.textContent = `v${manifest.version}`;
}

if (typeof ext.tabs?.getCurrent !== "function" && !location.search.includes("popup=1")) {
  document.documentElement.classList.add("is-tab");
}

hintElement.textContent = firefoxShortcuts
  ? "Firefox 会在扩展快捷键页面中保存设置。修改后返回即可看到新快捷键。"
  : "Chrome 会在扩展快捷键页面中保存设置。修改后返回即可看到新快捷键。";

async function refreshShortcut() {
  try {
    const commands = await ext.commands.getAll();
    const captureCommand = commands.find((command) => command.name === "start-capture");
    const shortcut = captureCommand?.shortcut || "";

    shortcutElement.textContent = shortcut || "未设置";
    shortcutElement.classList.toggle("unassigned", !shortcut);
    if (popupShortcutElement) {
      popupShortcutElement.textContent = shortcut;
      popupShortcutElement.hidden = !shortcut;
    }
    statusElement.textContent = shortcut
      ? ""
      : "当前没有绑定快捷键，请点击下方按钮进行设置。";
  } catch (error) {
    shortcutElement.textContent = "读取失败";
    shortcutElement.classList.add("unassigned");
    if (popupShortcutElement) popupShortcutElement.hidden = true;
    statusElement.textContent = error?.message || String(error);
  }
}

async function initPopupCapture() {
  if (!startCaptureButton || !captureStatusElement) return;
  try {
    const [tab] = (await ext.tabs?.query?.({ active: true, currentWindow: true })) || [];
    if (tab?.id != null && SUPPORTED_URL.test(tab.url || "")) {
      activeTargetTab = { id: tab.id, url: tab.url };
      startCaptureButton.disabled = false;
      captureStatusElement.textContent = "";
      captureStatusElement.classList.remove("muted");
    } else {
      activeTargetTab = null;
      startCaptureButton.disabled = true;
      captureStatusElement.textContent = "请在 X (x.com) 页面使用截图功能";
      captureStatusElement.classList.add("muted");
    }
  } catch {
    activeTargetTab = null;
    startCaptureButton.disabled = true;
    captureStatusElement.textContent = "无法读取当前标签页，请使用快捷键启动";
    captureStatusElement.classList.add("muted");
  }
}

async function initViewMode() {
  let currentTab = null;
  if (typeof ext.tabs?.getCurrent === "function") {
    try {
      currentTab = await ext.tabs.getCurrent();
    } catch {
      currentTab = null;
    }
  }
  const forcePopup = location.search.includes("popup=1");
  const isTab = !forcePopup && (Boolean(currentTab) || typeof ext.tabs?.getCurrent !== "function");
  isPopupMode = !isTab;
  document.documentElement.classList.toggle("is-tab", isTab);
  if (isPopupMode) {
    await initPopupCapture();
  }
}

startCaptureButton?.addEventListener("click", async () => {
  if (!activeTargetTab) return;
  startCaptureButton.disabled = true;
  captureStatusElement.textContent = "";
  captureStatusElement.classList.remove("muted");
  try {
    const result = await ext.runtime.sendMessage({
      type: "X_SHOT_START_CAPTURE",
      tab: activeTargetTab
    });
    if (result?.ok && result.started !== false) {
      window.close();
      return;
    }
    captureStatusElement.textContent = result?.reason === "unsupported"
      ? "请在 X (x.com) 页面使用截图功能"
      : (result?.error || "无法启动截图，请重试");
    captureStatusElement.classList.toggle("muted", result?.reason === "unsupported");
  } catch (error) {
    captureStatusElement.textContent = error?.message || String(error);
  } finally {
    if (activeTargetTab) startCaptureButton.disabled = false;
  }
});

openButton.addEventListener("click", async () => {
  if (firefoxShortcuts) {
    await ext.commands.openShortcutSettings();
  } else {
    await ext.tabs.create({ url: "chrome://extensions/shortcuts" });
  }
  if (isPopupMode) window.close();
});

function pendingStore() {
  return ext.storage?.session || ext.storage?.local || null;
}

async function clearPendingPermission() {
  const store = pendingStore();
  if (typeof store?.remove !== "function") return;
  try {
    await store.remove(PENDING_PERMISSION_KEY);
  } catch { /* ignore */ }
}

async function hasGrants(needed) {
  const optional = needed.filter(name => optionalPermissions.includes(name));
  if (!optional.length) return true;
  try {
    return Boolean(await ext.permissions?.contains?.({ permissions: optional }));
  } catch {
    return false;
  }
}

async function ensureOptionalPermissions(needed, pendingIntent = null) {
  const optional = needed.filter(name => optionalPermissions.includes(name));
  if (!optional.length) return true;
  // Firefox requires a synchronous call from the user's change handler.
  // Requesting an already granted download permission does not prompt again.
  if (pendingIntent && await hasGrants(needed)) return true;
  if (typeof ext.permissions?.request !== "function") return hasGrants(needed);

  const store = pendingIntent ? pendingStore() : null;
  if (pendingIntent && typeof store?.set === "function") {
    try {
      await store.set({
        [PENDING_PERMISSION_KEY]: {
          ...pendingIntent,
          needed: optional,
          expiresAt: Date.now() + 120_000
        }
      });
    } catch { /* ignore */ }
  }

  try {
    const granted = await ext.permissions.request({ permissions: optional });
    return Boolean(granted) && await hasGrants(needed);
  } catch {
    // Browser policy can reject the request without showing a prompt.
    return false;
  } finally {
    if (pendingIntent) await clearPendingPermission();
  }
}

async function setupSettingControl({
  prefix, controlId, key, parse, readControl, writeControl, enabled, beforeSave, onSave, requiredGrants
}) {
  if (!enabled) return;
  document.getElementById(`${prefix}-settings`).hidden = false;
  const control = document.getElementById(controlId);
  const status = document.getElementById(`${prefix}-status`);
  const storage = ext.storage.local;
  let saved;
  let revision = 0;
  async function applyStored(value) {
    const current = ++revision;
    const parsed = parse(value);
    const blocked = parsed && requiredGrants && !(await hasGrants(requiredGrants));
    if (revision !== current) return;
    saved = blocked ? false : parsed;
    if (requiredGrants) {
      status.textContent = blocked ? "录制或下载权限不可用，当前仅截取静态图片。请重新开启录制以授权。" : "";
    }
    writeControl(control, saved);
  }
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[key]) void applyStored(changes[key].newValue);
  });
  try {
    const stored = await storage.get(key);
    if (!revision) await applyStored(stored[key]);
  } catch {
    status.textContent = "读取设置失败，请刷新页面后重试。";
    return;
  }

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
      // Start the write first so dismissing the popup cannot lose the preference.
      // Do not await it before requesting the optional download permission.
      const writing = revision;
      const [, note] = await Promise.all([storage.set({ [key]: nextValue }), onSave?.(nextValue)]);
      // An unchanged value can be saved without a storage.onChanged event.
      if (revision === writing) await applyStored(nextValue);
      if (note?.message) status.textContent = note.message;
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

window.addEventListener("focus", refreshShortcut);
refreshShortcut();
void initViewMode();

setupSettingControl({
  prefix: "background-png",
  controlId: "background-png-enabled",
  key: "backgroundPng",
  parse: (v) => v !== false,
  ...checkboxSetting,
  enabled: hasStorage
});
setupSettingControl({
  prefix: "output-action",
  controlId: "output-action",
  key: "outputAction",
  ...selectSetting(["copy", "both", "download"], "copy"),
  enabled: hasStorage,
  onSave: async (value) => {
    if ((value === "download" || value === "both") && optionalPermissions.includes("downloads")) {
      const granted = await ensureOptionalPermissions(["downloads"]);
      if (!granted) return { message: "未授予扩展下载权限，将使用页面方式直接下载到默认下载目录。" };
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
  requiredGrants: mp4Grants,
  beforeSave: async (value) => {
    if (value === true) {
      const granted = await ensureOptionalPermissions(mp4Grants, {
        key: "mp4Enabled",
        value: true
      });
      if (!granted) return { cancel: true, message: "未授予录屏和下载权限，无法开启 MP4 录制。" };
    }
    return null;
  }
});

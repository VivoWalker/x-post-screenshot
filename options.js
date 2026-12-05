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

async function setupMp4Setting() {
  if (!chrome.runtime.getManifest().permissions?.includes("tabCapture")) return;
  document.getElementById("mp4-settings").hidden = false;
  const checkbox = document.getElementById("mp4-enabled");
  const status = document.getElementById("mp4-status");
  const storage = chrome.storage.local;
  let saved;
  try {
    saved = (await storage.get("mp4Enabled")).mp4Enabled === true;
  } catch {
    status.textContent = "读取录制设置失败，请刷新页面后重试。";
    return;
  }

  checkbox.checked = saved;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.mp4Enabled) return;
    saved = changes.mp4Enabled.newValue === true;
    checkbox.checked = saved;
  });
  checkbox.addEventListener("change", async () => {
    checkbox.disabled = true;
    status.textContent = "";
    try {
      await storage.set({ mp4Enabled: checkbox.checked });
      saved = checkbox.checked;
    } catch {
      checkbox.checked = saved;
      status.textContent = "保存录制设置失败，请重试。";
    } finally {
      checkbox.disabled = false;
    }
  });
  checkbox.disabled = false;
}

window.addEventListener("focus", refreshShortcut);
refreshShortcut();
setupMp4Setting();

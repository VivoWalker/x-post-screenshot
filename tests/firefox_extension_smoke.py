"""Install the built WebExtension temporarily in stock Firefox, in a clean profile."""
import json
from pathlib import Path
import shutil
import unittest
import uuid

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import Select, WebDriverWait


class FirefoxExtensionSmoke(unittest.TestCase):
    def test_install_and_settings(self):
        package = Path(__file__).resolve().parents[1] / "dist" / "firefox"
        manifest = json.loads((package / "manifest.json").read_text(encoding="utf8"))
        addon_id = manifest["browser_specific_settings"]["gecko"]["id"]
        host = str(uuid.uuid4())
        options = webdriver.FirefoxOptions()
        options.add_argument("-headless")
        # Marionette requires explicit system access for moz-extension:// navigation.
        # Use only the disposable profile created by geckodriver.
        service = Service(shutil.which("geckodriver"), service_args=["--allow-system-access"])
        options.set_preference("extensions.webextensions.uuids", json.dumps({addon_id: host}))
        driver = webdriver.Firefox(options=options, service=service)
        self.addCleanup(driver.quit)
        self.assertEqual(driver.install_addon(str(package), temporary=True), addon_id)
        wait = WebDriverWait(driver, 10)
        url = f"moz-extension://{host}/options.html"
        driver.get(url)
        wait.until(lambda d: d.find_element(By.ID, "export-scale").is_enabled())
        self.assertFalse(driver.find_element(By.ID, "mp4-settings").is_displayed())
        wait.until(lambda d: d.find_element(By.ID, "current-shortcut").text not in ("", "读取中…", "读取失败", "未设置"))
        scale = driver.find_element(By.ID, "export-scale")
        Select(scale).select_by_value("3")
        wait.until(lambda d: scale.is_enabled())
        driver.get(url + "?popup=1")
        wait.until(lambda d: d.find_element(By.ID, "export-scale").get_property("value") == "3")
        wait.until(lambda d: d.find_element(By.ID, "popup-shortcut").is_displayed())
        driver.uninstall_addon(addon_id)


if __name__ == "__main__":
    unittest.main(verbosity=2)

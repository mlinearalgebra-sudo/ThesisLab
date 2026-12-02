"""Shared entry points for disposable Playwright sessions."""
import os

URL = os.getenv("THESISLAB_TEST_URL", "http://127.0.0.1:43174/")


def chrome(tools):
    exe = os.getenv("THESISLAB_TEST_CHROMIUM")
    return tools.chromium.launch(executable_path=exe) if exe else tools.chromium.launch(channel="chrome")


def settings(page):
    page.locator("#openSettings").click()


def done(page):
    page.locator("#settings [data-close]").click()


def backups(page):
    settings(page)
    if not page.locator("#backup").is_visible():
        page.get_by_text("整库备份与恢复", exact=True).click()


def recent(page):
    page.locator("#recentList button").first.click()


def custom(page, model="mock", key=None, base=None):
    settings(page)
    page.locator("#provider").select_option("api")
    if base:
        page.locator("#base").fill(base)
    if model:
        page.locator("#model").fill(model)
    if key:
        page.locator("#key").fill(key)
    done(page)

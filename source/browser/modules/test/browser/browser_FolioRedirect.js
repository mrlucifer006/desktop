/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const original = "https://example.com/empty.html";
const destination = "https://example.org/empty.html";

add_task(async function test_link_with_click_handler() {
  await SpecialPowers.pushPrefEnv({ set: [["folio.redirectProtection.level", "strict"]] });
  for (const action of ["extra-tab", "attribution"]) {
    await BrowserTestUtils.withNewTab(original, async browser => {
      const count = gBrowser.tabs.length;
      await SpecialPowers.spawn(browser, [destination, action], (url, mode) => {
        const link = content.document.createElement("a");
        link.id = "result";
        link.href = url;
        link.textContent = "Result";
        link.addEventListener("click", () => {
          if (mode === "extra-tab") {
            content.open(url + "?extra");
          } else {
            link.href += "?ref=search";
          }
        });
        content.document.body.append(link);
      });
      const expected = destination + (action === "attribution" ? "?ref=search" : "");
      const loaded = BrowserTestUtils.browserLoaded(browser, false, expected);
      await BrowserTestUtils.synthesizeMouseAtCenter("#result", {}, browser);
      await loaded;
      Assert.ok(!PopupNotifications.getNotification("folio-redirect", browser));
      await TestUtils.waitForCondition(() => gBrowser.tabs.length === count,
        "An extra tab must not survive the intended click");
    });
  }
});

add_task(async function test_background_fetch_is_not_navigation() {
  await SpecialPowers.pushPrefEnv({ set: [["folio.redirectProtection.level", "strict"]] });
  await BrowserTestUtils.withNewTab(original, async browser => {
    const type = await SpecialPowers.spawn(browser, [destination], async url => {
      const response = await content.fetch(url, { mode: "no-cors", cache: "no-store" });
      return response.type;
    });
    Assert.equal(type, "opaque", "Cross-site background request completed");
    Assert.ok(!PopupNotifications.getNotification("folio-redirect", browser));
    Assert.equal(browser.currentURI.spec, original);
  });
});

add_task(async function test_automatic_redirect() {
  await SpecialPowers.pushPrefEnv({ set: [["folio.redirectProtection.level", "strict"]] });
  await BrowserTestUtils.withNewTab(original, async browser => {
    const prompt = () => PopupNotifications.getNotification("folio-redirect", browser);
    const loaded = BrowserTestUtils.browserLoaded(browser, false, destination);
    await SpecialPowers.spawn(browser, [destination], url => {
      content.setTimeout(() => content.location.replace(url), 0);
    });
    await loaded;
    Assert.ok(!prompt(), "Ordinary cross-site redirects do not require confirmation");
    Assert.equal(browser.currentURI.spec, destination);
    const reloaded = BrowserTestUtils.browserLoaded(browser, false, destination);
    browser.reload();
    await reloaded;
    Assert.ok(!prompt(), "Reload does not require confirmation");
  });
});

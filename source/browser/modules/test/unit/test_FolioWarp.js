/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { FolioWarp: warp } = ChromeUtils.importESModule("resource:///modules/FolioWarp.sys.mjs");
const { WarpClient: client } = ChromeUtils.importESModule("resource:///modules/FolioWarpClient.sys.mjs");

add_task(async function test_warp_transitions() {
  const inspect = client.inspect;
  const change = client.change;
  const current = { mode: "warp+doh", connected: false, port: 40000 };
  client.inspect = async () => ({ ...current });
  client.change = async (action, mode) => {
    if (action === "mode") current.mode = mode;
    else current.connected = action === "connect";
  };
  registerCleanupFunction(async () => {
    await warp.change(false);
    client.inspect = inspect;
    client.change = change;
    for (const key of ["enabled", "mode", "previous", "killSwitch"]) {
      Services.prefs.clearUserPref("folio.warp." + key);
    }
  });
  Assert.ok(warp.killSwitch);
  await warp.change(true, "browser");
  Assert.equal(warp.state, "Connected");
  Assert.equal(warp.proxy.type, "socks");
  Assert.equal(warp.proxy.failoverProxy, null);
  Assert.ok(warp.proxy.flags & Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST);
  current.connected = false;
  await warp.monitor();
  Assert.ok(warp.paused);
  Services.prefs.setBoolPref("folio.warp.killSwitch", false);
  await warp.monitor();
  Assert.ok(!warp.paused);
  Assert.equal(warp.proxy, null);
  current.connected = true;
  await warp.monitor();
  await warp.change(true, "device");
  Assert.equal(warp.proxy, null);
  Assert.equal(current.mode, "warp+doh");
  await warp.change(false);
  Assert.ok(!current.connected);
  Assert.ok(!warp.paused);
});

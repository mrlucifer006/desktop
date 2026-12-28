/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { WarpClient } from "resource:///modules/FolioWarpClient.sys.mjs";
import { setInterval, clearInterval } from "resource://gre/modules/Timer.sys.mjs";

const prefs = Services.prefs;
const prefix = "folio.warp.";
const ownership = prefix + "previous";
const topic = "folio-warp-status";
const proxyService = Cc["@mozilla.org/network/protocol-proxy-service;1"]
  .getService(Ci.nsIProtocolProxyService);

function eligible(uri) {
  return ["http", "https", "ws", "wss"].includes(uri.scheme);
}

export const FolioWarp = {
  state: "Off",
  message: "",
  busy: false,
  proxy: null,
  get enabled() { return prefs.getBoolPref(prefix + "enabled", false); },
  get mode() { return prefs.getStringPref(prefix + "mode", "browser"); },
  get killSwitch() { return prefs.getBoolPref(prefix + "killSwitch", true); },
  get paused() { return this.enabled && this.killSwitch && this.state !== "Connected"; },

  init() {
    if (this.started) return;
    this.started = true;
    Services.obs.addObserver(this, "http-on-opening-request");
    Services.obs.addObserver(this, "http-on-modify-request");
    Services.obs.addObserver(this, "wake_notification");
    Services.obs.addObserver(this, "quit-application");
    if (this.enabled) {
      this.report("Connecting");
      this.monitor();
    }
  },

  observe(subject, event) {
    if (event === "quit-application") {
      clearInterval(this.timer);
      return;
    }
    if (event === "wake_notification") {
      if (this.enabled) {
        this.report("Connecting");
        this.monitor();
      }
      return;
    }
    if (!this.enabled) return;
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    if (this.paused) {
      channel.cancel(Cr.NS_ERROR_OFFLINE);
      return;
    }
    if (event === "http-on-modify-request" && this.mode === "browser" &&
        (this.proxy || this.killSwitch)) {
      const actual = channel.QueryInterface(Ci.nsIProxiedChannel).proxyInfo;
      if (actual?.connectionIsolationKey !== "folio-warp") {
        channel.cancel(Cr.NS_ERROR_PROXY_CONNECTION_REFUSED);
      }
    }
  },

  QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter", "nsIObserver"]),
  applyFilter(channel, current, callback) {
    callback.onProxyFilterResult(eligible(channel.URI) && this.proxy ? this.proxy : current);
  },

  route(port) {
    if (this.proxy) proxyService.unregisterChannelFilter(this);
    this.proxy = null;
    if (port) {
      this.proxy = proxyService.newProxyInfo("socks", "127.0.0.1", port, "", "folio-warp",
        Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST, 0, null);
      proxyService.registerChannelFilter(this, 0x7fffffff);
    }
  },

  report(state, message = "") {
    this.state = state;
    this.message = message;
    if (state !== "Connected" && this.proxy && !this.killSwitch) this.route(null);
    Services.obs.notifyObservers(null, topic);
  },

  async monitor() {
    if (this.busy || !this.enabled) return;
    this.busy = true;
    try {
      const current = await WarpClient.inspect();
      const expected = this.mode === "browser" ? "proxy" : "warp+doh";
      if (!current.connected || current.mode !== expected) {
        throw new Error("WARP disconnected or changed mode. Retry or turn WARP off.");
      }
      if (this.mode === "browser" && this.proxy?.port !== current.port) {
        this.route(current.port);
      }
      this.report("Connected");
    } catch (error) {
      this.report(this.killSwitch ? "Paused" : "Disconnected", error.message);
    } finally {
      this.busy = false;
      if (this.enabled && !this.timer) this.timer = setInterval(() => this.monitor(), 2500);
      Services.obs.notifyObservers(null, topic);
    }
  },

  async change(enabled, mode = this.mode) {
    if (this.busy || !["browser", "device"].includes(mode)) return;
    this.busy = true;
    const active = this.enabled;
    const target = mode === "browser" ? "proxy" : "warp+doh";
    clearInterval(this.timer);
    this.timer = null;
    try {
      if (!enabled) {
        this.route(null);
        prefs.setBoolPref(prefix + "enabled", false);
        this.report("Off");
      }
      const current = await WarpClient.inspect({ verifyProxy: false });
      const previous = JSON.parse(prefs.getStringPref(ownership, "null"));
      if (!enabled) {
        if (previous && current.mode === previous.applied && !current.locked && current.connected &&
            (previous.mode !== current.mode || !previous.connected)) {
          if (current.connected) await WarpClient.change("disconnect");
          if (current.mode !== previous.mode) await WarpClient.change("mode", previous.mode);
          if (previous.connected) await WarpClient.change("connect");
        }
        prefs.clearUserPref(ownership);
        return;
      }
      if (current.locked) throw new Error("Your administrator controls this WARP connection.");
      if (mode === "browser" && [1, 2, 4].includes(prefs.getIntPref("network.proxy.type", 5))) {
        throw new Error("An existing browser proxy is configured. Check Network Settings.");
      }
      const saved = active && previous?.applied === current.mode ? previous : current;
      prefs.setStringPref(ownership, JSON.stringify({ ...saved, applied: target }));
      prefs.setStringPref(prefix + "mode", mode);
      prefs.setBoolPref(prefix + "enabled", true);
      this.report("Connecting");
      this.route(null);
      if (current.mode !== target) {
        if (current.connected) await WarpClient.change("disconnect");
        await WarpClient.change("mode", target);
      }
      if (!current.connected || current.mode !== target) await WarpClient.change("connect");
    } catch (error) {
      this.report(this.paused ? "Paused" : "Unavailable", error.message);
      return;
    } finally {
      this.busy = false;
      Services.obs.notifyObservers(null, topic);
      if (this.enabled && !this.timer) this.timer = setInterval(() => this.monitor(), 2500);
    }
    await this.monitor();
  },
};

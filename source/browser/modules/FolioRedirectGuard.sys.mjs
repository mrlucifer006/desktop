/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const pref = "folio.redirectProtection.level";
const contract = "@folio.browser/redirect-guard;1";
const links = new Map();

function web(uri) {
  return uri && (uri.schemeIs("https") || uri.schemeIs("http"));
}

function site(uri) {
  return Services.scriptSecurityManager.createContentPrincipal(uri, {}).siteOrigin;
}

function matchesClick(link, target, activation) {
  if (link.uri.equalsExceptRef(target)) return true;
  // A click handler may add attribution parameters. The scheme, credentials,
  // host, port and path must still match. Check any subsequent redirect anew.
  return activation && link.uri.prePath === target.prePath &&
    link.uri.filePath === target.filePath;
}

async function knownAd(source, target, browser) {
  if (!Services.prefs.getBoolPref("folio.blocker.enabled", true)) return false;
  const { ContentBlockingAllowList } = ChromeUtils.importESModule(
    "moz-src:///toolkit/components/antitracking/ContentBlockingAllowList.sys.mjs");
  if (ContentBlockingAllowList.includes(browser)) return false;
  const service = Cc["@mozilla.org/content-classifier-service;1"]
    .getService(Ci.nsIContentClassifierService);
  const match = await service.probeFeature("test_block", {
    url: target.spec, sourceUrl: source.spec, topWindowUrl: source.spec,
    requestType: "document", privateBrowsing: !!browser.browsingContext.originAttributes.privateBrowsingId,
    forceThirdPartyToTop: false, isNonRecommendedAddon: false,
    QueryInterface: ChromeUtils.generateQI(["nsIContentClassifierProbeRequest"]),
  });
  return match.matched && !match.exception;
}

function decide(channel, source, redirect) {
  const info = channel.loadInfo;
  // Top-level pages also issue image, media and fetch requests with
  // isTopLevelLoad set. Only a document load can navigate the tab.
  if (!info.isTopLevelLoad ||
      info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT ||
      !web(channel.URI) || !web(source)) return null;
  const context = info.targetBrowsingContext?.top;
  const browser = context?.embedderElement?.ownerGlobal
    ? context.embedderElement
    : [...Services.wm.getEnumerator("navigator:browser")]
        .flatMap(win => [...win.gBrowser.browsers])
        .find(item => item.browsingContext?.id === context?.id);
  if (!browser) return null;
  const current = context.currentWindowGlobal;
  // A reload/retry can retain a different site's triggering principal.
  // Only use the live document for a request issued by that exact window.
  if (!redirect && !info.isNewWindowTarget &&
      current?.innerWindowId === info.triggeringWindowId &&
      web(current?.documentURI)) {
    source = current.documentURI;
  }
  // Reload and session restore can retain the original referring principal.
  // Match only the requested history entry, never a subsequent redirect.
  if (!redirect && !info.isNewWindowTarget) {
    const history = context.sessionHistory;
    const index = history?.requestedIndex;
    if (current?.documentURI?.equalsExceptRef(channel.URI) ||
        (index >= 0 && index < history.count &&
         history.getEntryAtIndex(index)?.URI?.equalsExceptRef(channel.URI))) {
      return null;
    }
  }
  if (!redirect && (info.isFormSubmission ||
      !info.triggeringPrincipal.isContentPrincipal)) {
    return null;
  }
  const level = Services.prefs.getStringPref(pref, "strict");
  if (level === "off") return null;
  const popup = !redirect && info.isNewWindowTarget;
  const crossSite = site(source) !== site(channel.URI);
  if (level === "strict" && popup) {
    const activation = info.hasValidUserGestureActivation;
    let link = links.get(info.triggeringWindowId);
    // Browser-handled Ctrl/middle clicks can omit the initiating window ID.
    if (!link && activation && !info.triggeringWindowId) {
      link = [...links.values()].find(item => item.newTab && !item.used &&
        item.origin === source.prePath && item.uri.equalsExceptRef(channel.URI));
    }
    // Allow one intended new tab. A page may also use a real button for
    // sign-in, with activation but no anchor. Reject unsolicited windows.
    if (link) {
      if (link.used || !link.newTab || !matchesClick(link, channel.URI, activation)) {
        return Promise.resolve(false);
      }
      link.used = true;
    } else if (!activation) {
      return Promise.resolve(false);
    }
  }
  if (!crossSite && !popup) return null;
  // No interstitial for navigation. Only a positive ad rule blocks it.
  return knownAd(source, channel.URI, browser).then(blocked => !blocked, () => true);
}

export const FolioRedirectGuard = {
  QueryInterface: ChromeUtils.generateQI(["nsIObserver", "nsIChannelEventSink"]),
  recordLink(id, data, origin) {
    const link = { uri: Services.io.newURI(data.href), newTab: data.newTab, origin };
    if (!web(link.uri)) return;
    links.set(id, link);
    setTimeout(() => {
      if (links.get(id) === link) links.delete(id);
    }, 1500);
  },

  init() {
    if (this.started) return;
    this.started = true;
    ChromeUtils.registerWindowActor("FolioRedirectClick", {
      parent: { esModuleURI: "resource:///modules/FolioRedirectClickParent.sys.mjs" },
      child: {
        esModuleURI: "resource:///modules/FolioRedirectClickChild.sys.mjs",
        events: { click: { capture: true }, auxclick: { capture: true } },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: true,
      safeForUntrustedWebProcess: true,
    });
    const factory = {
      QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
      createInstance: iid => this.QueryInterface(iid),
    };
    Components.manager.QueryInterface(Ci.nsIComponentRegistrar).registerFactory(
      Components.ID("{b5c8336b-7ec3-4d13-b89a-4a4e50540f56}"), "Folio redirect guard", contract, factory);
    Services.catMan.addCategoryEntry("net-channel-event-sinks", contract, contract, false, true);
    Services.obs.addObserver(this, "http-on-modify-request");
  },

  observe(subject) {
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    const info = channel.loadInfo;
    if (!info.isTopLevelLoad || info.redirectChain.length) return;
    const decision = decide(channel, info.triggeringPrincipal.URI, false);
    if (!decision) return;
    channel.suspend();
    decision.then(allow => {
      if (!allow) {
        channel.cancel(Cr.NS_BINDING_ABORTED);
        if (info.isNewWindowTarget) {
          const browser = info.targetBrowsingContext?.top?.embedderElement;
          const win = browser?.ownerDocument?.defaultView;
          const tab = win?.gBrowser?.getTabForBrowser(browser);
          if (tab && browser.currentURI.spec === "about:blank") win.gBrowser.removeTab(tab);
        }
      }
    }).finally(() => channel.resume());
  },

  asyncOnChannelRedirect(oldChannel, newChannel, flags, callback) {
    const internal = flags & Ci.nsIChannelEventSink.REDIRECT_INTERNAL;
    // Firefox can retry a failed proxy as a direct internal redirect.
    if (internal && oldChannel instanceof Ci.nsIProxiedChannel &&
        oldChannel.proxyInfo?.connectionIsolationKey === "folio-warp" &&
        newChannel instanceof Ci.nsIProxiedChannel &&
        newChannel.proxyInfo?.type === "direct") {
      callback.onRedirectVerifyCallback(Cr.NS_ERROR_PROXY_CONNECTION_REFUSED);
      return;
    }
    const decision = internal ? null : decide(newChannel, oldChannel.URI, true);
    if (!decision) {
      callback.onRedirectVerifyCallback(Cr.NS_OK);
      return;
    }
    decision.then(allow => {
      if (!allow) oldChannel.cancel(Cr.NS_BINDING_ABORTED);
      callback.onRedirectVerifyCallback(allow ? Cr.NS_OK : Cr.NS_BINDING_ABORTED);
    });
  },
};

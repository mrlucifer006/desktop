/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class FolioRedirectClickChild extends JSWindowActorChild {
  handleEvent(event) {
    if (!event.isTrusted || event.button > 1 ||
        Services.prefs.getStringPref("folio.redirectProtection.level", "strict") !== "strict") return;
    const link = event.composedPath().find(node => node.matches?.("a[href], area[href]"));
    if (!link || !/^https?:/i.test(link.href)) return;
    this.sendAsyncMessage("Folio:Link", {
      href: link.href,
      newTab: event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey ||
        link.target.toLowerCase() === "_blank",
    });
  }
}

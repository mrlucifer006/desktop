/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { FolioRedirectGuard } from "resource:///modules/FolioRedirectGuard.sys.mjs";

export class FolioRedirectClickParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name === "Folio:Link" && this.manager.isCurrentGlobal) {
      FolioRedirectGuard.recordLink(this.manager.innerWindowId, data, this.manager.documentURI.prePath);
    }
  }
}

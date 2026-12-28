/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";
import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

async function run(args) {
  const win = Services.appinfo.OS === "WINNT";
  const command = win
    ? PathUtils.join(Services.dirsvc.get("ProgF", Ci.nsIFile).path,
        "Cloudflare", "Cloudflare WARP", "warp-cli.exe")
    : "/usr/bin/warp-cli";
  if (!await IOUtils.exists(command)) {
    throw new Error("Install the Cloudflare WARP desktop client to use this feature.");
  }
  const proc = await Subprocess.call({
    command, arguments: ["--json", "--no-paginate", ...args],
    workdir: PathUtils.tempDir, stderr: "stdout",
  });
  const timer = setTimeout(() => proc.kill(), 6000);
  try {
    let output = "";
    let chunk;
    while ((chunk = await proc.stdout.readString())) {
      output += chunk;
      if (output.length > 1024 * 1024) {
        proc.kill();
        throw new Error("Unexpected WARP response.");
      }
    }
    if ((await proc.wait()).exitCode !== 0) {
      throw new Error("Check WARP setup and permissions in the desktop client.");
    }
    return output;
  } finally {
    clearTimeout(timer);
  }
}

// A connected service can have a different proxy port or a failed listener.
// Verify SOCKS5 negotiation without sending a URL or contacting a remote host.
async function checkProxy(port) {
  const transport = Cc["@mozilla.org/network/socket-transport-service;1"]
    .getService(Ci.nsISocketTransportService)
    .createTransport([], "127.0.0.1", port, null, null);
  const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
  const output = transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
  const timer = setTimeout(() => transport.close(Cr.NS_ERROR_NET_TIMEOUT), 2000);
  try {
    await new Promise((resolve, reject) => {
      output.asyncWait(stream => {
        try {
          if (stream.write("\x05\x01\x00", 3) !== 3) throw new Error("Incomplete SOCKS greeting");
          resolve();
        } catch (error) {
          reject(error);
        }
      }, 0, 3, Services.tm.currentThread);
    });
    await new Promise((resolve, reject) => {
      input.asyncWait(stream => {
        try {
          const reader = Cc["@mozilla.org/binaryinputstream;1"]
            .createInstance(Ci.nsIBinaryInputStream);
          reader.setInputStream(stream);
          const [version, method] = reader.readByteArray(2);
          if (version !== 5 || method !== 0) throw new Error("Unexpected SOCKS response");
          resolve();
        } catch (error) {
          reject(error);
        }
      }, 0, 2, Services.tm.currentThread);
    });
  } catch (error) {
    console.error("Folio WARP proxy check", error);
    throw new Error("WARP’s local SOCKS5 proxy is unavailable. Check the port in the WARP app.");
  } finally {
    clearTimeout(timer);
    transport.close(Cr.NS_OK);
  }
}

export const WarpClient = {
  async status() {
    const { status } = JSON.parse(await run(["status"]));
    if (!status) throw new Error("WARP status unavailable.");
    return status;
  },
  async inspect({ verifyProxy = true } = {}) {
    const { settings, sources } = JSON.parse(await run(["settings", "list"]));
    const mode = settings.operation_mode;
    if (!mode) throw new Error("WARP mode unavailable.");
    const port = Number(settings.proxy_port ?? settings.proxy?.port ?? 40000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Invalid WARP proxy port.");
    }
    const connected = await this.status() === "Connected";
    if (verifyProxy && connected && mode === "proxy") await checkProxy(port);
    return {
      mode, port, locked: settings.switch_locked || (settings.always_on && sources?.always_on !== "user_set"),
      connected,
    };
  },
  async change(action, mode) {
    if (action === "mode") {
      if (!["proxy", "warp", "warp+doh", "warp+dot", "tunnel_only", "doh", "dot"].includes(mode)) {
        throw new Error("Unsupported WARP mode.");
      }
      await run(["mode", mode]);
    } else if (action === "connect" || action === "disconnect") {
      await run([action]);
    }
  },
};

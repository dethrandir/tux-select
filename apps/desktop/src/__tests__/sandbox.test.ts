import { describe, expect, it } from "vitest";
import {
  buildAppArmorProfile,
  detectLinuxSandboxStatus,
  resolveDaemonLogPath,
} from "../sandbox.js";

describe("Linux AppArmor sandbox detection", () => {
  it("resolves daemon log path under XDG_STATE_HOME or ~/.local/state", () => {
    expect(
      resolveDaemonLogPath(
        { XDG_STATE_HOME: "/tmp/custom-state" },
        "/home/tester",
      ),
    ).toBe("/tmp/custom-state/tux-select/daemon.log");

    expect(resolveDaemonLogPath({}, "/home/tester")).toBe(
      "/home/tester/.local/state/tux-select/daemon.log",
    );
  });

  it("enables --no-sandbox fallback on Ubuntu when userns is restricted, chrome-sandbox is not root:4755, and no AppArmor profile covers electron", async () => {
    const status = await detectLinuxSandboxStatus(
      "/home/tester/tux-select/node_modules/electron/dist/electron",
      {
        platform: "linux",
        readProcUserns: async () => "1\n",
        statSandbox: async () => ({ uid: 1000, mode: 0o100755 }),
        readAppArmorProfile: async () => null,
      },
    );

    expect(status.usernsRestricted).toBe(true);
    expect(status.suidSandboxReady).toBe(false);
    expect(status.appArmorProfilePresent).toBe(false);
    expect(status.needsNoSandboxFallback).toBe(true);
  });

  it("keeps Chromium sandbox enabled when userns is unrestricted", async () => {
    const status = await detectLinuxSandboxStatus(
      "/home/tester/tux-select/node_modules/electron/dist/electron",
      {
        platform: "linux",
        readProcUserns: async () => "0\n",
        statSandbox: async () => ({ uid: 1000, mode: 0o100755 }),
        readAppArmorProfile: async () => null,
      },
    );

    expect(status.usernsRestricted).toBe(false);
    expect(status.needsNoSandboxFallback).toBe(false);
  });

  it("keeps Chromium sandbox enabled when a matching AppArmor profile or root:4755 chrome-sandbox exists", async () => {
    const electronPath = "/opt/tux-select/node_modules/electron/dist/electron";

    const withProfile = await detectLinuxSandboxStatus(electronPath, {
      platform: "linux",
      readProcUserns: async () => "1\n",
      statSandbox: async () => ({ uid: 1000, mode: 0o100755 }),
      readAppArmorProfile: async () =>
        `profile "tux-select" "${electronPath}" flags=(unconfined) {\n  userns,\n}\n`,
    });
    expect(withProfile.appArmorProfilePresent).toBe(true);
    expect(withProfile.needsNoSandboxFallback).toBe(false);

    const withSuid = await detectLinuxSandboxStatus(electronPath, {
      platform: "linux",
      readProcUserns: async () => "1\n",
      statSandbox: async () => ({ uid: 0, mode: 0o104755 }),
      readAppArmorProfile: async () => null,
    });
    expect(withSuid.suidSandboxReady).toBe(true);
    expect(withSuid.needsNoSandboxFallback).toBe(false);
  });

  it("formats a valid AppArmor 4.0 profile for the resolved Electron binary path", () => {
    const profile = buildAppArmorProfile("/usr/lib/node_modules/tux-select/node_modules/electron/dist/electron");
    expect(profile).toContain("abi <abi/4.0>,");
    expect(profile).toContain("include <tunables/global>");
    expect(profile).toContain('"/usr/lib/node_modules/tux-select/node_modules/electron/dist/electron"');
    expect(profile).toContain("userns,");
  });
});

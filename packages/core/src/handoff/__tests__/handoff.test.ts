import { describe, expect, it, vi } from "vitest";
import {
  type DetectedOpenCodeInstall,
  HandoffError,
  type ProbeDeps,
  detectOpenCodeInstall,
  launchHandoff,
  resolveHandoffPlan,
} from "../../index.js";

function createProbeDeps(overrides: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  executables?: string[];
  dirs?: Record<string, string[]>;
  files?: Record<string, string>;
}): ProbeDeps {
  const execSet = new Set(overrides.executables ?? []);
  const dirs = overrides.dirs ?? {};
  const files = overrides.files ?? {};
  return {
    env: overrides.env ?? {
      HOME: overrides.homeDir ?? "/home/tester",
      PATH: "/usr/local/bin:/usr/bin",
    },
    homeDir: overrides.homeDir ?? "/home/tester",
    pathDelimiter: ":",
    isExecutable: (filePath) => execSet.has(filePath),
    readDir: (dirPath) => dirs[dirPath] ?? [],
    readFile: (filePath) => {
      if (!(filePath in files)) {
        throw new Error(`ENOENT: ${filePath}`);
      }
      return files[filePath]!;
    },
  };
}

describe("detectOpenCodeInstall", () => {
  it("detects CLI only on PATH and returns needsChoice: false", async () => {
    const detected = await detectOpenCodeInstall(
      createProbeDeps({
        executables: ["/usr/bin/opencode", "/usr/bin/konsole"],
      }),
    );

    expect(detected).toEqual({
      cliPath: "/usr/bin/opencode",
      desktopCommand: null,
      terminalCommand: "/usr/bin/konsole",
      needsChoice: false,
    });
  });

  it("falls back to ~/.opencode/bin/opencode when opencode is not on PATH", async () => {
    const detected = await detectOpenCodeInstall(
      createProbeDeps({
        homeDir: "/home/alice",
        env: { HOME: "/home/alice", PATH: "/usr/bin" },
        executables: ["/home/alice/.opencode/bin/opencode", "/usr/bin/kitty"],
      }),
    );

    expect(detected).toEqual({
      cliPath: "/home/alice/.opencode/bin/opencode",
      desktopCommand: null,
      terminalCommand: "/usr/bin/kitty",
      needsChoice: false,
    });
  });

  it("detects both CLI and opencode-desktop binary and sets needsChoice: true", async () => {
    const detected = await detectOpenCodeInstall(
      createProbeDeps({
        executables: [
          "/usr/bin/opencode",
          "/usr/local/bin/opencode-desktop",
          "/usr/bin/alacritty",
        ],
      }),
    );

    expect(detected).toEqual({
      cliPath: "/usr/bin/opencode",
      desktopCommand: "/usr/local/bin/opencode-desktop",
      terminalCommand: "/usr/bin/alacritty",
      needsChoice: true,
    });
  });

  it("detects Desktop from ~/.local/share/applications and /usr/share/applications .desktop files", async () => {
    const userDesktop = await detectOpenCodeInstall(
      createProbeDeps({
        homeDir: "/home/tester",
        executables: ["/usr/bin/opencode", "/usr/bin/foot"],
        dirs: {
          "/home/tester/.local/share/applications": ["ai.opencode.desktop"],
        },
        files: {
          "/home/tester/.local/share/applications/ai.opencode.desktop": [
            "[Desktop Entry]",
            "Type=Application",
            "Name=OpenCode",
            "Exec=/opt/OpenCode/opencode-desktop %U",
            "Terminal=false",
          ].join("\n"),
        },
      }),
    );

    expect(userDesktop.desktopCommand).toBe("/opt/OpenCode/opencode-desktop");
    expect(userDesktop.needsChoice).toBe(true);

    const systemDesktop = await detectOpenCodeInstall(
      createProbeDeps({
        dirs: {
          "/usr/share/applications": [
            "opencode-cli.desktop",
            "opencode-desktop.desktop",
          ],
        },
        files: {
          "/usr/share/applications/opencode-cli.desktop": [
            "[Desktop Entry]",
            "Type=Application",
            "Exec=opencode",
            "Terminal=true",
          ].join("\n"),
          "/usr/share/applications/opencode-desktop.desktop": [
            "[Desktop Entry]",
            "Type=Application",
            'Exec="/opt/OpenCode Desktop/opencode-desktop" %u',
          ].join("\n"),
        },
      }),
    );

    expect(systemDesktop.cliPath).toBeNull();
    expect(systemDesktop.desktopCommand).toBe(
      '"/opt/OpenCode Desktop/opencode-desktop"',
    );
    expect(systemDesktop.needsChoice).toBe(false);
  });

  it("supports flatpak Exec entries in .desktop files and skips Hidden=true", async () => {
    const detected = await detectOpenCodeInstall(
      createProbeDeps({
        dirs: {
          "/home/tester/.local/share/applications": ["opencode-hidden.desktop"],
          "/usr/share/applications": ["dev.opencode.OpenCode.desktop"],
        },
        files: {
          "/home/tester/.local/share/applications/opencode-hidden.desktop": [
            "[Desktop Entry]",
            "Hidden=true",
            "Exec=/broken/opencode-desktop",
          ].join("\n"),
          "/usr/share/applications/dev.opencode.OpenCode.desktop": [
            "[Desktop Entry]",
            "Type=Application",
            "Exec=flatpak run dev.opencode.OpenCode %U",
          ].join("\n"),
        },
      }),
    );

    expect(detected.desktopCommand).toBe("flatpak run dev.opencode.OpenCode");
  });

  it("respects $TERMINAL when executable and falls back to known terminals otherwise", async () => {
    const withTerminalEnv = await detectOpenCodeInstall(
      createProbeDeps({
        env: {
          HOME: "/home/tester",
          PATH: "/usr/bin",
          TERMINAL: "gnome-terminal",
        },
        executables: [
          "/usr/bin/opencode",
          "/usr/bin/konsole",
          "/usr/bin/gnome-terminal",
        ],
      }),
    );

    expect(withTerminalEnv.terminalCommand).toBe("/usr/bin/gnome-terminal");

    const withMissingTerminalEnv = await detectOpenCodeInstall(
      createProbeDeps({
        env: {
          HOME: "/home/tester",
          PATH: "/usr/bin",
          TERMINAL: "nonexistent-term",
        },
        executables: ["/usr/bin/opencode", "/usr/bin/ghostty"],
      }),
    );

    expect(withMissingTerminalEnv.terminalCommand).toBe("/usr/bin/ghostty");
  });

  it("falls back to ~/.local/bin/opencode when PATH is minimal (GNOME autostart/desktop daemon)", async () => {
    const detected = await detectOpenCodeInstall(
      createProbeDeps({
        env: {
          HOME: "/home/tester",
          PATH: "/usr/local/bin:/usr/bin:/bin",
        },
        executables: [
          "/home/tester/.local/bin/opencode",
          "/usr/bin/kitty",
        ],
      }),
    );

    expect(detected.cliPath).toBe("/home/tester/.local/bin/opencode");
  });

  it("returns all nulls and needsChoice: false when nothing is installed", async () => {
    const detected = await detectOpenCodeInstall(createProbeDeps({}));

    expect(detected).toEqual({
      cliPath: null,
      desktopCommand: null,
      terminalCommand: null,
      needsChoice: false,
    });
  });
});

describe("resolveHandoffPlan", () => {
  const cliOnlyBase: DetectedOpenCodeInstall = {
    cliPath: "/usr/bin/opencode",
    desktopCommand: null,
    terminalCommand: "/usr/bin/konsole",
    needsChoice: false,
  };

  it.each([
    {
      terminal: "/usr/bin/konsole",
      expectedCommand: "/usr/bin/konsole",
      expectedArgs: ["-e", "/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/kitty",
      expectedCommand: "/usr/bin/kitty",
      expectedArgs: ["/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/alacritty",
      expectedCommand: "/usr/bin/alacritty",
      expectedArgs: ["-e", "/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/ghostty",
      expectedCommand: "/usr/bin/ghostty",
      expectedArgs: ["-e", "/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/wezterm",
      expectedCommand: "/usr/bin/wezterm",
      expectedArgs: ["start", "--", "/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/foot",
      expectedCommand: "/usr/bin/foot",
      expectedArgs: ["/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/gnome-terminal",
      expectedCommand: "/usr/bin/gnome-terminal",
      expectedArgs: ["--", "/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/xfce4-terminal",
      expectedCommand: "/usr/bin/xfce4-terminal",
      expectedArgs: ["-x", "/usr/bin/opencode", "--session", "ses_123"],
    },
    {
      terminal: "/usr/bin/xterm",
      expectedCommand: "/usr/bin/xterm",
      expectedArgs: ["-e", "/usr/bin/opencode", "--session", "ses_123"],
    },
  ])(
    "formats CLI handoff args for $terminal",
    ({ terminal, expectedCommand, expectedArgs }) => {
      const plan = resolveHandoffPlan({
        sessionId: "ses_123",
        workspaceDir: "/home/tester/project",
        preference: "auto",
        detected: {
          ...cliOnlyBase,
          terminalCommand: terminal,
        },
      });

      expect(plan).toEqual({
        target: "cli",
        command: expectedCommand,
        args: expectedArgs,
        cwd: "/home/tester/project",
      });
    },
  );

  it("respects terminalOverride over detected terminalCommand", () => {
    const plan = resolveHandoffPlan({
      sessionId: "ses_abc",
      workspaceDir: "/home/tester/repo",
      preference: "cli",
      terminalOverride: "gnome-terminal --wait --",
      detected: cliOnlyBase,
    });

    expect(plan).toEqual({
      target: "cli",
      command: "gnome-terminal",
      args: ["--wait", "--", "/usr/bin/opencode", "--session", "ses_abc"],
      cwd: "/home/tester/repo",
    });
  });

  it("falls back cleanly from desktop preference to CLI when Desktop is not installed", () => {
    const plan = resolveHandoffPlan({
      sessionId: "ses_fallback",
      workspaceDir: "/home/tester",
      preference: "desktop",
      detected: cliOnlyBase,
    });

    expect(plan).toEqual({
      target: "cli",
      command: "/usr/bin/konsole",
      args: ["-e", "/usr/bin/opencode", "--session", "ses_fallback"],
      cwd: "/home/tester",
    });
  });

  it("resolves desktop target when Desktop is installed and preference is desktop or auto", () => {
    const bothDetected: DetectedOpenCodeInstall = {
      cliPath: "/usr/bin/opencode",
      desktopCommand: "flatpak run dev.opencode.OpenCode",
      terminalCommand: "/usr/bin/kitty",
      needsChoice: true,
    };

    expect(
      resolveHandoffPlan({
        sessionId: "ses_desk",
        workspaceDir: "/home/tester/work",
        preference: "desktop",
        detected: bothDetected,
      }),
    ).toEqual({
      target: "desktop",
      command: "flatpak",
      args: ["run", "dev.opencode.OpenCode", "--session", "ses_desk"],
      cwd: "/home/tester/work",
    });

    expect(
      resolveHandoffPlan({
        sessionId: "ses_auto",
        workspaceDir: "/home/tester/work",
        preference: "auto",
        detected: bothDetected,
      }).target,
    ).toBe("desktop");

    expect(
      resolveHandoffPlan({
        sessionId: "ses_spaces",
        workspaceDir: "/home/tester/work",
        preference: "desktop",
        detected: {
          cliPath: null,
          desktopCommand: '"/opt/OpenCode Desktop/opencode-desktop"',
          terminalCommand: null,
          needsChoice: false,
        },
      }),
    ).toEqual({
      target: "desktop",
      command: "/opt/OpenCode Desktop/opencode-desktop",
      args: ["--session", "ses_spaces"],
      cwd: "/home/tester/work",
    });
  });

  it("falls back from cli preference to desktop when CLI is not installed", () => {
    const desktopOnly: DetectedOpenCodeInstall = {
      cliPath: null,
      desktopCommand: "/usr/bin/opencode-desktop",
      terminalCommand: null,
      needsChoice: false,
    };

    expect(
      resolveHandoffPlan({
        sessionId: "ses_desk_only",
        workspaceDir: "/home/tester",
        preference: "cli",
        detected: desktopOnly,
      }),
    ).toEqual({
      target: "desktop",
      command: "/usr/bin/opencode-desktop",
      args: ["--session", "ses_desk_only"],
      cwd: "/home/tester",
    });
  });

  it("throws typed HandoffError('not_installed') when neither CLI nor Desktop exists", () => {
    expect(() =>
      resolveHandoffPlan({
        sessionId: "ses_123",
        workspaceDir: "/home/tester",
        preference: "desktop",
        detected: {
          cliPath: null,
          desktopCommand: null,
          terminalCommand: "/usr/bin/kitty",
          needsChoice: false,
        },
      }),
    ).toThrowError(HandoffError);

    try {
      resolveHandoffPlan({
        sessionId: "ses_123",
        workspaceDir: "/home/tester",
        preference: "auto",
        detected: {
          cliPath: null,
          desktopCommand: null,
          terminalCommand: null,
          needsChoice: false,
        },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffError);
      expect((err as HandoffError).code).toBe("not_installed");
    }
  });

  it("throws typed HandoffError('no_terminal') when CLI is selected without a terminal", () => {
    try {
      resolveHandoffPlan({
        sessionId: "ses_123",
        workspaceDir: "/home/tester",
        preference: "cli",
        detected: {
          cliPath: "/usr/bin/opencode",
          desktopCommand: null,
          terminalCommand: null,
          needsChoice: false,
        },
      });
      expect.unreachable("Expected HandoffError");
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffError);
      expect((err as HandoffError).code).toBe("no_terminal");
    }
  });

  it("throws typed HandoffError('invalid_input') when sessionId or workspaceDir is empty", () => {
    expect(() =>
      resolveHandoffPlan({
        sessionId: "   ",
        workspaceDir: "/home/tester",
        preference: "auto",
        detected: cliOnlyBase,
      }),
    ).toThrowError(HandoffError);

    try {
      resolveHandoffPlan({
        sessionId: "ses_123",
        workspaceDir: "",
        preference: "auto",
        detected: cliOnlyBase,
      });
      expect.unreachable("Expected HandoffError");
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffError);
      expect((err as HandoffError).code).toBe("invalid_input");
    }
  });

  it("keeps untrusted sessionId characters safely inside args without shell interpretation", () => {
    const plan = resolveHandoffPlan({
      sessionId: "ses_123; touch /tmp/pwned $(id)",
      workspaceDir: "/home/tester/my workspace",
      preference: "cli",
      detected: cliOnlyBase,
    });

    expect(plan.args).toEqual([
      "-e",
      "/usr/bin/opencode",
      "--session",
      "ses_123; touch /tmp/pwned $(id)",
    ]);
    expect(plan.cwd).toBe("/home/tester/my workspace");
  });
});

describe("launchHandoff", () => {
  it("spawns detached with stdio ignore, shell false, and calls unref()", () => {
    const unref = vi.fn();
    const spawnMock = vi.fn(() => ({ unref }));

    launchHandoff(
      {
        target: "cli",
        command: "/usr/bin/kitty",
        args: ["/usr/bin/opencode", "--session", "ses_42"],
        cwd: "/home/tester/project",
      },
      spawnMock,
    );

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledWith(
      "/usr/bin/kitty",
      ["/usr/bin/opencode", "--session", "ses_42"],
      {
        cwd: "/home/tester/project",
        detached: true,
        stdio: "ignore",
        shell: false,
      },
    );
    expect(unref).toHaveBeenCalledTimes(1);
  });
});

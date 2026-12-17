import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parsePngDimensions } from "./crop.js";
import { callScreenshotPortalViaDbus } from "./dbus-portal.js";
import {
  CaptureError,
  toCaptureError,
  type CaptureDeps,
  type CaptureFrame,
  type CaptureRequestOptions,
  type RawCaptureResult,
  type ScreenCaptureProvider,
} from "./types.js";

const PORTAL_BUS_NAME = "org.freedesktop.portal.Desktop";
const PORTAL_OBJECT_PATH = "/org/freedesktop/portal/desktop";
const DEFAULT_PORTAL_TIMEOUT_MS = 5000;
const DBUS_MAX_BUFFER = 1024 * 1024;

export type ExecFileLike = typeof execFile;

export interface PortalResponseSignal {
  objectPath: string;
  code: number;
  uri?: string;
}

export interface PortalScreenshotOptions {
  timeoutMs?: number;
  parentWindow?: string;
  env?: NodeJS.ProcessEnv;
  execFileImpl?: ExecFileLike;
}

/** Extracts the XDG Request object path returned by `gdbus call`. */
export function parsePortalRequestHandle(stdout: string): string | null {
  const match =
    /(\/org\/freedesktop\/portal\/desktop\/request\/[^\s'",)]+)/.exec(stdout);
  return match?.[1] ?? null;
}

function unescapeGVariantString(raw: string, quote: "'" | '"'): string {
  return raw.replace(/\\(.)/g, (_, ch: string) => {
    if (ch === quote || ch === "\\") {
      return ch;
    }
    return `\\${ch}`;
  });
}

function extractGVariantUri(dictText: string): string | undefined {
  const singleQuoted = /['"]uri['"]\s*:\s*<'((?:\\.|[^'\\])*)'>/.exec(
    dictText,
  );
  if (singleQuoted?.[1] !== undefined) {
    return unescapeGVariantString(singleQuoted[1], "'");
  }

  const doubleQuoted = /['"]uri['"]\s*:\s*<"((?:\\.|[^"\\])*)">/.exec(
    dictText,
  );
  if (doubleQuoted?.[1] !== undefined) {
    return unescapeGVariantString(doubleQuoted[1], '"');
  }

  return undefined;
}

/** Parses a `gdbus monitor` `org.freedesktop.portal.Request.Response` line. */
export function parsePortalResponseLine(
  line: string,
): PortalResponseSignal | null {
  const match =
    /^(\/org\/freedesktop\/portal\/desktop\/request\/[^:\s]+):\s*org\.freedesktop\.portal\.Request\.Response\s*\((?:uint32\s+)?(\d+)\s*,\s*(.*)\)\s*$/.exec(
      line.trim(),
    );
  if (!match?.[1] || !match[2]) {
    return null;
  }

  const code = Number.parseInt(match[2], 10);
  if (!Number.isFinite(code)) {
    return null;
  }

  const uri = extractGVariantUri(match[3] ?? "");
  return {
    objectPath: match[1],
    code,
    ...(uri !== undefined ? { uri } : {}),
  };
}

function execGdbusCall(
  execFileImpl: ExecFileLike,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFileImpl(
      "gdbus",
      args,
      {
        env,
        timeout: timeoutMs,
        maxBuffer: DBUS_MAX_BUFFER,
        shell: false,
      },
      (error, stdout) => {
        if (error) {
          reject(
            new CaptureError(
              "failed",
              `gdbus Screenshot call failed: ${error.message}`,
              { cause: error },
            ),
          );
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function waitForPortalScreenshotSignal(
  options: PortalScreenshotOptions,
): Promise<PortalResponseSignal> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PORTAL_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(
      new CaptureError("failed", "portalTimeoutMs must be a positive number"),
    );
  }

  const env = options.env ?? process.env;
  const execFileImpl = options.execFileImpl ?? execFile;
  const parentWindow = options.parentWindow ?? "";
  const handleToken = `tux_select_${randomBytes(8).toString("hex")}`;
  const tokenSuffix = `/${handleToken}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    let callStarted = false;
    let expectedRequestPath: string | null = null;
    let stdoutBuffer = "";
    const bufferedSignals: PortalResponseSignal[] = [];

    let timer: ReturnType<typeof setTimeout> | undefined;
    let monitorChild: ReturnType<ExecFileLike> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (monitorChild && !monitorChild.killed) {
        try {
          monitorChild.kill("SIGTERM");
        } catch {
          // Ignore errors when stopping an already-exited monitor process.
        }
      }
    };

    const finishResolve = (signal: PortalResponseSignal) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(signal);
    };

    const finishReject = (err: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(toCaptureError(err, "Wayland screenshot portal failed"));
    };

    const matchesExpected = (signal: PortalResponseSignal): boolean => {
      if (expectedRequestPath !== null) {
        return signal.objectPath === expectedRequestPath;
      }
      return signal.objectPath.endsWith(tokenSuffix);
    };

    const tryConsumeSignal = (signal: PortalResponseSignal): boolean => {
      if (!matchesExpected(signal)) {
        return false;
      }
      finishResolve(signal);
      return true;
    };

    timer = setTimeout(() => {
      finishReject(
        new CaptureError(
          "failed",
          `Wayland screenshot portal timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);

    monitorChild = execFileImpl(
      "gdbus",
      ["monitor", "--session", "--dest", PORTAL_BUS_NAME],
      {
        env,
        timeout: timeoutMs,
        maxBuffer: DBUS_MAX_BUFFER,
        shell: false,
      },
      (error) => {
        if (!settled) {
          finishReject(
            new CaptureError(
              "failed",
              error
                ? `gdbus monitor exited unexpectedly: ${error.message}`
                : "gdbus monitor exited before receiving portal response",
              error ? { cause: error } : undefined,
            ),
          );
        }
      },
    );

    const startCallOnceReady = () => {
      if (callStarted || settled) {
        return;
      }
      callStarted = true;

      const callArgs = [
        "call",
        "--session",
        "--dest",
        PORTAL_BUS_NAME,
        "--object-path",
        PORTAL_OBJECT_PATH,
        "--method",
        "org.freedesktop.portal.Screenshot.Screenshot",
        parentWindow,
        `{'handle_token': <'${handleToken}'>, 'interactive': <false>, 'modal': <false>}`,
      ];

      execGdbusCall(execFileImpl, callArgs, env, timeoutMs)
        .then((stdout) => {
          if (settled) {
            return;
          }
          const parsedPath = parsePortalRequestHandle(stdout);
          if (!parsedPath) {
            finishReject(
              new CaptureError(
                "failed",
                "Screenshot portal did not return a valid Request handle",
              ),
            );
            return;
          }
          expectedRequestPath = parsedPath;

          const matched = bufferedSignals.find(
            (sig) => sig.objectPath === parsedPath,
          );
          if (matched) {
            finishResolve(matched);
          }
        })
        .catch(finishReject);
    };

    monitorChild.on?.("error", (err) => {
      finishReject(
        new CaptureError("failed", `Failed to start gdbus: ${err.message}`, {
          cause: err,
        }),
      );
    });

    monitorChild.stdout?.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";

      for (const line of lines) {
        if (
          !callStarted &&
          (line.includes("Monitoring signals from") ||
            line.includes("is owned by"))
        ) {
          startCallOnceReady();
        }

        const signal = parsePortalResponseLine(line);
        if (!signal) {
          continue;
        }
        bufferedSignals.push(signal);
        tryConsumeSignal(signal);
      }
    });
  });
}

function resolvePortalFileUri(uri: string): string {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch (error) {
    throw new CaptureError("failed", `Invalid screenshot URI: ${uri}`, {
      cause: error,
    });
  }

  if (parsed.protocol !== "file:") {
    throw new CaptureError(
      "failed",
      `Unsupported screenshot URI protocol: ${parsed.protocol}`,
    );
  }

  return fileURLToPath(parsed);
}

/**
 * Captures one frame via XDG `org.freedesktop.portal.Screenshot`
 * (`interactive: false`), reads the temporary PNG file into memory, and
 * unlinks the portal-created file immediately in `finally`.
 */
export async function captureViaScreenshotPortal(
  options: PortalScreenshotOptions = {},
): Promise<RawCaptureResult> {
  const signal = options.execFileImpl
    ? await waitForPortalScreenshotSignal(options)
    : await callScreenshotPortalViaDbus({
        env: options.env,
        timeoutMs: options.timeoutMs,
        parentWindow: options.parentWindow,
        interactive: false,
        modal: false,
      }).then((res) => ({
        objectPath: "",
        code: res.responseCode,
        uri: res.uri,
      }));

  if (signal.code === 1) {
    throw new CaptureError(
      "permission_denied",
      "Wayland screenshot portal request was cancelled",
    );
  }

  if (signal.code !== 0) {
    throw new CaptureError(
      "failed",
      `Wayland screenshot portal failed with response code ${signal.code}`,
    );
  }

  if (!signal.uri) {
    throw new CaptureError(
      "failed",
      "Wayland screenshot portal succeeded without returning a file URI",
    );
  }

  const filePath = resolvePortalFileUri(signal.uri);
  try {
    const pngBuffer = await readFile(filePath);
    const { width, height } = parsePngDimensions(pngBuffer);
    return { pngBuffer, width, height };
  } catch (error) {
    throw toCaptureError(
      error,
      "Failed to read screenshot file from Wayland portal",
    );
  } finally {
    await rm(filePath, { force: true }).catch(() => {});
  }
}

function finalizeFrame(
  raw: RawCaptureResult,
  scaleFactor: number,
): CaptureFrame {
  const hasExplicitDimensions =
    raw.width !== undefined &&
    raw.height !== undefined &&
    Number.isFinite(raw.width) &&
    Number.isFinite(raw.height) &&
    raw.width >= 1 &&
    raw.height >= 1;

  const dimensions = hasExplicitDimensions
    ? { width: Math.floor(raw.width!), height: Math.floor(raw.height!) }
    : parsePngDimensions(raw.pngBuffer);

  return {
    pngBuffer: raw.pngBuffer,
    width: dimensions.width,
    height: dimensions.height,
    scaleFactor,
    ...(raw.newRestoreToken !== undefined
      ? { newRestoreToken: raw.newRestoreToken }
      : {}),
  };
}

/**
 * Creates the Linux screen capture provider.
 * - Wayland: attempts silent `org.freedesktop.portal.Screenshot` first when
 *   available, falling back to on-demand `electronCapture` with bounded
 *   single-retry clearing for rejected `restore_token`s.
 * - X11 / other: captures directly via `electronCapture` with zero portal calls.
 */
export function createScreenCaptureProvider(
  deps: CaptureDeps,
): ScreenCaptureProvider {
  const portalScreenshot =
    deps.portalScreenshot ??
    ((opts?: { timeoutMs?: number; parentWindow?: string }) =>
      captureViaScreenshotPortal({
        timeoutMs: opts?.timeoutMs ?? deps.portalTimeoutMs,
        parentWindow: opts?.parentWindow,
      }));

  async function captureViaElectronWithTokenRetry(
    opts: CaptureRequestOptions,
  ): Promise<RawCaptureResult> {
    try {
      return await deps.electronCapture({
        scaleFactor: opts.scaleFactor,
        restoreToken: opts.restoreToken,
      });
    } catch (error) {
      const normalized = toCaptureError(error);
      const hasStaleToken =
        typeof opts.restoreToken === "string" &&
        opts.restoreToken.length > 0;

      if (!hasStaleToken || !normalized.restoreTokenRejected) {
        throw normalized;
      }

      await deps.onClearRestoreToken?.();

      try {
        return await deps.electronCapture({
          scaleFactor: opts.scaleFactor,
          restoreToken: undefined,
        });
      } catch (retryError) {
        throw toCaptureError(retryError);
      }
    }
  }

  return {
    async captureActiveMonitor(
      opts: CaptureRequestOptions,
    ): Promise<CaptureFrame> {
      if (!Number.isFinite(opts.scaleFactor) || opts.scaleFactor <= 0) {
        throw new CaptureError(
          "failed",
          "scaleFactor must be a positive finite number",
        );
      }

      if (
        deps.environment.sessionType === "wayland" &&
        deps.environment.portals.screenshot
      ) {
        try {
          const portalResult = await portalScreenshot({
            timeoutMs: deps.portalTimeoutMs,
          });
          return finalizeFrame(portalResult, opts.scaleFactor);
        } catch {
          // Portal declined silent interactive:false capture or is unavailable;
          // fall back to on-demand Electron desktopCapturer.
        }
      }

      const raw = await captureViaElectronWithTokenRetry(opts);
      return finalizeFrame(raw, opts.scaleFactor);
    },
  };
}

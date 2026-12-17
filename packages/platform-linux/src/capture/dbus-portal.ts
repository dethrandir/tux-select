import {
  buildDbusMethodCall,
  DbusSessionClient,
  DbusWriter,
  parseDbusMessage,
  parseDbusSessionAddress,
  PORTAL_REQUEST_IFACE,
  randomHandleToken,
  type ParsedDbusMessage,
} from "../dbus/session-client.js";
import { CaptureError } from "./types.js";

const PORTAL_SCREENSHOT_IFACE = "org.freedesktop.portal.Screenshot";
const DEFAULT_TIMEOUT_MS = 10_000;

export {
  buildDbusMethodCall,
  parseDbusMessage,
  parseDbusSessionAddress,
  type ParsedDbusMessage,
};

export interface DbusScreenshotOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  parentWindow?: string;
  interactive?: boolean;
  modal?: boolean;
}

export interface DbusScreenshotResult {
  responseCode: number;
  uri?: string;
}

function encodeScreenshotArgs(opts: {
  parentWindow: string;
  handleToken: string;
  interactive: boolean;
  modal: boolean;
}): Buffer {
  const w = new DbusWriter();
  w.writeString(opts.parentWindow);
  w.writeStringVariantDict({
    handle_token: opts.handleToken,
    interactive: opts.interactive,
    modal: opts.modal,
  });
  return w.toBuffer();
}

/**
 * Calls `org.freedesktop.portal.Screenshot.Screenshot` over a single persistent
 * D-Bus session socket so the unicast `org.freedesktop.portal.Request::Response`
 * signal is delivered directly back to this caller.
 */
export async function callScreenshotPortalViaDbus(
  options: DbusScreenshotOptions = {},
): Promise<DbusScreenshotResult> {
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const handleToken = randomHandleToken("tuxselect");

  let client: DbusSessionClient | null = null;
  try {
    client = await DbusSessionClient.connect({ env, timeoutMs });
    const expectedPath = client.expectedPortalRequestPath(handleToken);
    await client.addMatch(
      `type='signal',interface='${PORTAL_REQUEST_IFACE}',member='Response',path='${expectedPath}'`,
      timeoutMs,
    );
    const response = await client.callPortalRequest({
      interfaceName: PORTAL_SCREENSHOT_IFACE,
      member: "Screenshot",
      signature: "sa{sv}",
      body: encodeScreenshotArgs({
        parentWindow: options.parentWindow ?? "",
        handleToken,
        interactive: options.interactive ?? false,
        modal: options.modal ?? false,
      }),
      handleToken,
      timeoutMs,
    });
    const uri =
      typeof response.results.uri === "string"
        ? response.results.uri
        : undefined;
    return {
      responseCode: response.responseCode,
      ...(uri ? { uri } : {}),
    };
  } catch (err) {
    throw err instanceof CaptureError
      ? err
      : new CaptureError(
          "failed",
          err instanceof Error ? err.message : String(err),
          err instanceof Error ? { cause: err } : undefined,
        );
  } finally {
    client?.close();
  }
}

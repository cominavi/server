import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { CirclemsTokenError } from "../../../lib/server/circlems-oauth";
import { finishCirclemsOAuthCallback } from "../../../lib/server/circlems-oauth-flow";
import { AuthenticationError } from "../../../lib/server/cominavi-auth";
import { ServiceError } from "../../../lib/server/service-error";

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  if (!code || !state) {
    return callbackRedirect(false);
  }
  try {
    const completionCode = await finishCirclemsOAuthCallback(env, state, code);
    return callbackRedirect(true, completionCode);
  } catch (error) {
    // The app shows only "failed". The message stays out of the log: it can
    // quote a statement with its parameters.
    console.warn({
      event: "circlems_callback_failed",
      errorType: error instanceof Error ? error.name : typeof error,
      code:
        error instanceof ServiceError ||
        error instanceof AuthenticationError ||
        error instanceof CirclemsTokenError
          ? error.code
          : null,
      status: error instanceof CirclemsTokenError ? error.status : null,
    });
    return callbackRedirect(false);
  }
};

function callbackRedirect(
  succeeded: boolean,
  completionCode?: string,
): Response {
  const target = new URL("cominavi://oauth/circlems/landing");
  target.searchParams.set("status", succeeded ? "succeeded" : "failed");
  if (succeeded && completionCode) {
    target.searchParams.set("completionCode", completionCode);
  } else {
    target.searchParams.set("error", "authorization_failed");
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: target.toString(),
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

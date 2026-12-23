/** The part of the Workers Rate Limiting binding that the server uses. */
export interface RateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Asks the limiter whether a caller may proceed.
 *
 * The limiter sheds abusive volume; it protects no secret (an invitation
 * token has 72 random bits, sign-in has its own proofs). A limiter outage
 * must therefore not stop people from signing in or joining a plan: when
 * `limit()` throws, the request is admitted and one log line records it.
 *
 * A binding that is absent (`undefined`) is treated the same way.
 *
 * @param scope Names the entry point in the log line. The key (an IP address
 *   or a user ID) is never logged: it is also removed from the error text,
 *   because an error can quote its input.
 */
export async function allowedByRateLimiter(
  limiter: RateLimiterBinding,
  key: string,
  scope: string,
): Promise<boolean> {
  try {
    return (await limiter.limit({ key })).success;
  } catch (error) {
    console.error({
      event: "rate_limiter_unavailable",
      scope,
      errorType: error instanceof Error ? error.name : typeof error,
      message: (error instanceof Error ? error.message : String(error))
        .replaceAll(key, "[key]")
        .slice(0, 200),
    });
    return true;
  }
}

/**
 * The limiter key of a caller that has not signed in: the client address.
 *
 * Many people can share one IPv4 address (carrier NAT, a hotspot, hotel
 * Wi-Fi), so the limit on this key must fit a whole group. A signed-in
 * caller is limited by {@link userRateLimitKey} instead.
 */
export function clientRateLimitKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}

/** The limiter key of a signed-in caller. No address text starts with "u:". */
export function userRateLimitKey(userID: number): string {
  return `u:${userID}`;
}

export interface TwitterFollowingUser {
  id: string;
  userName: string;
  name: string;
  url: string;
  profilePicture?: string;
}

export interface TwitterFollowingProgress {
  page: number;
  fetchedCount: number;
  maximumCount: 5_000;
  followings: TwitterFollowingUser[];
}

interface TweetAPIPage {
  data: unknown[];
  pagination: { nextCursor: string | null };
}

interface TweetAPIProfile {
  id: string;
  isProtected: boolean;
  followingCount: number | null;
}

export class TwitterFollowingError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const maximumTwitterFollowings = 5_000;

const tweetAPIBaseURL = "https://api.tweetapi.com";
const twitterFollowingPageSize = 200;
export const maximumTwitterFollowingPages =
  maximumTwitterFollowings / twitterFollowingPageSize;
const twitterFollowingTimeoutMilliseconds = 10 * 60 * 1_000;
const twitterFollowingLimitMessage =
  "This X account follows more than 5,000 people. ComiNavi can import up to 5,000 accounts.";

export function normalizeTwitterUserName(value: string): string | null {
  const normalized = value.trim().replace(/^@/, "");
  return /^[A-Za-z0-9_]{1,15}$/.test(normalized)
    ? normalized.toLowerCase()
    : null;
}

export async function fetchTwitterFollowings(
  userName: string,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<TwitterFollowingUser[]> {
  const stream = streamTwitterFollowings(userName, apiKey, fetcher);
  while (true) {
    const result = await stream.next();
    if (result.done) return result.value;
  }
}

export async function* streamTwitterFollowings(
  userName: string,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): AsyncGenerator<TwitterFollowingProgress, TwitterFollowingUser[]> {
  const normalizedUserName = normalizeTwitterUserName(userName);
  if (!normalizedUserName) {
    throw new TwitterFollowingError(
      "invalid_twitter_username",
      "Enter a valid X username.",
    );
  }
  if (!apiKey) {
    throw new TwitterFollowingError(
      "twitter_api_unavailable",
      "Twitter importing is not configured.",
    );
  }

  const profile = await fetchProfile(normalizedUserName, apiKey, fetcher);
  if (profile.isProtected) {
    throw new TwitterFollowingError(
      "twitter_account_protected",
      "This X account is private. Its followings cannot be imported.",
    );
  }
  // Each page costs one unit. The lookup already tells when the list is too
  // long, so no page is bought for it.
  if ((profile.followingCount ?? 0) > maximumTwitterFollowings) {
    throw twitterFollowingLimitError();
  }

  const usersByID = new Map<string, TwitterFollowingUser>();
  const seenCursors = new Set<string>();
  let cursor: string | null = null;

  for (
    let pageNumber = 0;
    pageNumber < maximumTwitterFollowingPages;
    pageNumber += 1
  ) {
    const url = new URL("/tw-v2/user/following-list", tweetAPIBaseURL);
    url.searchParams.set("userId", profile.id);
    url.searchParams.set("count", String(twitterFollowingPageSize));
    if (cursor) url.searchParams.set("cursor", cursor);

    const body = await requestTweetAPI(url, apiKey, fetcher);
    if (!isTweetAPIPage(body)) throw rejectedRequestError();
    const nextCursor: string | null = body.pagination.nextCursor || null;

    if (pageNumber === maximumTwitterFollowingPages - 1 && nextCursor) {
      throw twitterFollowingLimitError();
    }

    const addedFollowings: TwitterFollowingUser[] = [];
    for (const rawUser of body.data) {
      const user = parseFollowingUser(rawUser);
      if (user && !usersByID.has(user.id)) {
        usersByID.set(user.id, user);
        addedFollowings.push(user);
        if (usersByID.size > maximumTwitterFollowings) {
          throw twitterFollowingLimitError();
        }
      }
    }

    yield {
      page: pageNumber + 1,
      fetchedCount: usersByID.size,
      maximumCount: maximumTwitterFollowings,
      followings: addedFollowings,
    };

    if (!nextCursor || body.data.length === 0) {
      // X can count accounts that the list leaves out, so the numbers need
      // not agree. A much shorter list is a failed import, which must not
      // replace the last good snapshot.
      if (usersByID.size * 2 < (profile.followingCount ?? 0)) {
        throw rejectedRequestError("TweetAPI returned an incomplete list.");
      }
      return Array.from(usersByID.values());
    }
    if (seenCursors.has(nextCursor)) {
      throw new TwitterFollowingError(
        "twitter_api_pagination_error",
        "TweetAPI returned a repeated pagination cursor.",
      );
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  throw twitterFollowingLimitError();
}

async function fetchProfile(
  userName: string,
  apiKey: string,
  fetcher: typeof fetch,
): Promise<TweetAPIProfile> {
  const url = new URL("/tw-v2/user/by-username", tweetAPIBaseURL);
  url.searchParams.set("username", userName);
  const body = await requestTweetAPI(url, apiKey, fetcher, (status, message) =>
    status === 404 && message === "User not found"
      ? new TwitterFollowingError(
          "twitter_user_not_found",
          "This X account does not exist.",
        )
      : null,
  );
  const profile = isObject(body) ? body.data : null;
  if (!isObject(profile) || typeof profile.id !== "string" || !profile.id) {
    throw rejectedRequestError();
  }
  return {
    id: profile.id,
    isProtected: profile.isProtected === true,
    followingCount:
      typeof profile.followingCount === "number"
        ? profile.followingCount
        : null,
  };
}

async function requestTweetAPI(
  url: URL,
  apiKey: string,
  fetcher: typeof fetch,
  accountError?: (
    status: number,
    message: string | undefined,
  ) => TwitterFollowingError | null,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { Accept: "application/json", "X-API-Key": apiKey },
      signal: AbortSignal.timeout(twitterFollowingTimeoutMilliseconds),
    });
  } catch {
    throw new TwitterFollowingError(
      "twitter_api_unavailable",
      "TweetAPI is temporarily unavailable.",
    );
  }

  const body = await readJSON(response);
  if (response.ok) return body;
  const message =
    isObject(body) && typeof body.message === "string"
      ? body.message
      : undefined;
  throw (
    accountError?.(response.status, message) ?? rejectedRequestError(message)
  );
}

function rejectedRequestError(message?: string): TwitterFollowingError {
  return new TwitterFollowingError(
    "twitter_api_error",
    message || "TweetAPI rejected the followings request.",
  );
}

function twitterFollowingLimitError(): TwitterFollowingError {
  return new TwitterFollowingError(
    "twitter_following_limit_exceeded",
    twitterFollowingLimitMessage,
  );
}

function parseFollowingUser(value: unknown): TwitterFollowingUser | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.username !== "string"
  ) {
    return null;
  }
  const normalizedUserName = normalizeTwitterUserName(value.username);
  if (!value.id || !normalizedUserName) return null;

  const profilePicture =
    typeof value.avatar === "string" && value.avatar.startsWith("https://")
      ? value.avatar
      : undefined;
  return {
    id: value.id,
    userName: normalizedUserName,
    name: typeof value.name === "string" ? value.name : normalizedUserName,
    url: `https://x.com/${normalizedUserName}`,
    ...(profilePicture ? { profilePicture } : {}),
  };
}

function isTweetAPIPage(value: unknown): value is TweetAPIPage {
  return (
    isObject(value) &&
    Array.isArray(value.data) &&
    isObject(value.pagination) &&
    (value.pagination.nextCursor === null ||
      typeof value.pagination.nextCursor === "string")
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function readJSON(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

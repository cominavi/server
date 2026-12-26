interface FollowingFixture {
  id: string;
  username: string;
  name?: string;
  avatar?: string;
}

/** A page of the TweetAPI following list. */
export function followingPage(
  users: FollowingFixture[],
  nextCursor: string | null = null,
): Response {
  return Response.json({
    data: users,
    pagination: { nextCursor, prevCursor: null },
  });
}

/** Answers the profile lookup and gives each following-list request to
 * `followings`. */
export function tweetAPIFetcher(
  followings: typeof fetch,
  profile: Record<string, unknown> = {},
): typeof fetch {
  return async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname !== "/tw-v2/user/by-username") {
      return followings(input, init);
    }
    return Response.json({
      data: {
        id: "42",
        username: url.searchParams.get("username"),
        isProtected: false,
        followingCount: 1,
        ...profile,
      },
    });
  };
}

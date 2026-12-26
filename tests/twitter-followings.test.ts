import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchTwitterFollowings,
  normalizeTwitterUserName,
  streamTwitterFollowings,
  TwitterFollowingError,
} from "../src/lib/server/twitter-followings";
import { followingPage, tweetAPIFetcher } from "./tweetapi-fixture";

test("normalizes X usernames without accepting profile URLs", () => {
  assert.equal(normalizeTwitterUserName(" @Comi_Navi "), "comi_navi");
  assert.equal(normalizeTwitterUserName("https://x.com/cominavi"), null);
  assert.equal(normalizeTwitterUserName("too-long-for-x-users"), null);
});

test("paginates followings by user ID and deduplicates stable user IDs", async () => {
  const pages: Record<string, string>[] = [];
  const fetcher = tweetAPIFetcher(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://api.tweetapi.com");
    assert.equal(url.pathname, "/tw-v2/user/following-list");
    assert.equal(request.headers.get("X-API-Key"), "api-key");
    pages.push(Object.fromEntries(url.searchParams));
    return url.searchParams.has("cursor")
      ? followingPage([
          { id: "1", username: "circle_a", name: "Duplicate" },
          {
            id: "2",
            username: "circle_b",
            avatar: "https://pbs.twimg.com/b.jpg",
          },
        ])
      : followingPage(
          [{ id: "1", username: "Circle_A", name: "Circle A" }],
          "next",
        );
  });

  const users = await fetchTwitterFollowings("Owner", "api-key", fetcher);
  assert.deepEqual(pages, [
    { userId: "42", count: "200" },
    { userId: "42", count: "200", cursor: "next" },
  ]);
  assert.deepEqual(users, [
    {
      id: "1",
      userName: "circle_a",
      name: "Circle A",
      url: "https://x.com/circle_a",
    },
    {
      id: "2",
      userName: "circle_b",
      name: "circle_b",
      url: "https://x.com/circle_b",
      profilePicture: "https://pbs.twimg.com/b.jpg",
    },
  ]);
});

test("streams each fetched page with cumulative and delta counts", async () => {
  const stream = streamTwitterFollowings(
    "owner",
    "api-key",
    tweetAPIFetcher(async (input, init) =>
      new URL(new Request(input, init).url).searchParams.has("cursor")
        ? followingPage([
            { id: "1", username: "circle_a" },
            { id: "2", username: "circle_b" },
          ])
        : followingPage([{ id: "1", username: "circle_a" }], "next"),
    ),
  );

  const first = await stream.next();
  const second = await stream.next();
  const completed = await stream.next();

  assert.deepEqual(first, {
    done: false,
    value: {
      page: 1,
      fetchedCount: 1,
      maximumCount: 5_000,
      followings: [
        {
          id: "1",
          userName: "circle_a",
          name: "circle_a",
          url: "https://x.com/circle_a",
        },
      ],
    },
  });
  assert.equal(second.done, false);
  if (!second.done) {
    assert.equal(second.value.page, 2);
    assert.equal(second.value.fetchedCount, 2);
    assert.deepEqual(
      second.value.followings.map((user) => user.id),
      ["2"],
    );
  }
  assert.equal(completed.done, true);
  if (completed.done) {
    assert.deepEqual(
      completed.value.map((user) => user.id),
      ["1", "2"],
    );
  }
});

test("buys no page for a private, unknown, or oversized account", async () => {
  let pages = 0;
  const followings: typeof fetch = async () => {
    pages += 1;
    return followingPage([]);
  };
  const cases: [typeof fetch, string][] = [
    [
      tweetAPIFetcher(followings, { isProtected: true }),
      "twitter_account_protected",
    ],
    [
      tweetAPIFetcher(followings, { followingCount: 5_001 }),
      "twitter_following_limit_exceeded",
    ],
    [
      async () =>
        Response.json(
          { statusCode: 404, message: "User not found" },
          { status: 404 },
        ),
      "twitter_user_not_found",
    ],
  ];
  for (const [fetcher, code] of cases) {
    await assert.rejects(
      fetchTwitterFollowings("owner", "api-key", fetcher),
      (error: unknown) =>
        error instanceof TwitterFollowingError && error.code === code,
    );
  }
  assert.equal(pages, 0);
});

test("fails closed on provider errors and malformed pages", async () => {
  const responses = [
    () =>
      Response.json(
        { statusCode: 429, message: "Allowance used up" },
        { status: 429 },
      ),
    () =>
      Response.json({ statusCode: 404, message: "Not Found" }, { status: 404 }),
    () => Response.json({ data: [] }),
    () => new Response("not JSON"),
  ];
  for (const response of responses) {
    await assert.rejects(
      fetchTwitterFollowings(
        "owner",
        "api-key",
        tweetAPIFetcher(async () => response()),
      ),
      (error: unknown) =>
        error instanceof TwitterFollowingError &&
        error.code === "twitter_api_error",
    );
  }
});

test("refuses a list much shorter than the profile says", async () => {
  const two = [
    { id: "1", username: "circle_a" },
    { id: "2", username: "circle_b" },
  ];
  const fetchWith = (followingCount: number, users: typeof two) =>
    fetchTwitterFollowings(
      "owner",
      "api-key",
      tweetAPIFetcher(async () => followingPage(users), { followingCount }),
    );
  for (const [count, users] of [
    [1, []],
    [5, two],
  ] as const) {
    await assert.rejects(
      fetchWith(count, [...users]),
      (error: unknown) =>
        error instanceof TwitterFollowingError &&
        error.code === "twitter_api_error",
    );
  }
  assert.equal((await fetchWith(4, two)).length, 2);
  assert.equal((await fetchWith(0, [])).length, 0);
});

test("ends the list at an empty page that has a cursor", async () => {
  let pages = 0;
  const users = await fetchTwitterFollowings(
    "owner",
    "api-key",
    tweetAPIFetcher(async () => {
      pages += 1;
      return followingPage(
        pages === 1 ? [{ id: "1", username: "circle_a" }] : [],
        String(pages),
      );
    }),
  );
  assert.equal(users.length, 1);
  assert.equal(pages, 2);
});

test("fails closed when TweetAPI repeats a cursor", async () => {
  await assert.rejects(
    fetchTwitterFollowings(
      "owner",
      "api-key",
      tweetAPIFetcher(async () =>
        followingPage([{ id: "1", username: "circle_a" }], "same"),
      ),
    ),
    (error: unknown) =>
      error instanceof TwitterFollowingError &&
      error.code === "twitter_api_pagination_error",
  );
});

test("stops after page 25 when TweetAPI reports another following page", async () => {
  let requests = 0;
  const fetcher = tweetAPIFetcher(async () => {
    requests += 1;
    return followingPage(
      Array.from({ length: 200 }, (_, index) => ({
        id: String((requests - 1) * 200 + index),
        username: `circle_${(requests - 1) * 200 + index}`,
      })),
      String(requests),
    );
  });

  await assert.rejects(
    fetchTwitterFollowings("owner", "api-key", fetcher),
    (error: unknown) =>
      error instanceof TwitterFollowingError &&
      error.code === "twitter_following_limit_exceeded" &&
      error.message ===
        "This X account follows more than 5,000 people. ComiNavi can import up to 5,000 accounts.",
  );
  assert.equal(requests, 25);
});

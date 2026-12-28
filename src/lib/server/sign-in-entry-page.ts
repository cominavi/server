import { brand } from "../../components/pages/brand";
import { issueAppleEntryGrant, validateAppleNonce } from "./apple-entry-grants";
import {
  issueGoogleEntryGrant,
  validateGoogleNonce,
} from "./google-entry-grants";
import {
  allowedByRateLimiter,
  clientRateLimitKey,
  type RateLimiterBinding,
} from "./rate-limit";
import {
  findRedeemableInvite,
  type AllowlistProvider,
} from "./sign-in-allowlist";

// The hidden Google/Apple entry page. The app opens it in an ephemeral
// ASWebAuthenticationSession with a nonce. The page asks for an optional
// invite code, then returns a nonce-bound entry grant to the app. An
// allowlisted person leaves the code empty; the backend decides at sign-in.

const providers = {
  google: {
    name: "Google",
    validateNonce: validateGoogleNonce,
    issue: issueGoogleEntryGrant,
  },
  apple: {
    name: "Apple",
    validateNonce: validateAppleNonce,
    issue: issueAppleEntryGrant,
  },
} as const;

export interface EntryPageBindings {
  COMINAVI_DB: D1Database;
  COMINAVI_INVITE_RATE_LIMITER: RateLimiterBinding;
}

export async function handleEntryPageGET(
  provider: AllowlistProvider,
  request: Request,
  env: EntryPageBindings,
): Promise<Response> {
  try {
    if (!(await allowedByRateLimit(request, env))) return redirect("/");
    const nonce = providers[provider].validateNonce(
      new URL(request.url).searchParams.get("nonce"),
    );
    return entryForm(provider, nonce, false);
  } catch {
    return redirect("/");
  }
}

export async function handleEntryPagePOST(
  provider: AllowlistProvider,
  request: Request,
  env: EntryPageBindings,
): Promise<Response> {
  try {
    if (!(await allowedByRateLimit(request, env))) return redirect("/");
    const form = await request.formData();
    const nonce = providers[provider].validateNonce(form.get("nonce"));
    const typed = form.get("inviteCode");
    const code = typeof typed === "string" ? typed.trim() : "";
    const now = Date.now();
    let entryID: string | null = null;
    if (code) {
      entryID = await findRedeemableInvite(
        env.COMINAVI_DB,
        code,
        Math.floor(now / 1_000),
      );
      if (!entryID) return entryForm(provider, nonce, true);
    }
    const grant = await providers[provider].issue(
      env.COMINAVI_DB,
      nonce,
      now,
      entryID,
    );
    const callback = new URL(`cominavi://auth/${provider}/grant`);
    callback.searchParams.set("entryGrant", grant.entryGrant);
    callback.searchParams.set("expiresAt", grant.expiresAt);
    callback.searchParams.set("nonce", nonce);
    return redirect(callback.toString());
  } catch {
    return redirect("/");
  }
}

async function allowedByRateLimit(
  request: Request,
  env: EntryPageBindings,
): Promise<boolean> {
  return allowedByRateLimiter(
    env.COMINAVI_INVITE_RATE_LIMITER,
    clientRateLimitKey(request),
    "sign_in_entry_page",
  );
}

const securityHeaders = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, ...securityHeaders },
  });
}

export function entryForm(
  provider: AllowlistProvider,
  nonce: string,
  rejected: boolean,
): Response {
  const name = providers[provider].name;
  // `nonce` passed validateNonce, so it is [A-Za-z0-9_-] only.
  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ComiNavi ${name} sign-in</title>
<style>
:root {
  color-scheme: light dark;
  --accent: #a3d21b;
  --ink: #161815;
  --muted: #5a6057;
  --page: #fff;
  --error: #b12832;
}
@media (prefers-color-scheme: dark) {
  :root { --ink: #f1f4ec; --muted: #a9b1a3; --page: #161815; --error: #ff959d; }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--page);
  color: var(--ink);
  font: 1rem/1.6 "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif;
  overflow-wrap: anywhere;
  line-break: strict;
}
[lang=en] { font-family: ui-rounded, system-ui, sans-serif; }
[lang=zh-Hans] { font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
header { background: var(--accent); color: #253200; }
header > div, main { max-width: 36rem; margin-inline: auto; padding: 1.75rem min(5vw, 2rem); }
header > div { padding-top: 0.85rem; }
.brand { display: flex; align-items: center; gap: 0.6rem; font-weight: 700; }
.brand svg { width: 2.5rem; height: 2.34rem; }
h1 { font-size: clamp(1.75rem, 1rem + 4vw, 3rem); font-weight: 800; letter-spacing: -0.035em; line-height: 1.3; word-break: keep-all; margin: 1.5rem 0 0.75rem; }
h1 span { text-decoration: underline #fff 0.17em; text-decoration-skip-ink: none; text-underline-offset: 0.06em; }
p { margin: 0 0 0.65rem; color: var(--muted); font-size: 0.9rem; }
label { display: block; margin: 1.5rem 0 0.5rem; font-weight: 700; }
input[type=text] { width: 100%; padding: 0.85rem; font: 1rem ui-monospace, monospace; border: 1px solid var(--muted); border-radius: 0.75rem; background: var(--page); color: var(--ink); }
button { width: 100%; margin-top: 1rem; padding: 0.95rem; font: inherit; font-weight: 700; color: #253200; background: var(--accent); border: 0; border-radius: 99rem; cursor: pointer; }
button:hover { background: #b6e535; }
:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
.error { margin: 0.75rem 0 0; color: var(--error); font-weight: 700; }
</style>
</head>
<body>
<header>
  <div>
    <div class="brand">
      <svg aria-hidden="true" viewBox="${brand.viewBox}">
        <path d="${brand.kana}" fill="none" stroke="currentColor" stroke-width="16"/>
        <path d="${brand.navi}" fill="currentColor" fill-rule="evenodd"/>
      </svg>
      コミナビ
    </div>
    <h1><span>${name}</span> で<wbr>サインイン</h1>
    <strong lang="en">Sign in with ${name}</strong>
  </div>
</header>
<main>
<p>${name} サインインは招待された方のみ利用できます。招待コードをお持ちの場合は入力してください。登録済みの方は空欄のまま続けてください。</p>
<p lang="en">${name} sign-in is for invited people only. Enter your invite code if you have one. If you are already on the list, leave it empty.</p>
<p lang="zh-Hans">${name} 登录仅限受邀用户。如有邀请码请输入。已在名单中的用户请留空继续。</p>
<form method="post">
<input type="hidden" name="nonce" value="${nonce}">
<label for="inviteCode">招待コード / <span lang="en">Invite code</span> / <span lang="zh-Hans">邀请码</span></label>
<input type="text" id="inviteCode" name="inviteCode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" maxlength="64"${rejected ? ' aria-invalid="true" aria-describedby="error"' : ""}>
${rejected ? `<p id="error" class="error" role="alert">招待コードが無効か、すでに使用されています。<br><span lang="en">This invite code is invalid or already used.</span><br><span lang="zh-Hans">邀请码无效或已被使用。</span></p>` : ""}
<button type="submit">続ける / <span lang="en">Continue</span> / <span lang="zh-Hans">继续</span></button>
</form>
</main>
</body>
</html>`;
  return new Response(html, {
    status: rejected ? 400 : 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      ...securityHeaders,
    },
  });
}

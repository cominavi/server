import React from "react";
import type { previewInvitation } from "../../lib/server/shared-plans";
import LanguageSwitch from "./LanguageSwitch";
import { Rich } from "./RichText";
import {
  Heading,
  Icon,
  PlanScreens,
  ReadySteps,
  SiteFooter,
  SiteHeader,
} from "./SiteParts";
import { siteCopy } from "./site-copy";
import { homePath, type SiteLocale } from "./site-locale";

type Invitation = Awaited<ReturnType<typeof previewInvitation>>;

function InviteDetails({
  locale,
  invitation,
}: {
  locale: SiteLocale;
  invitation: Invitation;
}) {
  const { invite } = siteCopy[locale];
  const { inviter, expiresAt, comiketNo } = invitation;
  const expiration = new Intl.DateTimeFormat(invite.dateLocale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Tokyo",
  }).format(new Date(expiresAt));
  return (
    <section className="invite-context" aria-label={invite.detailsLabel}>
      <div className="invite-person">
        <div className="invite-avatar" aria-hidden="true">
          {Array.from(inviter.displayName.trim())[0] ?? "C"}
          {inviter.avatarURL ? (
            <img src={inviter.avatarURL} alt="" width={48} height={48} />
          ) : null}
        </div>
        <div>
          <p>{invite.invitedBy}</p>
          <strong dir="auto">{inviter.displayName}</strong>
        </div>
      </div>
      <dl className="invite-facts">
        <div>
          <dt>
            <Icon name="calendar-days" />
            {invite.eventLabel}
          </dt>
          <dd>{invite.eventName(comiketNo)}</dd>
        </div>
        <div>
          <dt>
            <Icon name="clock" />
            {invite.expiresLabel}
          </dt>
          <dd>
            <time dateTime={expiresAt}>{invite.japanTime(expiration)}</time>
          </dd>
        </div>
      </dl>
    </section>
  );
}

export default function InvitePage({
  locale,
  invitation,
  isUnchecked,
  fallbackURL,
  appStoreURL,
}: {
  locale: SiteLocale;
  invitation: Invitation | null;
  isUnchecked: boolean;
  fallbackURL: string | null;
  appStoreURL: string;
}) {
  const { invite, ready, languageLabel } = siteCopy[locale];
  const problem = isUnchecked ? invite.unchecked : invite.unavailable;
  const unavailable = !invitation && !isUnchecked;
  const isC109 = invitation?.comiketNo === 109;
  const action = (
    <span className="invite-title__action">{invite.joinAction}</span>
  );
  return (
    <main className="home invite">
      <section className="home-hero invite-hero" aria-labelledby="invite-title">
        <SiteHeader locale={locale}>
          <nav aria-label={invite.homeLabel}>
            <a
              className="home-nav__ready"
              href={`${homePath(locale)}#features`}
            >
              {invite.about}
            </a>
            <LanguageSwitch
              current={locale}
              label={languageLabel}
              mode="preference"
            />
          </nav>
        </SiteHeader>

        <div className="invite-stage">
          <div className="invite-copy">
            {invitation ? (
              <>
                <p className="home-hero__badge">
                  <Icon name="users" />
                  {invite.orientation}
                </p>
                <h1 id="invite-title" className="invite-title">
                  {invite.joinActionPosition === "before" ? (
                    <>{action} </>
                  ) : null}
                  <bdi className="home-mark">{invitation.planName}</bdi>
                  {invite.joinActionPosition === "after" ? (
                    <> {action}</>
                  ) : null}
                </h1>
                <p className="invite-lead">
                  <Heading>{invite.lead}</Heading>
                </p>
                <InviteDetails locale={locale} invitation={invitation} />
              </>
            ) : (
              <>
                <p className="home-hero__badge" role="status">
                  <Icon name="triangle-alert" />
                  {problem.status}
                </p>
                <h1 id="invite-title">
                  <Heading>{problem.title}</Heading>
                </h1>
                <p className="invite-lead">
                  <Heading>{problem.lead}</Heading>
                </p>
              </>
            )}

            <div className="invite-actions">
              {unavailable ? (
                <a className="home-action" href={homePath(locale)}>
                  {invite.unavailable.aboutAction}
                  <Icon name="arrow-right" />
                </a>
              ) : null}
              {fallbackURL ? (
                <a
                  className={unavailable ? "invite-link" : "home-action"}
                  href={fallbackURL}
                >
                  <Icon name="smartphone" />
                  {invite.open}
                </a>
              ) : null}
              <a className="invite-link" href={appStoreURL}>
                {invite.store}
                <Icon name="external-link" />
              </a>
            </div>
            {invitation ? (
              <p className="invite-privacy">
                <Icon name="shield-check" />
                <span className="cjk-phrase">
                  <Rich>{invite.privacy}</Rich>
                </span>
              </p>
            ) : null}
          </div>
          <figure className="invite-example">
            <PlanScreens locale={locale} />
            <figcaption>
              <Icon name="users" />
              {invite.example}
            </figcaption>
          </figure>
        </div>
      </section>

      {invitation ? (
        <section
          className="home-ready invite-ready"
          aria-labelledby="invite-ready-title"
        >
          <header>
            <h2 id="invite-ready-title">{ready.shortTitle}</h2>
            {isC109 ? (
              <p>
                <Rich>{ready.shortEvent}</Rich>
              </p>
            ) : null}
          </header>
          <ReadySteps locale={locale} isC109={isC109} />
        </section>
      ) : null}
      <SiteFooter locale={locale} linkHome />
    </main>
  );
}

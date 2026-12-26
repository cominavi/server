import React from "react";
import {
  BrandMark,
  Heading,
  Icon,
  type IconName,
  Phone,
  SiteFooter,
  StoreButton,
} from "./SiteParts";
import { siteCopy } from "./site-copy";
import { defaultSiteLocale } from "./site-locale";

// Each statement was checked in the iOS app 1.0.2 (`ProjectAnni/cominavi`).
// Read the app again before you change one.
const steps: Array<{ icon: IconName; title: string; detail: string }> = [
  {
    icon: "download",
    title: "Wi-Fi につないでログインし、カタログをダウンロードする",
    detail:
      "C109 のカタログは 500 MB を超えます。途中で通信が切れても、続きから再開できます。Circle.ms を利用する機能には、コミケWebカタログの有料プラン（Gold会員）のアカウントが必要です。",
  },
  {
    icon: "users",
    title: "共有プランは、作成または参加したあとに一度開いておく",
    detail:
      "共有プランの作成と参加には通信が必要です。通信できる場所で一度開いた共有プランは、通信できないときも見たり書き込んだりできます。",
  },
  {
    icon: "list-checks",
    title: "気になるお品書きの画像を、一度表示しておく",
    detail:
      "表示した画像は端末に残り、通信なしでも見られます。保存量には上限があり、iPhone や iPad の空き容量が少ないと消えることもあります。",
  },
  {
    icon: "check",
    title: "機内モードにして Wi-Fi も切り、試しに開く",
    detail:
      "会場地図、目当てのサークル、共有プランが表示されれば準備完了です。確認できたら、設定を元に戻してください。",
  },
];

const worksOffline = [
  "会場地図と、サークルの配置",
  "サークルの検索と詳細",
  "一度表示したお品書きの画像",
  "一度開いた共有プランの確認と、「買えた」などの記録",
];

const needsConnection = [
  "ログインと、カタログのダウンロード",
  "まだ表示していないお品書きの画像や、新しく追加されたお品書き",
  "会場周辺の地図",
  "共有プランの作成・参加と、仲間が変更した内容の反映",
];

export default function OfflineGuidePage({
  appStoreURL,
  testFlightURL,
}: {
  appStoreURL: string;
  testFlightURL: string;
}) {
  const { home, ready } = siteCopy[defaultSiteLocale];
  return (
    <main className="home guide">
      <section className="guide-hero" id="top">
        <header className="home-nav">
          <a className="home-wordmark" href="/" aria-label="コミナビ ホーム">
            <BrandMark />
            <span>コミナビ</span>
          </a>
        </header>
        <div className="guide-hero__copy">
          <p className="home-hero__badge">非公式アプリ「コミナビ」の使い方</p>
          <h1>
            <Heading>{"通信できない|会場でも、|{{地図は開ける。}}"}</Heading>
          </h1>
          <p>
            コミックマーケットの会場では、混雑で電波がつながりにくいことがあります。コミナビはカタログを
            iPhone や iPad
            に保存するので、出発前に準備しておけば、地図もサークルもそのまま見られます。
          </p>
        </div>
      </section>

      <section className="guide-section guide-steps">
        <h2>
          <Heading>{"出発前に、|{{四つの準備}}"}</Heading>
        </h2>
        {/* Safari takes a list without markers for plain text; the role keeps it. */}
        <ol role="list">
          {steps.map((step) => (
            <li className="ready-step" key={step.title}>
              <Icon name={step.icon} />
              <div>
                <h3>{step.title}</h3>
                <p>{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="guide-section guide-compare">
        <h2>
          <Heading>{"通信なしで、|{{どこまで使える？}}"}</Heading>
        </h2>
        <div>
          <h3>通信なしで使える</h3>
          <ul role="list">
            {worksOffline.map((item) => (
              <li key={item}>
                <Icon name="check" />
                {item}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3>通信が必要</h3>
          <ul role="list">
            {needsConnection.map((item) => (
              <li key={item}>
                <Icon name="globe" />
                {item}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="home-feature home-feature--shared guide-plan">
        <div className="home-feature__copy">
          <h2>
            <Heading>{"「買えた」は、|{{つながったら|届く。}}"}</Heading>
          </h2>
          <p>
            通信できない間に共有プランへ書き込んだ内容は、端末に保存されます。プラン名の下に「オフライン・1件の変更はオンラインになると共有」と表示されます。電波がつながる場所でその共有プランを開くと、変更が仲間に届きます。変更した項目の時計マークが消えるまで、共有プランを開いたままにしてください。
          </p>
          <p>
            届くまで、仲間の画面は変わりません。同じ本を二人で買わないように、誰が何を買うかは先に決めておくと安心です。
          </p>
        </div>
        <div className="home-feature__phones">
          <Phone
            name="plan-detail"
            alt="共有プランの画面。欲しいものごとに、買う人と買えたかどうかが並ぶ"
            className="phone--detail"
            height={1380}
          />
        </div>
      </section>

      <section className="guide-section guide-caution">
        <h2>
          <Heading>{"会場では、|{{ログアウトしない。}}"}</Heading>
        </h2>
        <p>
          ログアウトすると、端末に保存したカタログも、まだ届いていない共有プランの変更も消えます。同じアカウントでログインしているほかの端末もログアウトされます。もう一度使うには、再ログインとカタログの再ダウンロードに通信が必要です。
        </p>
        <p className="home-ready__notice">
          {ready.notice}{" "}
          <a href={ready.official.href} rel="noopener">
            {ready.official.label}
            <Icon name="external-link" />
          </a>
        </p>
      </section>

      <section className="home-closing">
        <h2>
          <Heading>{"準備は、|[[家の Wi-Fi で。]]"}</Heading>
        </h2>
        <StoreButton href={appStoreURL} copy={home.hero} />
        <a className="guide-home" href="/">
          コミナビでできることを見る
        </a>
      </section>

      <SiteFooter locale={defaultSiteLocale} testFlightURL={testFlightURL} />
    </main>
  );
}

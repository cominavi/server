import type { SiteCopy } from "./types";

export const ja: SiteCopy = {
  languageLabel: "言語",

  home: {
    documentTitle:
      "コミケの会場地図・サークルチェック・お品書き｜非公式アプリ コミナビ",
    documentDescription:
      "C109（12月29日〜31日）対応の非公式アプリ「コミナビ」。コミケの会場地図、サークルチェック、お品書き、友達と共有する買い物リストを、iPhone と iPad で。無料。カタログを保存しておけば、東京ビッグサイトの会場地図は通信なしで開けます。",
    nav: {
      homeLabel: "コミナビ ホーム",
      navigationLabel: "ページ内ナビゲーション",
      ready: "C109の準備",
    },
    hero: {
      badge: "C109対応・無料",
      title: "コミケ|会場を、|{{迷わず}}|まわる。",
      subtitle:
        "コミックマーケット|（コミケ）|参加者のための|[[非公式アプリ|「コミナビ」]]",
      storeAction: "App Store で入手",
      storeNote: "無料・iPhone / iPad",
    },
    demo: {
      label: "コミナビの画面を紹介する15秒の動画（音声なし）",
      posterAlt:
        "コミナビの会場地図。机が一つずつ並び、プランとお気に入りのサークルに色が付いた画面",
      pause: "動画を止める",
      play: "動画を再生",
      map: "地図",
      search: "検索",
      menu: "お品書き",
      shared: "共有プラン",
    },
    map: {
      title: "机ひとつ|まで、|{{地図}}で|見える。",
      text: "C109の全ホールを、どこまで拡大してもくっきり。",
      plan: "プラン",
      favorite: "お気に入り",
      credit:
        "© OpenStreetMap contributors　色は表示例。アプリの画面は開発用データ",
      hallAlt:
        "東京ビッグサイトのホール内の机を一つずつ描き、プランとお気に入りのサークルを緑とオレンジで示した地図",
      circleAlt: "地図で机をタップして、サークルの詳細を開いた画面",
    },
    search: {
      title: "名前も|紹介文も、|まとめて|{{検索}}。",
      text: "サークルチェックのあとは、そのまま地図へ。",
      resultsAlt: "「猫」で検索して、サークルカットが並んだ画面",
      detailsAlt: "サークルの詳細に、配置と買う物が表示された画面",
    },
    menu: {
      title: "{{お品書き}}を、|サークルの|画面で。",
      text: "Xに公開されたお品書きを自動で照合。価格もひと目で。",
      alt: "サークルの画面に、お品書きの画像と品名、価格が並んだ画面",
    },
    shared: {
      title: "買い物を、|みんなで|{{リアルタイム}}|共有。",
      text: "誰が買う？ もう買えた？ ひとつのプランでわかります。",
      planAlt: "共有プランで、仲間それぞれの買う物と状況が並んだ画面",
      itemAlt: "欲しい人と買う人を決める画面",
    },
    faq: {
      title: "よくある|質問",
      items: [
        {
          question: "公式アプリですか？",
          answer:
            "いいえ。コミナビは非公式アプリです。コミックマーケット準備会、有限会社コミケット、Circle.ms の公式アプリではありません。",
        },
        {
          question: "無料で使えますか？",
          answer:
            "アプリは無料です。カタログのデータはコミケWebカタログ（Circle.ms）から提供され、Circle.ms を利用する機能には有料プラン（Gold会員）のアカウントが必要です。",
        },
        {
          question: "会場で通信できなくても使えますか？",
          answer:
            "カタログを先にダウンロードしておけば、会場地図とサークル一覧は通信なしで開けます。",
        },
        {
          question: "どの端末で使えますか？",
          answer:
            "iOS 18 以降の iPhone と、iPadOS 18 以降の iPad です。日本語、英語、中国語（簡体字・繁体字）、韓国語に対応しています。",
        },
      ],
    },
    closing: { title: "当日までに、|ポケットへ。" },
    footer: {
      topLabel: "コミナビ ページの先頭へ",
      navigationLabel: "フッターナビゲーション",
      privacy: "プライバシー / Privacy",
      testFlight: "ベータ版（TestFlight）",
      catalog: "コミケWebカタログ",
      sample:
        "画面のサークル名、カット、お品書き、人名は、すべて架空のデータです。",
      trademark:
        "「コミックマーケット」「コミケット」「コミケ」は有限会社コミケットの登録商標です。コミナビは非公式アプリであり、アプリの不具合についてコミケットおよび Circle.ms は一切責任を負いません。",
    },
  },

  ready: {
    place: "東京ビッグサイト",
    title: "行く前に、|三つだけ。",
    steps: [
      {
        shortTitle: "Circle.ms アカウントでログイン",
        shortDetail:
          "Circle.ms を利用する機能は、コミケWebカタログの有料プラン（Gold会員）のアカウントでのみ利用できます。",
      },
      {
        shortTitle: "Wi-Fi でカタログをダウンロード",
        shortDetail:
          "ダウンロードが終わると、会場地図とサークル一覧は通信なしで開けます。",
      },
      {
        shortTitle: "共有プランに参加したら、一度開く",
        shortDetail: "最新の内容が端末に保存され、会場でもそのまま見られます。",
      },
    ],
    daysLabel: "開催日",
    days: [
      { name: "1日目", date: "12月29日（火）" },
      { name: "2日目", date: "12月30日（水）" },
      { name: "3日目", date: "12月31日（木）" },
    ],
    notice:
      "コミナビは非公式アプリです。入場方法や最新のお知らせは、コミックマーケット公式の案内を確認してください。",
    official: {
      label: "コミックマーケット公式サイト",
      href: "https://www.comiket.co.jp/",
    },
    shortTitle: "会場に行く前に",
    shortEvent: "C109 は 12月29日（火）〜31日（木）、東京ビッグサイト",
    shortCatalogDetailC109:
      "C109 のカタログは 500 MB を超えます。ダウンロードが終わると、会場地図とサークル一覧は通信なしで開けます。",
  },

  invite: {
    documentTitle: (planName) => `${planName}に参加 | ComiNavi`,
    unavailableDocumentTitle: "この招待は利用できません | ComiNavi",
    documentDescription:
      "ComiNavi の Shared Plan 招待を確認して、アプリで参加できます。",
    homeLabel: "ComiNavi ホーム",
    about: "ComiNavi とは",
    orientation: "共有プランへの招待",
    example: "共有プランの例",
    joinAction: "に参加",
    joinActionPosition: "after",
    lead: "サークル、メモ、購入予定を共有して、|みんなの「行きたい」を|当日の動けるプランへ。",
    detailsLabel: "招待の詳細",
    invitedBy: "招待した人",
    eventLabel: "開催回",
    eventName: (comiketNo) => `コミックマーケット ${comiketNo}`,
    expiresLabel: "有効期限",
    dateLocale: "ja-JP",
    japanTime: (formatted) => `${formatted}（日本時間）`,
    open: "ComiNavi で開く",
    store: "App Store で入手",
    privacy:
      "参加前に|アプリでログインし、|あなた自身の|表示名とアバターを|確認します。|この招待リンクは|特定の受取人に|固定されていません。",
    unavailable: {
      status: "このリンクは使えません。",
      title: "この招待は|{{利用できません}}",
      lead: "リンクが無効、|有効期限切れ、|または取り消された|可能性があります。|招待した人に|新しいリンクを|確認してください。",
      aboutAction: "ComiNavi について見る",
    },
    unchecked: {
      documentTitle: "招待を確認できません | ComiNavi",
      status: "いまはリンクを確認できません。",
      title: "招待を|{{確認できません}}",
      lead: "リンクは|有効な可能性があります。|[[ComiNavi で開くか、]]|しばらくしてから|もう一度|お試しください。",
    },
  },
};

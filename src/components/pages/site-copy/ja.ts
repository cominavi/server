import type { SiteCopy } from "./types";

export const ja: SiteCopy = {
  languageLabel: "言語",

  home: {
    documentTitle: "コミナビ",
    documentDescription:
      "コミナビは、カタログの予習からサークル検索、会場マップ、ルートづくりまでをつなぐコミケ非公式ナビゲーションアプリです。",
    nav: {
      homeLabel: "ComiNavi ホーム",
      navigationLabel: "ページ内ナビゲーション",
      ready: "C109",
      features: "できること",
      sharedPlans: "Shared Plans",
      privacy: "Privacy",
    },
    hero: {
      title: "調べる|ところから、|迷わず会える|ところまで。",
      subtitle: "コミケ非公式|ナビゲーション|アプリ",
      lead: "見つける。残す。{{リアルタイムで、|いっしょに計画する。}}そして、会場で|たどり着く。コミナビは、コミケの準備から|当日までを|ひとつの道筋に|つなぎます。",
      storePlatforms: "iPhone / iPad",
      storeAction: "App Store で入手",
      storeActionLabel: "App Store で入手（外部サイト）",
      testFlight: "ベータ版を TestFlight で試す",
      seeReady: "C109 の前に準備すること",
      seeFeatures: "できることを見る",
    },
    route: {
      label: "コミナビでつながる三つの場面",
      stops: [
        {
          title: "探す・見つける",
          description: "カタログと検索から、|まだ知らない作品へ。",
        },
        {
          title: "{{リアルタイム}}で計画する",
          description:
            "サークル、メモ、|購入予定の変更を、|みんなのプランへ|すぐに共有。",
        },
        {
          title: "会場でたどり着く",
          description: "保存した場所とルートを、|迷わない一日のために。",
        },
      ],
    },
    thought: {
      label: "コミナビの思い",
      text: "好きなものに|会える一日は、|準備の時間から|始まっている。",
    },
    features: {
      title: "一日の流れに、|必要な道具を。",
      description:
        "機能を増やすためではなく、次に何をすればいいかが自然に見えるために。 調べる時間と歩く時間を、同じ感覚でつなぎます。",
      detailsLabel: "機能の要点",
      phases: [
        {
          title: "行く前に、|ちゃんと|調べる。",
          description:
            "まだ知らないサークルに出会い、気になる場所を自分の言葉で残す。カタログを見る時間を、当日のための確かな準備に変えます。",
          features: [
            {
              title: "カタログをめくって、|出会う。",
              description:
                "サークルカットをギャラリーで一覧。ブロックごとの空気を眺めながら、知らなかった作品と自然に出会えます。",
              details: ["カット一覧", "ブロック別", "iPhone / iPad"],
            },
            {
              title: "気になるサークルを、|深く知る。",
              description:
                "作家や紹介文、SNSへの入口をひとつの詳細画面に。気になった理由を見失わず、次の発見へ進めます。",
              details: ["サークル詳細", "作家・紹介文", "SNS"],
            },
            {
              title: "覚えている言葉から、|探し出す。",
              description:
                "サークル名、作家名、紹介文をまとめて検索。見つけた結果を会場マップへつなぎ、場所まで確かめられます。",
              details: ["横断検索", "地図へハイライト", "件数表示"],
            },
            {
              title: "行きたい理由ごと、|残しておく。",
              description:
                "気になるサークルを色分けし、短いメモと一緒に保存。Circle.msとの同期も、必要な人だけ選べます。",
              details: ["色分け", "メモ", "Circle.ms 同期"],
            },
          ],
        },
        {
          title: "会場で、|迷わず|まわる。",
          description:
            "広い会場でも、見たい情報だけを手元に。保存したサークルと現在地を結び、次に向かう場所をすぐ判断できます。",
          features: [
            {
              title: "会場全体を、|自分の手で見渡す。",
              description:
                "パン、ズーム、回転に対応した会場マップ。参加日やホールを切り替えながら、自分の感覚で全体を把握できます。",
              details: ["パン・ズーム・回転", "日程切り替え", "ホール切り替え"],
            },
            {
              title: "ジャンルの広がりを、|地図に重ねる。",
              description:
                "ジャンルごとの配置を地図の上に表示。会場に生まれるまとまりや、思いがけない寄り道を俯瞰できます。",
              details: ["ジャンルレイヤー", "配置の俯瞰", "表示切り替え"],
            },
            {
              title: "寄り道の少ない順番を、|組み立てる。",
              description:
                "保存したサークルを訪問しやすい順に整理。次の行き先を地図で確かめながら、一日の流れを組み立てられます。",
              details: ["ルート自動整理", "訪問順", "保存先を地図表示"],
            },
          ],
        },
      ],
    },
    shared: {
      title: "みんなの変更が、|[[{{リアルタイム}}で]]|ひとつのプランに。",
      description:
        "<<Shared Plans>>では、行きたいサークル、メモ、購入予定を仲間とリアルタイムに共有。誰かの変更がすぐに届くから、それぞれの「欲しい」と「買いに行ける」を、いつでも同じ計画で確かめられます。",
      points: [
        "サークルとメモを共有",
        "購入予定と担当を整理",
        "変更をリアルタイムで共有",
      ],
    },
    footer: {
      topLabel: "ComiNavi ページの先頭へ",
      tagline:
        "コミケの準備から当日まで。好きなものへ、迷わず会いに行くために。",
      navigationLabel: "フッターナビゲーション",
      privacy: "プライバシー / Privacy",
      notice: "掲載内容は予告なく変わる場合があります。",
    },
  },

  ready: {
    place: "東京ビッグサイト",
    title: "行く前に、|三つだけ。",
    lead: "会場では通信がつながりにくいことがあります。自宅の Wi-Fi でここまで済ませておくと、当日はすぐに使い始められます。",
    steps: [
      {
        title: "Circle.ms アカウントで、|ログインする。",
        description:
          "ComiNavi は、Circle.ms のコミケWebカタログのデータを使います。Circle.ms を利用する機能は、コミケWebカタログの有料プラン（Gold会員）のアカウントでのみ利用できます。会員の種類は、先に Circle.ms で確かめてください。",
        shortTitle: "Circle.ms アカウントでログイン",
        shortDetail:
          "Circle.ms を利用する機能は、コミケWebカタログの有料プラン（Gold会員）のアカウントでのみ利用できます。",
      },
      {
        title: "Wi-Fi で、|カタログを|入れておく。",
        description:
          "C109 のカタログは 500 MB を超えます。ダウンロードが終わると、会場マップとサークル一覧は通信なしで開けます。カタログは更新されることがあるので、出発の前日にも Wi-Fi でアプリを開いておくと安心です。",
        shortTitle: "Wi-Fi でカタログをダウンロード",
        shortDetail: "終わると、会場マップとサークル一覧は通信なしで開けます。",
      },
      {
        title: "共有プランを、|一度開いておく。",
        description:
          "仲間と計画しているなら、通信できる場所で共有プランを一度開きます。最新の内容が端末に保存され、会場でもそのまま見られます。オフライン中の変更は、通信が戻ると共有されます。",
        shortTitle: "参加したら、共有プランを一度開く",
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
      "ComiNavi は非公式アプリです。入場方法や最新のお知らせは、コミックマーケット公式の案内を確認してください。",
    official: {
      label: "C109 公式のご案内",
      href: "https://www.comiket.co.jp/info-a/C109/C109Info.html",
    },
    shortTitle: "会場に行く前に",
    shortEvent: "C109 は 12月29日（火）〜31日（木）、東京ビッグサイト",
    shortCatalogDetailC109:
      "C109 のカタログは 500 MB を超えます。終わると、会場マップとサークル一覧は通信なしで開けます。",
  },

  invite: {
    documentTitle: (planName) => `${planName}に参加 | ComiNavi`,
    unavailableDocumentTitle: "この招待は利用できません | ComiNavi",
    documentDescription:
      "ComiNavi の Shared Plan 招待を確認して、アプリで参加できます。",
    homeLabel: "ComiNavi ホーム",
    about: "ComiNavi とは",
    orientation: "共有プランへの招待",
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
      status: "リンクを確認できませんでした。",
      title: "この招待は利用できません",
      lead: "リンクが無効、|有効期限切れ、|または取り消された|可能性があります。|招待した人に|新しいリンクを|確認してください。",
      aboutAction: "ComiNavi について見る",
    },
    unchecked: {
      documentTitle: "招待を確認できません | ComiNavi",
      status: "いまはリンクを確認できません。",
      title: "招待を|確認できません",
      lead: "リンクは|有効な可能性があります。|[[ComiNavi で開くか、]]|しばらくしてから|もう一度|お試しください。",
    },
  },
};

import type { SiteCopy } from "./types";

export const zhHant: SiteCopy = {
  languageLabel: "語言",

  home: {
    documentTitle:
      "Comiket C109 會場地圖、社團搜尋、商品一覽｜非官方 App ComiNavi",
    documentDescription:
      "支援 C109（12月29日至31日）的非官方 App。Comiket 會場地圖精確到每張桌子，還能搜尋社團、查看品書、和朋友共享購物清單。iPhone 和 iPad 免費使用",
    nav: {
      homeLabel: "ComiNavi 首頁",
      navigationLabel: "頁內導覽",
      ready: "C109 準備",
    },
    hero: {
      badge: "支援 C109・免費",
      title: "逛 Comiket，|{{不迷路}}",
      subtitle: "為 Comic Market（Comiket）|參加者打造的|[[非官方 App]]",
      storeAction: "在 App Store 取得",
      storeNote: "免費・iPhone / iPad",
    },
    demo: {
      label: "展示 ComiNavi 畫面的15秒影片（無聲）",
      posterAlt:
        "ComiNavi 的會場地圖，逐張顯示桌子，計畫和收藏中的社團帶有顏色",
      pause: "暫停影片",
      play: "播放影片",
      map: "地圖",
      search: "搜尋",
      menu: "商品一覽",
      shared: "共享計畫",
    },
    map: {
      title: "每一張桌子，|{{地圖}}上都有",
      text: "C109 全部展館，放大多少倍都清晰",
      plan: "計畫",
      favorite: "收藏",
      credit:
        "© OpenStreetMap contributors　顏色僅供示意，App 畫面使用範例資料",
      hallAlt:
        "逐張畫出 Tokyo Big Sight 展館內桌子的地圖，計畫中的社團為綠色，收藏的社團為橘色",
      circleAlt: "在地圖上點一張桌子後開啟的社團詳細資訊",
    },
    search: {
      title: "名稱和介紹，|一次{{搜尋}}",
      text: "找到社團，直接到地圖上看位置",
      resultsAlt: "搜尋「貓」後，以格狀顯示社團封面的畫面",
      detailsAlt: "社團詳細資訊，顯示攤位位置和要買的東西",
    },
    menu: {
      title: "{{商品一覽}}，|就在社團|頁面裡",
      text: "自動比對 X 上公開的品書，價格一目了然",
      alt: "社團頁面，顯示商品一覽的圖片、品名和價格",
    },
    shared: {
      title: "和朋友|一起買，|{{即時}}共享",
      text: "誰去買、買到沒有，看同一份計畫就知道",
      planAlt: "共享計畫，列出每位同伴要買的東西和進度",
      itemAlt: "決定誰想要、誰去買的畫面",
    },
    faq: {
      title: "常見問題",
      items: [
        {
          question: "這是官方 App 嗎？",
          answer:
            "不是。ComiNavi 是非官方 App，不是 Comic Market 準備會、COMIKET Inc. 或 Circle.ms 的官方 App",
        },
        {
          question: "免費嗎？",
          answer:
            "App 免費。目錄資料來自 Circle.ms 的 Comike Web Catalog，與 Circle.ms 相關的功能需要付費方案（Gold 會員）的帳號",
        },
        {
          question: "會場裡沒有網路也能用嗎？",
          answer: "提前下載好目錄，會場地圖和社團列表不需連線即可開啟",
        },
        {
          question: "支援哪些裝置？",
          answer:
            "iOS 18 或以上版本的 iPhone，以及 iPadOS 18 或以上版本的 iPad。支援日文、英文、簡體中文、繁體中文和韓文",
        },
      ],
    },
    closing: { title: "出發之前，|先裝進口袋" },
    footer: {
      topLabel: "ComiNavi，回到頁面頂端",
      navigationLabel: "頁尾導覽",
      privacy: "隱私權政策（英文）",
      testFlight: "測試版（TestFlight）",
      catalog: "Comike Web Catalog",
      sample: "畫面中的社團名稱、社團封面、商品一覽和人名均為虛構資料",
      trademark:
        "「Comic Market」「Comiket」是 COMIKET Inc. 的註冊商標。ComiNavi 是非官方 App，COMIKET Inc. 和 Circle.ms 對 App 的任何問題概不負責",
    },
  },

  ready: {
    place: "Tokyo Big Sight",
    title: "出發前，|只做三件事",
    steps: [
      {
        shortTitle: "用 Circle.ms 帳號登入",
        shortDetail:
          "與 Circle.ms 相關的功能，需要 Comike Web Catalog 付費方案（Gold 會員）的帳號",
      },
      {
        shortTitle: "用 Wi-Fi 下載目錄",
        shortDetail: "下載完成後，會場地圖和社團列表不需連線即可開啟",
      },
      {
        shortTitle: "加入共享計畫後，先開啟一次",
        shortDetail: "最新內容會儲存在裝置上，在會場也能照常查看",
      },
    ],
    daysLabel: "舉辦日期",
    days: [
      { name: "第1天", date: "12月29日（週二）" },
      { name: "第2天", date: "12月30日（週三）" },
      { name: "第3天", date: "12月31日（週四）" },
    ],
    notice:
      "ComiNavi 是非官方 App。入場方式和最新公告，請以 [[Comic Market]] 官方資訊為準",
    official: {
      label: "Comic Market 官方網站",
      href: "https://www.comiket.co.jp/",
    },
    shortTitle: "去會場之前",
    shortEvent:
      "C109 於12月29日（週二）至31日（週四）在 [[Tokyo Big Sight]] 舉辦",
    shortCatalogDetailC109:
      "C109 的目錄超過 500 MB。下載完成後，會場地圖和社團列表不需連線即可開啟",
  },

  invite: {
    documentTitle: (planName) => `加入${planName} | ComiNavi`,
    unavailableDocumentTitle: "此邀請無法使用 | ComiNavi",
    documentDescription: "確認 ComiNavi 共享計畫的邀請，然後在 App 中加入",
    homeLabel: "ComiNavi 首頁",
    about: "關於 ComiNavi",
    orientation: "共享計畫邀請",
    example: "共享計畫範例",
    joinAction: "加入",
    joinActionPosition: "before",
    lead: "共享社團、備註和購買計畫，|把大家的「想去」|變成當天可行的計畫",
    detailsLabel: "邀請詳細資訊",
    invitedBy: "邀請人",
    eventLabel: "屆次",
    eventName: (comiketNo) => `Comic Market ${comiketNo}`,
    expiresLabel: "有效期限",
    dateLocale: "zh-Hant-TW",
    japanTime: (formatted) => `${formatted}（日本時間）`,
    open: "在 ComiNavi 中開啟",
    store: "在 App Store 取得",
    privacy:
      "加入前，|請在 App 中登入，|並確認|你自己的|顯示名稱和頭像。|此邀請連結|不限定|特定的接收者",
    unavailable: {
      status: "此連結已失效",
      title: "此邀請|{{無法使用}}",
      lead: "連結可能無效、|已過期|或已被撤銷。|請向邀請人|索取新的連結",
      aboutAction: "了解 ComiNavi",
    },
    unchecked: {
      documentTitle: "暫時無法確認此邀請 | ComiNavi",
      status: "暫時無法確認此連結",
      title: "暫時無法|{{確認此邀請}}",
      lead: "連結可能仍然有效，|[[請在 ComiNavi 中開啟，]]|或稍後再試",
    },
  },
};

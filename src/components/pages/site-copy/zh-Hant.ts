import type { SiteCopy } from "./types";

export const zhHant: SiteCopy = {
  languageLabel: "語言",

  home: {
    documentTitle: "ComiNavi：Comiket 非官方導航 App",
    documentDescription:
      "ComiNavi 是一款 Comiket 非官方導航 App，把目錄預習、社團搜尋、會場地圖和路線規劃連在一起",
    nav: {
      homeLabel: "ComiNavi 首頁",
      navigationLabel: "頁內導覽",
      ready: "C109",
      features: "功能",
      sharedPlans: "共享計畫",
      privacy: "隱私權",
    },
    hero: {
      title: "從行前|做功課，|到會場|不迷路",
      subtitle: "Comiket |非官方|導航 App",
      lead: "發現，|收藏，|{{即時一起|訂定計畫}}，|然後在會場|順利找到攤位。|ComiNavi 把 |Comiket 的|行前準備|和當天|連成|一條路線",
      storePlatforms: "iPhone / iPad",
      storeAction: "在 App Store 取得",
      storeActionLabel: "在 App Store 取得（外部網站）",
      testFlight: "透過 TestFlight 試用測試版",
      seeReady: "C109 之前要做的準備",
      seeFeatures: "查看功能",
    },
    route: {
      label: "ComiNavi 連接的三個場景",
      stops: [
        {
          title: "搜尋與發現",
          description: "從目錄和搜尋，|遇見還不認識的作品",
        },
        {
          title: "{{即時}}訂定計畫",
          description: "社團、備註和|購買計畫的更改，|立即共享到|大家的計畫",
        },
        {
          title: "在會場順利找到攤位",
          description: "儲存的地點和路線，|讓這一天不迷路",
        },
      ],
    },
    thought: {
      label: "ComiNavi 的想法",
      text: "與喜歡的作品|相遇的一天，|從準備的時候|就開始了",
    },
    features: {
      title: "按一天的流程，|備好要用的工具",
      description:
        "不是為了增加功能，而是讓下一步該做什麼自然可見。把查資料的時間和逛會場的時間，用同一種感覺連起來",
      detailsLabel: "功能重點",
      phases: [
        {
          title: "出發前，|好好做功課",
          description:
            "遇見還不認識的社團，用自己的話記下感興趣的地方。把翻目錄的時間，變成為當天做的紮實準備",
          features: [
            {
              title: "翻閱目錄，|不期而遇",
              description:
                "以畫廊形式瀏覽社團圖。一邊感受各個區塊的氛圍，一邊自然地遇見原本不知道的作品",
              details: ["社團圖一覽", "依區塊", "iPhone / iPad"],
            },
            {
              title: "深入了解|感興趣的社團",
              description:
                "作家、簡介和社群帳號的入口，都在同一個詳細資訊畫面。不會忘記當初為什麼感興趣，繼續走向下一個發現",
              details: ["社團詳細資訊", "作家與簡介", "社群帳號"],
            },
            {
              title: "憑記得的詞，|把它找出來",
              description:
                "同時搜尋社團名、作家名和簡介。把找到的結果帶到會場地圖上，連位置一起確認",
              details: ["綜合搜尋", "在地圖上標示", "顯示結果數"],
            },
            {
              title: "連同想去的理由，|一起留下",
              description:
                "用顏色標記感興趣的社團，並附上簡短的備忘錄儲存。是否與 Circle.ms 同步，可依需要自行選擇",
              details: ["顏色標記", "備忘錄", "Circle.ms 同步"],
            },
          ],
        },
        {
          title: "在會場，|逛得不迷路",
          description:
            "會場再大，手邊也只留想看的資訊。把儲存的社團和你的位置連起來，馬上判斷下一站去哪裡",
          features: [
            {
              title: "親手縱覽|整個會場",
              description:
                "支援平移、縮放和旋轉的會場地圖。切換參加日期和展館，依自己的感覺掌握全貌",
              details: ["平移、縮放、旋轉", "切換日期", "切換展館"],
            },
            {
              title: "把類別的分布，|疊在地圖上",
              description:
                "在地圖上顯示各個類別的位置。俯瞰會場裡各類別的聚集區，以及意料之外的順路去處",
              details: ["類別圖層", "配置總覽", "顯示切換"],
            },
            {
              title: "排出|少繞路的順序",
              description:
                "把儲存的社團整理成便於走訪的順序。在地圖上確認下一站，安排好一天的行程",
              details: ["自動整理路線", "走訪順序", "在地圖上顯示儲存的社團"],
            },
          ],
        },
      ],
    },
    shared: {
      title: "大家的更改，|[[{{即時}}匯入]]|同一份計畫",
      description:
        "在共享計畫中，與同伴即時共享想去的社團、備註和購買計畫。別人的更改會立刻送達，所以各自的「想要」和「能去買」，隨時都能在同一份計畫裡確認",
      points: ["共享社團和備註", "整理購買計畫和負責人", "即時共享更改"],
    },
    footer: {
      topLabel: "ComiNavi 回到頁面頂端",
      tagline: "從 Comiket 的行前準備到當天，讓你不迷路地去見喜歡的作品",
      navigationLabel: "頁尾導覽",
      privacy: "隱私權",
      notice: "頁面內容可能會有變更，恕不另行通知",
    },
  },

  ready: {
    place: "Tokyo Big Sight",
    title: "出發前，|只做三件事",
    lead: "會場內的網路有時很難連上。在家用 Wi-Fi 做完這三件事，當天就能馬上開始使用",
    steps: [
      {
        title: "用 Circle.ms 帳號|登入",
        description:
          "ComiNavi 使用 Circle.ms 的 Comike Web Catalog 資料。使用 Circle.ms 的功能僅適用於 Comike Web Catalog 付費方案（Gold 會員）的帳號。請先在 Circle.ms 確認自己的會員類型",
        shortTitle: "用 Circle.ms 帳號登入",
        shortDetail:
          "使用 Circle.ms 的功能僅適用於 Comike Web Catalog 付費方案（Gold 會員）的帳號",
      },
      {
        title: "用 Wi-Fi |提前下載目錄",
        description:
          "C109 的目錄超過 500 MB。下載完成後，會場地圖和社團列表不需連線即可開啟。目錄可能會更新，出發前一天請再用 Wi-Fi 開啟一次 App",
        shortTitle: "用 Wi-Fi 下載目錄",
        shortDetail: "下載完成後，會場地圖和社團列表不需連線即可開啟",
      },
      {
        title: "把共享計畫|開啟一次",
        description:
          "如果和同伴一起做計畫，請在有網路的地方把共享計畫開啟一次。最新內容會儲存在裝置上，在會場也能照常查看。離線時所做的更改，會在連線後共享",
        shortTitle: "加入後，把共享計畫開啟一次",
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
      label: "C109 官方海外參加者指南",
      href: "https://www.comiket.co.jp/info-a/TAFO/C109TAFO/index_tc.html",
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
      status: "無法確認此連結",
      title: "此邀請無法使用",
      lead: "連結可能無效、|已過期|或已被撤銷。|請向邀請人|索取新的連結",
      aboutAction: "了解 ComiNavi",
    },
    unchecked: {
      documentTitle: "暫時無法確認此邀請 | ComiNavi",
      status: "暫時無法確認此連結",
      title: "暫時無法|確認此邀請",
      lead: "連結可能仍然有效，|[[請在 ComiNavi 中開啟，]]|或稍後再試",
    },
  },
};

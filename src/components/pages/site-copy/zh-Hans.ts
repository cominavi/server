import type { SiteCopy } from "./types";

export const zhHans: SiteCopy = {
  languageLabel: "语言",

  home: {
    documentTitle: "ComiNavi：Comiket 非官方导航应用",
    documentDescription:
      "ComiNavi 是一款 Comiket 非官方导航应用，把目录预习、社团搜索、会场地图和路线规划连在一起",
    nav: {
      homeLabel: "ComiNavi 首页",
      navigationLabel: "页内导航",
      ready: "C109",
      features: "功能",
      sharedPlans: "共享计划",
      privacy: "隐私",
    },
    hero: {
      title: "从行前|做功课，|到会场|不迷路",
      subtitle: "Comiket |非官方|导航应用",
      lead: "发现，|收藏，|{{实时一起|制定计划}}，|然后在会场|顺利找到摊位。|ComiNavi 把 |Comiket 的|行前准备|和当天|连成|一条路线",
      storePlatforms: "iPhone / iPad",
      storeAction: "在 App Store 获取",
      storeActionLabel: "在 App Store 获取（外部网站）",
      testFlight: "通过 TestFlight 试用测试版",
      seeReady: "C109 之前要做的准备",
      seeFeatures: "查看功能",
    },
    route: {
      label: "ComiNavi 连接的三个场景",
      stops: [
        {
          title: "搜索与发现",
          description: "从目录和搜索，|遇见还不认识的作品",
        },
        {
          title: "{{实时}}制定计划",
          description: "社团、备注和|购买计划的更改，|立即共享到|大家的计划",
        },
        {
          title: "在会场顺利找到摊位",
          description: "保存的地点和路线，|让这一天不迷路",
        },
      ],
    },
    thought: {
      label: "ComiNavi 的想法",
      text: "与喜欢的作品|相遇的一天，|从准备的时候|就开始了",
    },
    features: {
      title: "按一天的流程，|备好要用的工具",
      description:
        "不是为了增加功能，而是让下一步该做什么自然可见。把查资料的时间和逛会场的时间，用同一种感觉连起来",
      detailsLabel: "功能要点",
      phases: [
        {
          title: "出发前，|好好做功课",
          description:
            "遇见还不认识的社团，用自己的话记下感兴趣的地方。把翻目录的时间，变成为当天做的扎实准备",
          features: [
            {
              title: "翻阅目录，|不期而遇",
              description:
                "以画廊形式浏览社团图。一边感受各个区块的氛围，一边自然地遇见原本不知道的作品",
              details: ["社团图一览", "按区块", "iPhone / iPad"],
            },
            {
              title: "深入了解|感兴趣的社团",
              description:
                "作家、简介和社交账号的入口，都在同一个详情页面。不会忘记当初为什么感兴趣，继续走向下一个发现",
              details: ["社团详情", "作家与简介", "社交账号"],
            },
            {
              title: "凭记得的词，|把它找出来",
              description:
                "同时搜索社团名、作家名和简介。把找到的结果带到会场地图上，连位置一起确认",
              details: ["综合搜索", "在地图上高亮", "显示结果数"],
            },
            {
              title: "连同想去的理由，|一起留下",
              description:
                "用颜色标记感兴趣的社团，并附上简短的笔记保存。是否与 Circle.ms 同步，可按需要自行选择",
              details: ["颜色标记", "笔记", "Circle.ms 同步"],
            },
          ],
        },
        {
          title: "在会场，|逛得不迷路",
          description:
            "会场再大，手边也只留想看的信息。把保存的社团和当前位置连起来，马上判断下一站去哪里",
          features: [
            {
              title: "亲手纵览|整个会场",
              description:
                "支持平移、缩放和旋转的会场地图。切换参加日期和展馆，按自己的感觉把握全貌",
              details: ["平移、缩放、旋转", "切换日期", "切换展馆"],
            },
            {
              title: "把类型的分布，|叠在地图上",
              description:
                "在地图上显示各个类型的位置。俯瞰会场里各类型的聚集区，以及意料之外的顺路去处",
              details: ["类型图层", "布局总览", "显示切换"],
            },
            {
              title: "排出|少绕路的顺序",
              description:
                "把保存的社团整理成便于走访的顺序。在地图上确认下一站，安排好一天的行程",
              details: ["自动整理路线", "走访顺序", "在地图上显示保存的社团"],
            },
          ],
        },
      ],
    },
    shared: {
      title: "大家的更改，|[[{{实时}}汇入]]|同一份计划",
      description:
        "在共享计划中，与同伴实时共享想去的社团、备注和购买计划。别人的更改会立刻送达，所以各自的“想要”和“能去买”，随时都能在同一份计划里确认",
      points: ["共享社团和备注", "整理购买计划和负责人", "实时共享更改"],
    },
    footer: {
      topLabel: "ComiNavi 回到页面顶部",
      tagline: "从 Comiket 的行前准备到当天，让你不迷路地去见喜欢的作品",
      navigationLabel: "页脚导航",
      privacy: "隐私",
      notice: "页面内容可能会有变更，恕不另行通知",
    },
  },

  ready: {
    place: "Tokyo Big Sight",
    title: "出发前，|只做三件事",
    lead: "会场内的网络有时很难连上。在家用 Wi-Fi 做完这三件事，当天就能马上开始使用",
    steps: [
      {
        title: "用 Circle.ms 账号|登录",
        description:
          "ComiNavi 使用 Circle.ms 的 Comike Web Catalog 数据。使用 Circle.ms 的功能仅适用于 Comike Web Catalog 付费方案（Gold 会员）的账号。请先在 Circle.ms 确认自己的会员类型",
        shortTitle: "用 Circle.ms 账号登录",
        shortDetail:
          "使用 Circle.ms 的功能仅适用于 Comike Web Catalog 付费方案（Gold 会员）的账号",
      },
      {
        title: "用 Wi-Fi |提前下载目录",
        description:
          "C109 的目录超过 500 MB。下载完成后，会场地图和社团列表无需联网即可打开。目录可能会更新，出发前一天请再用 Wi-Fi 打开一次应用",
        shortTitle: "用 Wi-Fi 下载目录",
        shortDetail: "下载完成后，会场地图和社团列表无需联网即可打开",
      },
      {
        title: "把共享计划|打开一次",
        description:
          "如果和同伴一起做计划，请在有网络的地方把共享计划打开一次。最新内容会保存在设备上，在会场也能照常查看。离线时所做的更改，会在联网后共享",
        shortTitle: "加入后，把共享计划打开一次",
        shortDetail: "最新内容会保存在设备上，在会场也能照常查看",
      },
    ],
    daysLabel: "举办日",
    days: [
      { name: "第1天", date: "12月29日（周二）" },
      { name: "第2天", date: "12月30日（周三）" },
      { name: "第3天", date: "12月31日（周四）" },
    ],
    notice:
      "ComiNavi 是非官方应用。入场方式和最新公告，请以 [[Comic Market]] 官方信息为准",
    official: {
      label: "C109 官方海外参加者指南",
      href: "https://www.comiket.co.jp/info-a/TAFO/C109TAFO/index_sc.html",
    },
    shortTitle: "去会场之前",
    shortEvent:
      "C109 于12月29日（周二）至31日（周四）在 [[Tokyo Big Sight]] 举办",
    shortCatalogDetailC109:
      "C109 的目录超过 500 MB。下载完成后，会场地图和社团列表无需联网即可打开",
  },

  invite: {
    documentTitle: (planName) => `加入${planName} | ComiNavi`,
    unavailableDocumentTitle: "此邀请无法使用 | ComiNavi",
    documentDescription: "确认 ComiNavi 共享计划的邀请，然后在应用中加入",
    homeLabel: "ComiNavi 首页",
    about: "关于 ComiNavi",
    orientation: "共享计划邀请",
    joinAction: "加入",
    joinActionPosition: "before",
    lead: "共享社团、备注和购买计划，|把大家的“想去”|变成当天可行的计划",
    detailsLabel: "邀请详情",
    invitedBy: "邀请人",
    eventLabel: "届次",
    eventName: (comiketNo) => `Comic Market ${comiketNo}`,
    expiresLabel: "有效期至",
    dateLocale: "zh-Hans-CN",
    japanTime: (formatted) => `${formatted}（日本时间）`,
    open: "在 ComiNavi 中打开",
    store: "在 App Store 获取",
    privacy:
      "加入前，|请在应用中登录，|并确认|你自己的|显示名称和头像。|此邀请链接|不限定|特定的接收人",
    unavailable: {
      status: "无法确认此链接",
      title: "此邀请无法使用",
      lead: "链接可能无效、|已过期|或已被撤销。|请向邀请人|索取新的链接",
      aboutAction: "了解 ComiNavi",
    },
    unchecked: {
      documentTitle: "暂时无法确认此邀请 | ComiNavi",
      status: "暂时无法确认此链接",
      title: "暂时无法|确认此邀请",
      lead: "链接可能仍然有效，|[[请在 ComiNavi 中打开，]]|或稍后再试",
    },
  },
};

import type { SiteCopy } from "./types";

export const zhHans: SiteCopy = {
  languageLabel: "语言",

  home: {
    documentTitle:
      "Comiket C109 会场地图、社团搜索、商品一览｜非官方应用 ComiNavi",
    documentDescription:
      "支持 C109（12月29日至31日）的非官方应用。Comiket 会场地图精确到每张桌子，还能搜索社团、查看品书、和朋友共享购物清单。iPhone 和 iPad 免费使用",
    nav: {
      homeLabel: "ComiNavi 首页",
      navigationLabel: "页内导航",
      ready: "C109 准备",
    },
    hero: {
      badge: "支持 C109・免费",
      title: "逛 Comiket，|{{不迷路}}",
      subtitle: "面向 Comic Market（Comiket）|参加者的非官方应用",
      storeAction: "在 App Store 获取",
      storeNote: "免费・iPhone / iPad",
    },
    demo: {
      label: "展示 ComiNavi 界面的15秒视频（无声）",
      posterAlt:
        "ComiNavi 的会场地图，逐张显示桌子，计划和收藏中的社团带有颜色",
      pause: "暂停视频",
      play: "播放视频",
      map: "地图",
      search: "搜索",
      menu: "商品一览",
      shared: "共享计划",
    },
    map: {
      title: "每一张桌子，|{{地图}}上都有",
      text: "C109 全部展馆，放大多少倍都清晰",
      plan: "计划",
      favorite: "收藏",
      credit:
        "© OpenStreetMap contributors　颜色仅为示例，应用画面使用示例数据",
      hallAlt:
        "逐张画出 Tokyo Big Sight 展馆内桌子的地图，计划中的社团为绿色，收藏的社团为橙色",
      circleAlt: "在地图上点按一张桌子后打开的社团详情",
    },
    search: {
      title: "名称和介绍，|一次{{搜索}}",
      text: "找到社团，直接去地图上看位置",
      resultsAlt: "搜索“猫”后，以网格显示社团封面的界面",
      detailsAlt: "社团详情，显示摊位位置和要买的东西",
    },
    menu: {
      title: "{{商品一览}}，|就在社团|页面里",
      text: "自动匹配 X 上公开的品书，价格一目了然",
      alt: "社团页面，显示商品一览的图片、品名和价格",
    },
    shared: {
      title: "和朋友|一起买，|{{实时}}共享",
      text: "谁去买、买到没有，看同一份计划就知道",
      planAlt: "共享计划，列出每位同伴要买的东西和进度",
      itemAlt: "决定谁想要、谁去买的界面",
    },
    faq: {
      title: "常见问题",
      items: [
        {
          question: "这是官方应用吗？",
          answer:
            "不是。ComiNavi 是非官方应用，不是 Comic Market 准备会、COMIKET Inc. 或 Circle.ms 的官方应用",
        },
        {
          question: "免费吗？",
          answer:
            "应用免费。目录数据来自 Circle.ms 的 Comike Web Catalog，与 Circle.ms 相关的功能需要付费方案（Gold 会员）的账号",
        },
        {
          question: "会场里没有网络也能用吗？",
          answer: "提前下载好目录，会场地图和社团列表无需联网即可打开",
        },
        {
          question: "支持哪些设备？",
          answer:
            "iOS 18 或更高版本的 iPhone，以及 iPadOS 18 或更高版本的 iPad。支持日语、英语、简体中文、繁体中文和韩语",
        },
      ],
    },
    closing: { title: "出发之前，|先装进口袋" },
    footer: {
      topLabel: "ComiNavi，回到页面顶部",
      navigationLabel: "页脚导航",
      privacy: "隐私政策（英文）",
      testFlight: "测试版（TestFlight）",
      catalog: "Comike Web Catalog",
      sample: "界面中的社团名称、社团封面、商品一览和人名均为虚构数据",
      trademark:
        "“Comic Market”“Comiket”是 COMIKET Inc. 的注册商标。ComiNavi 是非官方应用，COMIKET Inc. 和 Circle.ms 对应用的任何问题概不负责",
    },
  },

  ready: {
    place: "Tokyo Big Sight",
    title: "出发前，|只做三件事",
    steps: [
      {
        shortTitle: "用 Circle.ms 账号登录",
        shortDetail:
          "与 Circle.ms 相关的功能，需要 Comike Web Catalog 付费方案（Gold 会员）的账号",
      },
      {
        shortTitle: "用 Wi-Fi 下载目录",
        shortDetail: "下载完成后，会场地图和社团列表无需联网即可打开",
      },
      {
        shortTitle: "加入共享计划后，先打开一次",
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
      label: "Comic Market 官方网站",
      href: "https://www.comiket.co.jp/",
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
    example: "共享计划示例",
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
      status: "此链接已失效",
      title: "此邀请|{{无法使用}}",
      lead: "链接可能无效、|已过期|或已被撤销。|请向邀请人|索取新的链接",
      aboutAction: "了解 ComiNavi",
    },
    unchecked: {
      documentTitle: "暂时无法确认此邀请 | ComiNavi",
      status: "暂时无法确认此链接",
      title: "暂时无法|{{确认此邀请}}",
      lead: "链接可能仍然有效，|[[请在 ComiNavi 中打开，]]|或稍后再试",
    },
  },
};

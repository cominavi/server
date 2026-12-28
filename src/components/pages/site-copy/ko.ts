import type { SiteCopy } from "./types";

export const ko: SiteCopy = {
  languageLabel: "언어",

  home: {
    documentTitle:
      "코미케 C109 행사장 지도·서클 검색·판매 목록 | 비공식 앱 ComiNavi",
    documentDescription:
      "C109(12월 29일~31일, 도쿄 빅사이트)를 지원하는 비공식 앱. 코미케 행사장 지도, 서클 검색, 판매 목록, 친구와 함께 쓰는 쇼핑 목록을 iPhone과 iPad에서 무료로 쓸 수 있습니다.",
    nav: {
      homeLabel: "ComiNavi 홈",
      navigationLabel: "페이지 내 탐색",
      ready: "C109 준비",
    },
    hero: {
      badge: "C109 지원 · 무료",
      title: "코미케에서 {{헤매지}} 않게.",
      subtitle: "Comic Market(코미케) 참가자를 위한 비공식 앱",
      storeAction: "App Store에서 받기",
      storeNote: "무료 · iPhone / iPad",
    },
    demo: {
      label: "ComiNavi 화면을 소개하는 15초 영상(소리 없음)",
      posterAlt:
        "책상이 하나씩 그려지고 플랜과 즐겨찾기 서클에 색이 표시된 ComiNavi 행사장 지도",
      pause: "영상 멈추기",
      play: "영상 재생",
      map: "지도",
      search: "검색",
      menu: "판매 목록",
      shared: "공유 플랜",
    },
    map: {
      title: "책상 하나까지 {{지도}}에.",
      text: "C109의 모든 홀이 아무리 확대해도 선명합니다.",
      plan: "플랜",
      favorite: "즐겨찾기",
      credit:
        "© OpenStreetMap contributors · 색은 예시이며, 앱 화면은 샘플 데이터입니다",
      hallAlt:
        "도쿄 빅사이트 홀의 책상을 하나씩 그리고, 플랜과 즐겨찾기 서클을 초록과 주황으로 표시한 지도",
      circleAlt: "지도에서 책상을 탭해 서클 상세를 연 화면",
    },
    search: {
      title: "이름도 소개글도 한 번에 {{검색}}.",
      text: "찾은 서클은 바로 지도에서 볼 수 있습니다.",
      resultsAlt: "‘고양이’로 검색해 서클 컷이 늘어선 화면",
      detailsAlt: "서클 상세에 위치와 살 물건이 표시된 화면",
    },
    menu: {
      title: "{{판매 목록}}을 서클 화면에서.",
      text: "X에 공개된 판매 목록을 자동으로 연결해 가격도 한눈에 보입니다.",
      alt: "서클 화면에 판매 목록 이미지와 품명, 가격이 표시된 화면",
    },
    shared: {
      title: "함께 사는 물건, {{실시간}} 공유.",
      text: "누가 사는지, 벌써 샀는지 플랜 하나로 알 수 있습니다.",
      planAlt: "공유 플랜에 친구별 살 물건과 상태가 표시된 화면",
      itemAlt: "원하는 사람과 살 사람을 정하는 화면",
    },
    faq: {
      title: "자주 묻는 질문",
      items: [
        {
          question: "공식 앱인가요?",
          answer:
            "아니요. ComiNavi는 비공식 앱입니다. Comic Market 준비회, 유한회사 코미켓, Circle.ms의 공식 앱이 아닙니다.",
        },
        {
          question: "무료인가요?",
          answer:
            "앱은 무료입니다. 카탈로그 데이터는 Circle.ms의 코미케Web카탈로그에서 제공되며, Circle.ms를 이용하는 기능에는 유료 플랜(Gold 회원) 계정이 필요합니다.",
        },
        {
          question: "행사장에서 인터넷이 안 돼도 쓸 수 있나요?",
          answer:
            "카탈로그를 미리 다운로드해 두면 행사장 지도와 서클 목록은 인터넷 연결 없이 열립니다.",
        },
        {
          question: "어떤 기기에서 쓸 수 있나요?",
          answer:
            "iOS 18 이상의 iPhone과 iPadOS 18 이상의 iPad입니다. 일본어, 영어, 중국어(간체·번체), 한국어를 지원합니다.",
        },
      ],
    },
    closing: { title: "행사 전에 미리 준비하세요." },
    footer: {
      topLabel: "ComiNavi, 페이지 맨 위로",
      navigationLabel: "바닥글 탐색",
      privacy: "개인정보 처리방침(영어)",
      testFlight: "베타 버전(TestFlight)",
      catalog: "코미케Web카탈로그",
      sample:
        "화면의 서클 이름, 컷, 판매 목록, 인명은 모두 가상의 데이터입니다.",
      trademark:
        "‘Comic Market’, ‘Comiket’, ‘코미케’는 유한회사 코미켓의 등록 상표입니다. ComiNavi는 비공식 앱이며, 앱의 문제에 대해 코미켓과 Circle.ms는 어떠한 책임도 지지 않습니다.",
    },
  },

  ready: {
    place: "도쿄 빅사이트",
    title: "가기 전에, 세 가지만.",
    steps: [
      {
        shortTitle: "Circle.ms 계정으로 로그인",
        shortDetail:
          "Circle.ms를 이용하는 기능은 코미케Web카탈로그 유료 플랜(Gold 회원) 계정에서만 이용할 수 있습니다.",
      },
      {
        shortTitle: "Wi-Fi로 카탈로그 다운로드",
        shortDetail:
          "다운로드가 끝나면 행사장 지도와 서클 목록은 인터넷 연결 없이 열립니다.",
      },
      {
        shortTitle: "참여한 뒤 공유 플랜을 한 번 열기",
        shortDetail:
          "최신 내용이 기기에 저장되어 행사장에서도 그대로 볼 수 있습니다.",
      },
    ],
    daysLabel: "개최일",
    days: [
      { name: "1일차", date: "12월 29일(화)" },
      { name: "2일차", date: "12월 30일(수)" },
      { name: "3일차", date: "12월 31일(목)" },
    ],
    notice:
      "ComiNavi는 비공식 앱입니다. 입장 방법과 최신 공지는 [[Comic Market]] 공식 안내를 확인해 주세요.",
    official: {
      label: "Comic Market 공식 사이트",
      href: "https://www.comiket.co.jp/",
    },
    shortTitle: "행사장에 가기 전에",
    shortEvent: "C109는 12월 29일(화)~31일(목), 도쿄 빅사이트",
    shortCatalogDetailC109:
      "C109 카탈로그는 500MB가 넘습니다. 다운로드가 끝나면 행사장 지도와 서클 목록은 인터넷 연결 없이 열립니다.",
  },

  invite: {
    documentTitle: (planName) => `${planName}에 참여하기 | ComiNavi`,
    unavailableDocumentTitle: "이 초대는 사용할 수 없습니다 | ComiNavi",
    documentDescription:
      "ComiNavi 공유 플랜 초대를 확인하고 앱에서 참여할 수 있습니다.",
    homeLabel: "ComiNavi 홈",
    about: "ComiNavi 소개",
    orientation: "공유 플랜 초대",
    example: "공유 플랜 예시",
    joinAction: "참여하기",
    joinActionPosition: "after",
    lead: "서클, 메모, 구매 예정을 공유해서 |모두의 ‘가고 싶다’를 |당일에 움직일 수 있는 플랜으로.",
    detailsLabel: "초대 상세 정보",
    invitedBy: "초대한 사람",
    eventLabel: "개최 회차",
    eventName: (comiketNo) => `Comic Market ${comiketNo}`,
    expiresLabel: "만료 일시",
    dateLocale: "ko-KR",
    japanTime: (formatted) => `${formatted} (일본 시간)`,
    open: "ComiNavi에서 열기",
    store: "App Store에서 받기",
    privacy:
      "참여하기 전에 앱에서 로그인하고 자신의 표시명과 아바타를 확인합니다. 이 초대 링크는 특정 수신자에게 고정되어 있지 않습니다.",
    unavailable: {
      status: "이 링크는 더 이상 사용할 수 없습니다.",
      title: "이 초대는 {{사용할 수 없습니다}}",
      lead: "링크가 유효하지 않거나, 만료되었거나, 취소되었을 수 있습니다. 초대한 사람에게 새 링크를 요청해 주세요.",
      aboutAction: "ComiNavi 알아보기",
    },
    unchecked: {
      documentTitle: "초대를 확인하지 못했습니다 | ComiNavi",
      status: "지금은 링크를 확인할 수 없습니다.",
      title: "초대를 {{확인하지 못했습니다}}",
      lead: "링크는 아직 유효할 수 있습니다. ComiNavi에서 열거나 잠시 후 다시 시도해 주세요.",
    },
  },
};

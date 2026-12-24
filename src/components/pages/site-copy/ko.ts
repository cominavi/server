import type { SiteCopy } from "./types";

export const ko: SiteCopy = {
  languageLabel: "언어",

  home: {
    documentTitle: "ComiNavi: 코미케 비공식 내비게이션 앱",
    documentDescription:
      "ComiNavi는 카탈로그 예습부터 서클 검색, 회장 지도, 경로 짜기까지를 잇는 코미케 비공식 내비게이션 앱입니다.",
    nav: {
      homeLabel: "ComiNavi 홈",
      navigationLabel: "페이지 내 탐색",
      ready: "C109",
      features: "기능",
      sharedPlans: "공유 플랜",
      privacy: "개인정보",
    },
    hero: {
      title: "알아보는 순간부터, 헤매지 않고 만나는 순간까지.",
      subtitle: "코미케 비공식 내비게이션 앱",
      lead: "찾고, 저장하고, {{실시간으로 함께 계획합니다.}} 그리고 회장에서 헤매지 않고 찾아갑니다. ComiNavi는 코미케 준비부터 당일까지를 하나의 길로 잇습니다.",
      storePlatforms: "iPhone / iPad",
      storeAction: "App Store에서 받기",
      storeActionLabel: "App Store에서 받기(외부 사이트)",
      testFlight: "TestFlight에서 베타 버전 사용해 보기",
      seeReady: "C109 전에 준비할 것",
      seeFeatures: "기능 보기",
    },
    route: {
      label: "ComiNavi로 이어지는 세 가지 장면",
      stops: [
        {
          title: "찾기·발견하기",
          description: "카탈로그와 검색에서 아직 모르는 작품으로.",
        },
        {
          title: "{{실시간}}으로 계획하기",
          description:
            "서클, 메모, 구매 예정의 변경을 모두의 플랜에 바로 공유.",
        },
        {
          title: "회장에서 찾아가기",
          description: "저장한 장소와 경로를, 헤매지 않는 하루를 위해.",
        },
      ],
    },
    thought: {
      label: "ComiNavi의 생각",
      text: "좋아하는 것을 만나는 하루는 준비하는 시간부터 시작됩니다.",
    },
    features: {
      title: "하루의 흐름에 필요한 도구를.",
      description:
        "기능을 늘리기 위해서가 아니라, 다음에 무엇을 하면 되는지 자연스럽게 보이도록. 알아보는 시간과 걷는 시간을 같은 감각으로 잇습니다.",
      detailsLabel: "기능 요점",
      phases: [
        {
          title: "가기 전에 제대로 알아보기.",
          description:
            "아직 모르는 서클을 만나고, 관심 가는 곳을 자신의 말로 남깁니다. 카탈로그를 보는 시간을 당일을 위한 확실한 준비로 바꿉니다.",
          features: [
            {
              title: "카탈로그를 넘기며 만나기.",
              description:
                "서클 컷을 갤러리로 한눈에 봅니다. 블록마다의 분위기를 둘러보면서 몰랐던 작품을 자연스럽게 만날 수 있습니다.",
              details: ["컷 목록", "블록별", "iPhone / iPad"],
            },
            {
              title: "관심 가는 서클을 깊이 알기.",
              description:
                "작가와 소개글, SNS로 가는 입구를 하나의 상세 화면에 모았습니다. 관심이 갔던 이유를 잊지 않고 다음 발견으로 나아갈 수 있습니다.",
              details: ["서클 상세 정보", "작가·소개글", "SNS"],
            },
            {
              title: "기억나는 단어로 찾아내기.",
              description:
                "서클명, 작가명, 소개글을 한꺼번에 검색합니다. 찾은 결과를 회장 지도로 이어 위치까지 확인할 수 있습니다.",
              details: ["통합 검색", "지도에 강조 표시", "결과 수 표시"],
            },
            {
              title: "가고 싶은 이유와 함께 남기기.",
              description:
                "관심 가는 서클을 색으로 구분하고 짧은 메모와 함께 저장합니다. Circle.ms 동기화도 필요한 사람만 선택할 수 있습니다.",
              details: ["색 구분", "메모", "Circle.ms 동기화"],
            },
          ],
        },
        {
          title: "회장에서 헤매지 않고 돌기.",
          description:
            "넓은 회장에서도 보고 싶은 정보만 손에 둡니다. 저장한 서클과 현재 위치를 이어, 다음에 갈 곳을 바로 판단할 수 있습니다.",
          features: [
            {
              title: "회장 전체를 내 손으로 둘러보기.",
              description:
                "이동, 확대/축소, 회전을 지원하는 회장 지도입니다. 참가일과 홀을 바꿔 가며 자신의 감각으로 전체를 파악할 수 있습니다.",
              details: ["이동·확대·회전", "날짜 전환", "홀 전환"],
            },
            {
              title: "장르의 분포를 지도에 겹치기.",
              description:
                "장르별 배치를 지도 위에 표시합니다. 회장에 생기는 무리와 뜻밖의 들를 곳을 한눈에 볼 수 있습니다.",
              details: ["장르 레이어", "배치 한눈에 보기", "표시 전환"],
            },
            {
              title: "덜 돌아가는 순서를 짜기.",
              description:
                "저장한 서클을 방문하기 쉬운 순서로 정리합니다. 다음 행선지를 지도에서 확인하면서 하루의 흐름을 짤 수 있습니다.",
              details: [
                "경로 자동 정리",
                "방문 순서",
                "저장한 서클을 지도에 표시",
              ],
            },
          ],
        },
      ],
    },
    shared: {
      title: "모두의 변경이 [[{{실시간}}으로]] 하나의 플랜에.",
      description:
        "공유 플랜에서는 가고 싶은 서클, 메모, 구매 예정을 친구들과 실시간으로 공유합니다. 누군가의 변경이 바로 전해지므로, 각자의 ‘갖고 싶다’와 ‘사러 갈 수 있다’를 언제든 같은 플랜에서 확인할 수 있습니다.",
      points: [
        "서클과 메모 공유",
        "구매 예정과 담당 정리",
        "변경을 실시간으로 공유",
      ],
    },
    footer: {
      topLabel: "ComiNavi 페이지 맨 위로",
      tagline:
        "코미케 준비부터 당일까지. 좋아하는 것을 헤매지 않고 만나러 가기 위해.",
      navigationLabel: "바닥글 탐색",
      privacy: "개인정보",
      notice: "게재 내용은 예고 없이 변경될 수 있습니다.",
    },
  },

  ready: {
    place: "도쿄 빅사이트",
    title: "가기 전에, 세 가지만.",
    lead: "회장에서는 통신이 잘 연결되지 않을 수 있습니다. 집에서 [[Wi-Fi로]] 여기까지 해 두면 당일에 바로 사용할 수 있습니다.",
    steps: [
      {
        title: "Circle.ms 계정으로 로그인하기.",
        description:
          "ComiNavi는 Circle.ms의 코미케Web카탈로그 데이터를 사용합니다. Circle.ms를 이용하는 기능은 코미케Web카탈로그 유료 플랜(Gold 회원) 계정에서만 이용할 수 있습니다. 회원 종류는 먼저 Circle.ms에서 확인해 주세요.",
        shortTitle: "Circle.ms 계정으로 로그인",
        shortDetail:
          "Circle.ms를 이용하는 기능은 코미케Web카탈로그 유료 플랜(Gold 회원) 계정에서만 이용할 수 있습니다.",
      },
      {
        title: "Wi-Fi로 카탈로그를 받아 두기.",
        description:
          "C109 카탈로그는 500MB가 넘습니다. 다운로드가 끝나면 회장 지도와 서클 목록은 인터넷 연결 없이 열립니다. 카탈로그는 업데이트될 수 있으므로, 출발 전날에도 [[Wi-Fi에서]] 앱을 한 번 더 열어 두면 안심입니다.",
        shortTitle: "Wi-Fi로 카탈로그 다운로드",
        shortDetail:
          "다운로드가 끝나면 회장 지도와 서클 목록은 인터넷 연결 없이 열립니다.",
      },
      {
        title: "공유 플랜을 한 번 열어 두기.",
        description:
          "친구들과 계획하고 있다면, 통신이 되는 곳에서 공유 플랜을 한 번 엽니다. 최신 내용이 기기에 저장되어 회장에서도 그대로 볼 수 있습니다. 오프라인에서 변경한 내용은 온라인이 되면 공유됩니다.",
        shortTitle: "참여한 뒤 공유 플랜을 한 번 열기",
        shortDetail:
          "최신 내용이 기기에 저장되어 회장에서도 그대로 볼 수 있습니다.",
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
      label: "C109 공식 해외 참가자 안내",
      href: "https://www.comiket.co.jp/info-a/TAFO/C109TAFO/index_kr.html",
    },
    shortTitle: "회장에 가기 전에",
    shortEvent: "C109는 12월 29일(화)~31일(목), 도쿄 빅사이트",
    shortCatalogDetailC109:
      "C109 카탈로그는 500MB가 넘습니다. 다운로드가 끝나면 회장 지도와 서클 목록은 인터넷 연결 없이 열립니다.",
  },

  invite: {
    documentTitle: (planName) => `${planName}에 참여하기 | ComiNavi`,
    unavailableDocumentTitle: "이 초대는 사용할 수 없습니다 | ComiNavi",
    documentDescription:
      "ComiNavi 공유 플랜 초대를 확인하고 앱에서 참여할 수 있습니다.",
    homeLabel: "ComiNavi 홈",
    about: "ComiNavi 소개",
    orientation: "공유 플랜 초대",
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
      title: "이 초대는 사용할 수 없습니다",
      lead: "링크가 유효하지 않거나, 만료되었거나, 취소되었을 수 있습니다. 초대한 사람에게 새 링크를 요청해 주세요.",
      aboutAction: "ComiNavi 알아보기",
    },
    unchecked: {
      documentTitle: "초대를 확인하지 못했습니다 | ComiNavi",
      status: "지금은 링크를 확인할 수 없습니다.",
      title: "초대를 확인하지 못했습니다",
      lead: "링크는 아직 유효할 수 있습니다. ComiNavi에서 열거나 잠시 후 다시 시도해 주세요.",
    },
  },
};

// The words of every push. An alert is complete text: the installed app may
// not have a `loc-key` that the server knows, and iOS then shows the key.
//
// The Shared Plan sentences are the ones of the in-app inbox (the app's
// Profile.xcstrings). Change them in both places.

export const pushLocales = ["ja", "en", "ko", "zh-Hans", "zh-Hant"] as const;
export type PushLocale = (typeof pushLocales)[number];

/**
 * The language of a registered device. New app versions send exactly one of
 * `pushLocales`; older ones send `Locale.current.identifier`, for example
 * `zh-Hans_JP` or `en_US@rg=jpzzzz`, whose language is the app's as well.
 */
export function pushLocale(identifier: string | null | undefined): PushLocale {
  const parts = (identifier ?? "")
    .split(/[@.]/)[0]!
    .toLowerCase()
    .split(/[-_]/);
  switch (parts[0]) {
    case "en":
    case "ko":
      return parts[0];
    case "zh":
      if (parts.includes("hans")) return "zh-Hans";
      return ["hant", "tw", "hk", "mo"].some((part) => parts.includes(part))
        ? "zh-Hant"
        : "zh-Hans";
    default:
      return "ja";
  }
}

const english = {
  member: "A member",
  you: "you",
  circleAdded: "{actor} added a circle",
  circleRemoved: "{actor} removed a circle",
  circleChosen: "{actor} chose what to keep for a circle",
  circleMemo: "{actor} edited a circle memo",
  circleStatus: "{actor} updated a circle's status",
  circleAndPurchaseAdded: "{actor} added a circle and a purchase",
  purchaseAdded: "{actor} added a purchase",
  purchaseAddedItem: "{actor} added “{item}”",
  purchaseUpdatedItem: "{actor} updated “{item}”",
  purchaseRemoved: "{actor} removed a purchase",
  purchaseRemovedItem: "{actor} removed “{item}”",
  purchaseRemovedYours: "{actor} removed your “{item}”",
  purchaseChosen: "{actor} chose what to keep for a purchase",
  purchaseChosenItem: "{actor} chose what to keep for “{item}”",
  wanted: "{actor} changed the wanted quantity to {count}",
  wantedItem: "{actor} changed the wanted quantity of “{item}” to {count}",
  buyerChanged: "{actor} changed who buys a purchase",
  buyerChangedItem: "{actor} changed who buys “{item}”",
  buying: "{actor} will buy {count}",
  buyingItem: "{actor} will buy {count} of “{item}”",
  notBuying: "{actor} is no longer buying this",
  notBuyingItem: "{actor} is no longer buying “{item}”",
  assigned: "{actor} assigned {count} to {buyer}",
  assignedItem: "{actor} assigned {count} of “{item}” to {buyer}",
  unassigned: "{actor} took {buyer} off this purchase",
  unassignedItem: "{actor} took {buyer} off “{item}”",
  bought: "{actor} marked {count} bought",
  boughtItem: "{actor} marked {count} of “{item}” bought",
  notBought: "{actor} marked this not bought",
  notBoughtItem: "{actor} marked “{item}” not bought",
  conflict: "A change in this plan needs review",
  activity: "Plan activity",
  // Two or more changes in one alert.
  summary: "{count} changes",
  summaryByActor: "{actor} made {count} changes",
  personalSummary: "{count} changes affect you",
  assignedSummary: "{actor} assigned you {count} purchases",
  conflictSummary: "{count} changes in this plan need review",
  // Updates of a favorite circle.
  updateAbsent: "{circle} is absent",
  updateSoldOut: "{circle} sold out",
  updateLowStock: "{circle} is low on stock",
  updateAway: "{circle} is temporarily away",
  updatePresent: "{circle} is back at their space",
  updateClosed: "{circle} has packed up",
  updateItemList: "{circle} updated their item list",
  updateCover: "{circle} posted a cover",
  updateOther: "New update from {circle}",
  updateBody: "See the post by @{handle}",
};

type PushTextKey = keyof typeof english;

const texts: Record<PushLocale, Record<PushTextKey, string>> = {
  en: english,
  ja: {
    member: "メンバー",
    you: "あなた",
    circleAdded: "{actor}がサークルを追加しました",
    circleRemoved: "{actor}がサークルを削除しました",
    circleChosen: "{actor}がサークルに残す内容を選びました",
    circleMemo: "{actor}がサークルのメモを編集しました",
    circleStatus: "{actor}がサークルの状況を更新しました",
    circleAndPurchaseAdded: "{actor}がサークルと購入物を追加しました",
    purchaseAdded: "{actor}が購入物を追加しました",
    purchaseAddedItem: "{actor}が「{item}」を追加しました",
    purchaseUpdatedItem: "{actor}が「{item}」を更新しました",
    purchaseRemoved: "{actor}が購入物を削除しました",
    purchaseRemovedItem: "{actor}が「{item}」を削除しました",
    purchaseRemovedYours: "{actor}があなたの「{item}」を削除しました",
    purchaseChosen: "{actor}が購入物に残す内容を選びました",
    purchaseChosenItem: "{actor}が「{item}」に残す内容を選びました",
    wanted: "{actor}が希望数を{count}に変更しました",
    wantedItem: "{actor}が「{item}」の希望数を{count}に変更しました",
    buyerChanged: "{actor}が購入担当を変更しました",
    buyerChangedItem: "{actor}が「{item}」の担当を変更しました",
    buying: "{actor}が{count}点買います",
    buyingItem: "{actor}が「{item}」を{count}点買います",
    notBuying: "{actor}が購入担当を外れました",
    notBuyingItem: "{actor}が「{item}」の担当を外れました",
    assigned: "{actor}が{buyer}に{count}点を割り当てました",
    assignedItem: "{actor}が{buyer}に「{item}」{count}点を割り当てました",
    unassigned: "{actor}が{buyer}を購入担当から外しました",
    unassignedItem: "{actor}が{buyer}を「{item}」の担当から外しました",
    bought: "{actor}が{count}点を購入済みにしました",
    boughtItem: "{actor}が「{item}」{count}点を購入済みにしました",
    notBought: "{actor}が購入済みを取り消しました",
    notBoughtItem: "{actor}が「{item}」の購入済みを取り消しました",
    conflict: "このプランの変更に確認が必要です",
    activity: "プランのアクティビティ",
    summary: "{count}件の変更",
    summaryByActor: "{actor}による{count}件の変更",
    personalSummary: "あなたに関わる変更が{count}件あります",
    assignedSummary: "{actor}が{count}件の購入をあなたに割り当てました",
    conflictSummary: "このプランの変更{count}件に確認が必要です",
    updateAbsent: "{circle} は欠席です",
    updateSoldOut: "{circle} は完売しました",
    updateLowStock: "{circle} は残りわずかです",
    updateAway: "{circle} は一時離席中です",
    updatePresent: "{circle} がスペースに戻りました",
    updateClosed: "{circle} は撤収しました",
    updateItemList: "{circle} のお品書きが更新されました",
    updateCover: "{circle} の表紙が公開されました",
    updateOther: "{circle} から新しいお知らせ",
    updateBody: "@{handle} の投稿を確認してください。",
  },
  ko: {
    member: "멤버",
    you: "나",
    circleAdded: "{actor} 님이 서클을 추가했습니다",
    circleRemoved: "{actor} 님이 서클을 삭제했습니다",
    circleChosen: "{actor} 님이 서클에 남길 내용을 선택했습니다",
    circleMemo: "{actor} 님이 서클 메모를 편집했습니다",
    circleStatus: "{actor} 님이 서클 상태를 업데이트했습니다",
    circleAndPurchaseAdded: "{actor} 님이 서클과 구매 항목을 추가했습니다",
    purchaseAdded: "{actor} 님이 구매 항목을 추가했습니다",
    purchaseAddedItem: "{actor} 님이 ‘{item}’\u2060을\u2060(를) 추가했습니다",
    purchaseUpdatedItem: "{actor} 님이 ‘{item}’\u2060을\u2060(를) 수정했습니다",
    purchaseRemoved: "{actor} 님이 구매 항목을 삭제했습니다",
    purchaseRemovedItem: "{actor} 님이 ‘{item}’\u2060을\u2060(를) 삭제했습니다",
    purchaseRemovedYours:
      "{actor} 님이 내 ‘{item}’\u2060을\u2060(를) 삭제했습니다",
    purchaseChosen: "{actor} 님이 구매 항목에 남길 내용을 선택했습니다",
    purchaseChosenItem: "{actor} 님이 ‘{item}’에 남길 내용을 선택했습니다",
    wanted: "{actor} 님이 원하는 수량을 {count}개로 바꿨습니다",
    wantedItem: "{actor} 님이 ‘{item}’의 원하는 수량을 {count}개로 바꿨습니다",
    buyerChanged: "{actor} 님이 구매 담당자를 바꿨습니다",
    buyerChangedItem: "{actor} 님이 ‘{item}’의 구매 담당자를 바꿨습니다",
    buying: "{actor} 님이 {count}개를 삽니다",
    buyingItem: "{actor} 님이 ‘{item}’ {count}개를 삽니다",
    notBuying: "{actor} 님이 구매 담당에서 빠졌습니다",
    notBuyingItem: "{actor} 님이 ‘{item}’의 구매 담당에서 빠졌습니다",
    assigned: "{actor} 님이 {buyer}에게 {count}개를 배정했습니다",
    assignedItem: "{actor} 님이 {buyer}에게 ‘{item}’ {count}개를 배정했습니다",
    unassigned: "{actor} 님이 {buyer}의 구매 담당을 해제했습니다",
    unassignedItem:
      "{actor} 님이 ‘{item}’에서 {buyer}의 구매 담당을 해제했습니다",
    bought: "{actor} 님이 {count}개를 구매 완료로 표시했습니다",
    boughtItem: "{actor} 님이 ‘{item}’ {count}개를 구매 완료로 표시했습니다",
    notBought: "{actor} 님이 구매 완료를 취소했습니다",
    notBoughtItem: "{actor} 님이 ‘{item}’의 구매 완료를 취소했습니다",
    conflict: "이 플랜의 변경 사항을 검토해야 합니다",
    activity: "플랜 활동",
    summary: "변경 {count}건",
    summaryByActor: "{actor} 님의 변경 {count}건",
    personalSummary: "나와 관련된 변경이 {count}건 있습니다",
    assignedSummary: "{actor} 님이 나에게 구매 {count}건을 배정했습니다",
    conflictSummary: "이 플랜의 변경 사항 {count}건을 검토해야 합니다",
    updateAbsent: "{circle} 서클이 결석했습니다",
    updateSoldOut: "{circle} 서클이 완판되었습니다",
    updateLowStock: "{circle} 서클의 재고가 얼마 남지 않았습니다",
    updateAway: "{circle} 서클이 잠시 자리를 비웠습니다",
    updatePresent: "{circle} 서클이 자리로 돌아왔습니다",
    updateClosed: "{circle} 서클이 철수했습니다",
    updateItemList: "{circle} 서클의 판매 목록이 업데이트되었습니다",
    updateCover: "{circle} 서클의 표지가 공개되었습니다",
    updateOther: "{circle} 서클의 새 소식",
    updateBody: "@{handle} 님의 게시물을 확인해 주세요.",
  },
  "zh-Hans": {
    member: "一位成员",
    you: "你",
    circleAdded: "{actor} 添加了一个社团",
    circleRemoved: "{actor} 移除了一个社团",
    circleChosen: "{actor} 选择了社团要保留的内容",
    circleMemo: "{actor} 编辑了社团备注",
    circleStatus: "{actor} 更新了社团状态",
    circleAndPurchaseAdded: "{actor} 添加了社团和购买项目",
    purchaseAdded: "{actor} 添加了一个购买项目",
    purchaseAddedItem: "{actor} 添加了“{item}”",
    purchaseUpdatedItem: "{actor} 更新了“{item}”",
    purchaseRemoved: "{actor} 移除了一个购买项目",
    purchaseRemovedItem: "{actor} 移除了“{item}”",
    purchaseRemovedYours: "{actor} 移除了你的“{item}”",
    purchaseChosen: "{actor} 选择了购买项目要保留的内容",
    purchaseChosenItem: "{actor} 选择了“{item}”要保留的内容",
    wanted: "{actor} 将想要的数量改为 {count}",
    wantedItem: "{actor} 将“{item}”想要的数量改为 {count}",
    buyerChanged: "{actor} 更改了购买负责人",
    buyerChangedItem: "{actor} 更改了“{item}”的购买负责人",
    buying: "{actor} 会买 {count} 件",
    buyingItem: "{actor} 会买 {count} 件“{item}”",
    notBuying: "{actor} 不再负责购买",
    notBuyingItem: "{actor} 不再负责购买“{item}”",
    assigned: "{actor} 把 {count} 件分配给了{buyer}",
    assignedItem: "{actor} 把 {count} 件“{item}”分配给了{buyer}",
    unassigned: "{actor} 取消了{buyer}的购买分配",
    unassignedItem: "{actor} 取消了{buyer}对“{item}”的购买分配",
    bought: "{actor} 将 {count} 件标记为已购买",
    boughtItem: "{actor} 将 {count} 件“{item}”标记为已购买",
    notBought: "{actor} 取消了已购买标记",
    notBoughtItem: "{actor} 取消了“{item}”的已购买标记",
    conflict: "此计划中的一项更改需要查看",
    activity: "计划动态",
    summary: "{count} 项更改",
    summaryByActor: "{actor} 做了 {count} 项更改",
    personalSummary: "有 {count} 项更改与你有关",
    assignedSummary: "{actor} 把 {count} 个购买项目分配给了你",
    conflictSummary: "此计划中有 {count} 项更改需要查看",
    updateAbsent: "{circle} 缺席",
    updateSoldOut: "{circle} 已售罄",
    updateLowStock: "{circle} 所剩不多",
    updateAway: "{circle} 暂时离席",
    updatePresent: "{circle} 已回到摊位",
    updateClosed: "{circle} 已撤摊",
    updateItemList: "{circle} 更新了商品一览",
    updateCover: "{circle} 公开了封面",
    updateOther: "{circle} 有新消息",
    updateBody: "查看 @{handle} 的投稿",
  },
  "zh-Hant": {
    member: "一位成員",
    you: "你",
    circleAdded: "{actor} 新增了一個社團",
    circleRemoved: "{actor} 移除了一個社團",
    circleChosen: "{actor} 選擇了社團要保留的內容",
    circleMemo: "{actor} 編輯了社團備註",
    circleStatus: "{actor} 更新了社團狀態",
    circleAndPurchaseAdded: "{actor} 新增了社團和購買項目",
    purchaseAdded: "{actor} 新增了一個購買項目",
    purchaseAddedItem: "{actor} 新增了「{item}」",
    purchaseUpdatedItem: "{actor} 更新了「{item}」",
    purchaseRemoved: "{actor} 移除了一個購買項目",
    purchaseRemovedItem: "{actor} 移除了「{item}」",
    purchaseRemovedYours: "{actor} 移除了你的「{item}」",
    purchaseChosen: "{actor} 選擇了購買項目要保留的內容",
    purchaseChosenItem: "{actor} 選擇了「{item}」要保留的內容",
    wanted: "{actor} 將想要的數量改為 {count}",
    wantedItem: "{actor} 將「{item}」想要的數量改為 {count}",
    buyerChanged: "{actor} 更改了購買負責人",
    buyerChangedItem: "{actor} 更改了「{item}」的購買負責人",
    buying: "{actor} 會買 {count} 件",
    buyingItem: "{actor} 會買 {count} 件「{item}」",
    notBuying: "{actor} 不再負責購買",
    notBuyingItem: "{actor} 不再負責購買「{item}」",
    assigned: "{actor} 把 {count} 件分配給了{buyer}",
    assignedItem: "{actor} 把 {count} 件「{item}」分配給了{buyer}",
    unassigned: "{actor} 取消了{buyer}的購買分配",
    unassignedItem: "{actor} 取消了{buyer}對「{item}」的購買分配",
    bought: "{actor} 將 {count} 件標記為已購買",
    boughtItem: "{actor} 將 {count} 件「{item}」標記為已購買",
    notBought: "{actor} 取消了已購買標記",
    notBoughtItem: "{actor} 取消了「{item}」的已購買標記",
    conflict: "此計畫中的一項變更需要查看",
    activity: "計畫動態",
    summary: "{count} 項變更",
    summaryByActor: "{actor} 做了 {count} 項變更",
    personalSummary: "有 {count} 項變更與你有關",
    assignedSummary: "{actor} 把 {count} 個購買項目分配給了你",
    conflictSummary: "此計畫中有 {count} 項變更需要查看",
    updateAbsent: "{circle} 缺席",
    updateSoldOut: "{circle} 已售罄",
    updateLowStock: "{circle} 所剩不多",
    updateAway: "{circle} 暫時離席",
    updatePresent: "{circle} 已回到攤位",
    updateClosed: "{circle} 已撤攤",
    updateItemList: "{circle} 更新了商品一覽",
    updateCover: "{circle} 公開了封面",
    updateOther: "{circle} 有新消息",
    updateBody: "查看 @{handle} 的投稿",
  },
};

function text(
  locale: PushLocale,
  key: PushTextKey,
  values: Partial<
    Record<"actor" | "item" | "buyer" | "circle" | "handle", string>
  > & { count?: number } = {},
): string {
  return texts[locale][key].replace(/\{(\w+)\}/g, (_, name: string) =>
    String(values[name as keyof typeof values] ?? ""),
  );
}

/** A name as the sentences use it: Japanese adds さん, as the app does. */
function personName(locale: PushLocale, name: string | null): string {
  const value = clip(name, 40);
  if (!value) return text(locale, "member");
  return locale === "ja" ? `${value}さん` : value;
}

/** One line of at most `maximum` characters, so a payload stays under 4 KiB. */
function clip(value: string | null | undefined, maximum: number): string {
  const characters = Array.from((value ?? "").replace(/\s+/g, " ").trim());
  return characters.length > maximum
    ? `${characters.slice(0, maximum - 1).join("")}…`
    : characters.join("");
}

export interface SharedPlanPushEvent {
  eventType: string;
  actorPublicID: string | null;
  actorName: string | null;
  /** The operation's typed payload; empty for a conflict. */
  payload: Record<string, unknown>;
  reactivated?: boolean;
  itemName: string | null;
  /** Public ID of the member who asked for the item. */
  requesterPublicID: string | null;
  buyerName: string | null;
  circleName: string | null;
}

export interface SharedPlanPushAlert {
  planName: string;
  recipientPublicID: string;
  importance: "routine" | "personal" | "conflict";
  /** How many changes the alert stands for. */
  count: number;
  /** The only person behind all the changes; undefined when several are. */
  soleActorName: string | null | undefined;
  /** Every change made the recipient a buyer. */
  allAssignments: boolean;
  /** The changes themselves, oldest first, when there are at most two. */
  events: readonly SharedPlanPushEvent[];
}

export function sharedPlanPushText(
  locale: PushLocale,
  alert: SharedPlanPushAlert,
): { title: string; subtitle?: string; body: string } {
  const title = clip(alert.planName, 80) || "ComiNavi";
  const [first, second] = alert.events;
  const isCircleWithPurchase =
    alert.count === 2 &&
    first !== undefined &&
    second !== undefined &&
    isCircleAndPurchase(first, second);
  if (first && (alert.count === 1 || isCircleWithPurchase)) {
    const circle = clip(first.circleName, 60);
    return {
      title,
      ...(circle ? { subtitle: circle } : {}),
      body: isCircleWithPurchase
        ? text(locale, "circleAndPurchaseAdded", {
            actor: personName(locale, first.actorName),
          })
        : sentence(locale, first, alert.recipientPublicID),
    };
  }
  return { title, body: summary(locale, alert) };
}

function summary(locale: PushLocale, alert: SharedPlanPushAlert): string {
  const { count } = alert;
  if (alert.importance === "conflict")
    return text(locale, "conflictSummary", { count });
  const actor =
    alert.soleActorName === undefined
      ? undefined
      : personName(locale, alert.soleActorName);
  if (alert.importance === "personal") {
    return actor !== undefined && alert.allAssignments
      ? text(locale, "assignedSummary", { actor, count })
      : text(locale, "personalSummary", { count });
  }
  return actor === undefined
    ? text(locale, "summary", { count })
    : text(locale, "summaryByActor", { actor, count });
}

/** Adding a purchase at a new circle writes two events; the app shows one. */
function isCircleAndPurchase(
  first: SharedPlanPushEvent,
  second: SharedPlanPushEvent,
): boolean {
  const circle = [first, second].find(
    (event) => event.eventType === "shared_plan.circle.presence.v1",
  );
  const purchase = [first, second].find(
    (event) => event.eventType === "shared_plan.need.create.v1",
  );
  return (
    circle?.payload.state === "active" &&
    !purchase?.reactivated &&
    circle.payload.wcID === purchase?.payload.wcID &&
    circle.actorPublicID === purchase?.actorPublicID
  );
}

function sentence(
  locale: PushLocale,
  event: SharedPlanPushEvent,
  recipientPublicID: string,
): string {
  const { payload } = event;
  const actor = personName(locale, event.actorName);
  const item = clip(event.itemName, 80);
  const say = (
    plain: PushTextKey,
    withItem: PushTextKey,
    values: { buyer?: string; count?: number } = {},
  ) => text(locale, item ? withItem : plain, { actor, item, ...values });

  switch (event.eventType) {
    case "shared_plan.circle.presence.v1":
      return text(
        locale,
        payload.state === "removed" ? "circleRemoved" : "circleAdded",
        { actor },
      );
    case "shared_plan.circle.resolve_parent.v1":
      return text(locale, "circleChosen", { actor });
    case "shared_plan.circle.memo.splice.v1":
      return text(locale, "circleMemo", { actor });
    case "shared_plan.circle.communication.set.v1":
      return text(locale, "circleStatus", { actor });
    case "shared_plan.need.create.v1":
      if (event.reactivated && typeof payload.itemName === "string")
        return text(locale, "purchaseUpdatedItem", {
          actor,
          item: clip(payload.itemName, 80),
        });
      return say("purchaseAdded", "purchaseAddedItem");
    case "shared_plan.need.delete.v1":
      return say(
        "purchaseRemoved",
        event.requesterPublicID === recipientPublicID
          ? "purchaseRemovedYours"
          : "purchaseRemovedItem",
      );
    case "shared_plan.need.resolve_parent.v1":
      return say("purchaseChosen", "purchaseChosenItem");
    case "shared_plan.need.wanted_quantity.v1":
      return say("wanted", "wantedItem", {
        count: Number(payload.wantedQuantity),
      });
    case "shared_plan.need.fulfilled_quantity.v1": {
      const count = Number(payload.fulfilledQuantity);
      return count === 0
        ? say("notBought", "notBoughtItem")
        : say("bought", "boughtItem", { count });
    }
    case "shared_plan.need.buyer_allocation.v1": {
      const count = Number(payload.quantity);
      if (payload.buyerUserID === event.actorPublicID) {
        return count === 0
          ? say("notBuying", "notBuyingItem")
          : say("buying", "buyingItem", { count });
      }
      const isRecipient = payload.buyerUserID === recipientPublicID;
      if (!isRecipient && !event.buyerName)
        return say("buyerChanged", "buyerChangedItem");
      const buyer = isRecipient
        ? text(locale, "you")
        : personName(locale, event.buyerName);
      return count === 0
        ? say("unassigned", "unassignedItem", { buyer })
        : say("assigned", "assignedItem", { buyer, count });
    }
    case "shared_plan.conflict.v1":
      return text(locale, "conflict");
    default:
      return text(locale, "activity");
  }
}

const circleUpdateTitles: Record<string, PushTextKey> = {
  attendance_absent: "updateAbsent",
  inventory_sold_out: "updateSoldOut",
  inventory_low_stock: "updateLowStock",
  presence_temporarily_away: "updateAway",
  presence_present: "updatePresent",
  presence_closed: "updateClosed",
  shinagaki_published: "updateItemList",
  cover_published: "updateCover",
};

export function circleUpdatePushText(
  locale: PushLocale,
  update: {
    updateKind: string;
    circleName: string;
    authorHandle: string;
    postText: string;
  },
): { title: string; body: string } {
  const post = update.postText.replace(/\s+/g, " ").trim().slice(0, 140);
  return {
    title: text(
      locale,
      circleUpdateTitles[update.updateKind] ?? "updateOther",
      { circle: update.circleName || `@${update.authorHandle}` },
    ),
    body: post || text(locale, "updateBody", { handle: update.authorHandle }),
  };
}

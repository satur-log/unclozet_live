import { customerFor, customerIds, deliveryIssues, distance, hasSavedDelivery, normalizedDelivery, sameDelivery } from "./model";
import { canonicalInstagramId } from "./shipping-parser";
import type { Broadcast, DashboardState, Delivery, Order, PaymentAccount, Settlement } from "./types";

// 주문자 화면(방송 정산 확인 · 배송정보 접수 · 상태 확인).
// 판매자 화면의 방송 내역 흐름은 그대로 두고, 주문자가 DM 대신 직접 남긴 배송정보를 같은 주문에 채운다.
// 입금 확인은 여기서 하지 않는다. 주문자 접수는 "입금 전 + 배송정보 있음"으로만 남고, 판매자가 입금 확인을 누른다.

/** FORM 입금 대기 · REPORTED 입금 확인 중 · READY 출력 대기 · COMPLETED 송장 대기 · SHIPPED 발송 완료 */
export type BuyerStage = "FORM" | "REPORTED" | "READY" | "COMPLETED" | "SHIPPED";
export type BuyerView = {
  broadcast: Broadcast;
  settlement: Settlement;
  order: Order | undefined;
  stage: BuyerStage;
  /** 본인 확인(연락처 뒤 4자리)을 거친 경우에만 채운다. 처음 주문하는 사람은 null. */
  savedDelivery: Delivery | null;
  /** 입금 계좌. 판매자가 아직 정하지 않았으면 null. */
  payment: PaymentAccount | null;
};
/** candidates: 아이디가 정확히 같지 않을 때 고를 수 있는 정산 줄. 판매자가 아이디를 틀리게 적는 일이 많아서 둔다. */
export type BuyerLookup = { ok: true; view: BuyerView } | { ok: false; message: string; candidates?: Settlement[] };
export type BuyerInput = { delivery: Delivery; shippingMessage: string; depositorName: string; /** 주문자가 적은 아이디(정산 아이디와 다르면 판매자에게 보여준다) */ typedInstagramId?: string };

/** 주문자가 적은 아이디와 비슷한 정산 아이디. 점·밑줄 차이, 오타 몇 글자, 앞부분만 적은 경우를 잡는다. */
export function similarSettlements(broadcast: Broadcast, typed: string): Settlement[] {
  const key = canonicalInstagramId(typed);
  if (!key) return [];
  const shape = (value: string) => value.replace(/[._\d]/g, "");
  const score = (settlement: Settlement) => {
    const other = canonicalInstagramId(settlement.instagramId);
    if (!other) return Infinity;
    if (shape(key) && shape(key) === shape(other)) return 0;
    const short = key.length < other.length ? key : other; const long = short === key ? other : key;
    if (short.length >= 3 && long.includes(short)) return 1;
    const gap = distance(key, other);
    return gap <= Math.max(1, Math.floor(Math.max(key.length, other.length) / 4)) ? 1 + gap : Infinity;
  };
  return broadcast.settlements.map((settlement) => ({ settlement, value: score(settlement) }))
    .filter((item) => item.value !== Infinity).sort((a, b) => a.value - b.value).slice(0, 5).map((item) => item.settlement);
}

const digits = (value: string) => value.replace(/\D/g, "");
const clean = (value: string) => value.trim().replace(/\s+/g, " ");
const filled = (payment: PaymentAccount | undefined): payment is PaymentAccount => Boolean(payment?.bankName.trim() && payment.bankAccount.trim() && payment.bankHolder.trim());

/** 입금 계좌(방송 공통). 아직 정하지 않았으면 null. */
export function paymentFor(state: DashboardState): PaymentAccount | null {
  return filled(state.payment) ? { ...state.payment } : null;
}

export function savePaymentAccount(state: DashboardState, payment: PaymentAccount): DashboardState {
  const next = { bankName: clean(payment.bankName), bankAccount: clean(payment.bankAccount), bankHolder: clean(payment.bankHolder) };
  if (!next.bankName || !next.bankAccount || !next.bankHolder) throw new Error("은행, 계좌번호, 예금주를 모두 입력하세요.");
  if (!/^[\d\s-]+$/.test(next.bankAccount)) throw new Error("계좌번호는 숫자와 - 로만 입력하세요.");
  return { ...state, payment: next };
}

export const BUYER_WINDOW_DAYS = 7;
export type BuyerBroadcast = { id: string; createdAt: string };

/** 고정 링크에서 볼 수 있는 방송. 정산이 있는 최근 1주일 방송만, 최근 방송부터. */
export function recentBuyerBroadcasts(state: DashboardState, now = new Date()): BuyerBroadcast[] {
  const from = now.getTime() - BUYER_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return state.broadcasts.filter((item) => item.settlements.length && new Date(item.createdAt).getTime() >= from)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((item) => ({ id: item.id, createdAt: item.createdAt }));
}

/** 주문자 아이디로 최근 1주일 방송을 찾는다. 같은 아이디가 있는 방송과, 아이디가 비슷하게 적힌 방송을 함께 돌려준다.
 *  판매자가 방송마다 아이디를 다르게 적기도 해서, 같은 아이디가 있는 방송이 있어도 비슷한 방송을 빼지 않는다. */
export function findBuyerBroadcasts(state: DashboardState, instagramId: string, now = new Date()): { exact: BuyerBroadcast[]; similar: BuyerBroadcast[] } {
  const key = canonicalInstagramId(instagramId);
  if (!key) return { exact: [], similar: [] };
  const recent = recentBuyerBroadcasts(state, now);
  const byId = new Map(state.broadcasts.map((item) => [item.id, item]));
  const exact = recent.filter((item) => byId.get(item.id)!.settlements.some((settlement) => canonicalInstagramId(settlement.instagramId) === key));
  const similar = recent.filter((item) => !exact.includes(item) && similarSettlements(byId.get(item.id)!, key).length);
  return { exact, similar };
}

/** 이 주문의 배송정보를 볼 때 확인할 연락처. 주문에 이미 배송정보가 있으면 그 번호로 확인한다. */
function knownPhone(order: Order | undefined) {
  return order?.delivery && digits(order.delivery.phone).length >= 4 ? digits(order.delivery.phone) : "";
}

export type BuyerOrderCard = { broadcastId: string; createdAt: string; view: BuyerView };
export type BuyerHome =
  | { ok: true; cards: BuyerOrderCard[]; similar: BuyerBroadcast[]; depositorName: string; needsPhone: boolean }
  | { ok: false; message: string; needsPhone: boolean; recent: BuyerBroadcast[] };

/** 주문자 "내 주문" 화면. 최근 1주일 방송에서 이 아이디의 주문을 모두 모은다.
 *  - 정산 아이디가 같거나, 예전에 주문자가 이 아이디로 직접 골라 접수한 주문(buyerReport.instagramId)이면 내 주문.
 *  - 배송정보가 있는 주문이 하나라도 있으면 연락처 뒤 4자리가 맞아야 연다(인스타 아이디는 누구나 알 수 있어서).
 *  - 아이디가 조금 다르게 적힌 방송은 similar로 따로 알려 주고, 주문자가 직접 고르게 한다. */
export function buyerHome(state: DashboardState, instagramId: string, phoneLast4: string, now = new Date()): BuyerHome {
  const key = canonicalInstagramId(instagramId);
  const recent = recentBuyerBroadcasts(state, now);
  if (!key) return { ok: false, message: "인스타그램 아이디를 입력해 주세요.", needsPhone: false, recent: [] };
  const cards: BuyerOrderCard[] = [];
  const similar: BuyerBroadcast[] = [];
  let needsPhone = false;
  let locked = false;
  // 판매자가 고객 관리에서 아이디를 합쳤으면(예: sangeun_ → sangeun) 합쳐진 아이디로 적힌 주문도 내 주문이다.
  const customer = customerFor(state, key);
  const mine = new Set(customer ? customerIds(customer) : [key]);
  for (const item of recent) {
    const broadcast = state.broadcasts.find((b) => b.id === item.id)!;
    const settlement = broadcast.settlements.find((s) => canonicalInstagramId(s.instagramId) === key)
      ?? broadcast.settlements.find((s) => mine.has(canonicalInstagramId(s.instagramId)))
      ?? broadcast.settlements.find((s) => broadcast.orders.some((o) => o.settlementId === s.id && (mine.has(canonicalInstagramId(o.instagramId)) || (o.buyerReport?.instagramId && mine.has(o.buyerReport.instagramId)))));
    if (!settlement) { if (similarSettlements(broadcast, key).length) similar.push(item); continue; }
    if (knownPhone(broadcast.orders.find((o) => o.settlementId === settlement.id))) needsPhone = true;
    const found = buyerLookup(state, broadcast.id, settlement.instagramId, phoneLast4, settlement.id);
    if (!found.ok) { locked = true; continue; }
    cards.push({ broadcastId: broadcast.id, createdAt: broadcast.createdAt, view: found.view });
  }
  if (locked) return { ok: false, message: digits(phoneLast4) ? "연락처 뒤 4자리가 맞지 않아요. 번호가 바뀌었다면 판매자에게 DM으로 알려 주세요." : "이전에 주문한 적이 있는 아이디예요. 연락처 뒤 4자리를 입력해 주세요.", needsPhone: true, recent: [] };
  if (!cards.length && !similar.length) return { ok: false, message: recent.length ? `최근 ${BUYER_WINDOW_DAYS}일 방송에서 이 아이디를 찾지 못했어요. 판매자가 아이디를 다르게 적었을 수 있으니 주문한 방송을 골라 주세요.` : `최근 ${BUYER_WINDOW_DAYS}일 안에 정산된 방송이 없어요.`, needsPhone: false, recent };
  // 입금자명은 지난번에 쓴 이름을 기본값으로 둔다.
  const reports = state.broadcasts.flatMap((b) => b.orders.filter((o) => o.buyerReport && (canonicalInstagramId(o.instagramId) === key || o.buyerReport.instagramId === key)).map((o) => o.buyerReport!));
  const depositorName = reports.sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))[0]?.depositorName ?? "";
  return { ok: true, cards, similar, depositorName, needsPhone };
}

/** 정산 분석 뒤, 정산 내용이 실제로 바뀌었으면 그 방송에 정산 시각을 남긴다(주문자 화면 공지용).
 *  지금은 /test 방송 내역에서만 부른다. 운영 방송 데이터에는 남기지 않는다. */
export function stampSettlement(before: DashboardState, after: DashboardState, broadcastId: string, at = new Date().toISOString()): DashboardState {
  const key = (state: DashboardState) => JSON.stringify(state.broadcasts.find((b) => b.id === broadcastId)?.settlements.map(({ instagramId, total, items }) => [instagramId, total, items]) ?? []);
  const broadcast = after.broadcasts.find((b) => b.id === broadcastId);
  if (!broadcast) return after;
  if (!broadcast.settlements.length) { const { settledAt: _settledAt, ...rest } = broadcast; return { ...after, broadcasts: after.broadcasts.map((b) => b.id === broadcastId ? rest : b) }; }
  if (key(before) === key(after)) return after;
  return { ...after, broadcasts: after.broadcasts.map((b) => b.id === broadcastId ? { ...b, settledAt: at } : b) };
}

/** 주문자 화면 공지. 최근 1주일 방송 중 정산이 올라온 방송을, 정산이 최근에 바뀐 순서로. */
export function settlementNotices(state: DashboardState, now = new Date()) {
  const ids = new Set(recentBuyerBroadcasts(state, now).map((item) => item.id));
  return state.broadcasts.filter((item) => ids.has(item.id))
    .map((item) => ({ id: item.id, createdAt: item.createdAt, settledAt: item.settledAt ?? null }))
    .sort((a, b) => (b.settledAt ?? b.createdAt).localeCompare(a.settledAt ?? a.createdAt));
}

export type SettlementSection = { label: string | null; settlements: Settlement[] };
const SETTLEMENT_LINE = /^\s*@?([A-Za-z0-9._]+)\s*[:\-–—]\s*.+$/;
/** "1." "2)" "3번" 처럼 숫자로 시작하는 줄. 숫자 바로 뒤에 숫자가 오면(1.29 같은 금액) 구역으로 보지 않는다. */
const SECTION_LINE = /^\s*(\d{1,3})\s*(?:[.)]|번)(?!\d)\s*(.*?)\s*$/;

/** 정산 입력에 적어 둔 구역(1. 2. …) 순서대로 정산을 나눈다. 구역 줄이 없으면 구역 하나(label null)로 돌려준다. */
export function settlementSections(broadcast: Broadcast): SettlementSection[] {
  const byKey = new Map(broadcast.settlements.map((item) => [canonicalInstagramId(item.instagramId), item]));
  const sections: SettlementSection[] = [{ label: null, settlements: [] }];
  for (const line of broadcast.memo.split(/\r?\n/)) {
    const id = line.match(SETTLEMENT_LINE)?.[1];
    if (id) {
      const settlement = byKey.get(canonicalInstagramId(id));
      const current = sections[sections.length - 1];
      if (settlement && !current.settlements.includes(settlement)) current.settlements.push(settlement);
      continue;
    }
    const header = line.match(SECTION_LINE);
    if (header) sections.push({ label: `${Number(header[1])}구역${header[2] ? ` · ${header[2]}` : ""}`, settlements: [] });
  }
  // 정산은 있는데 입력 줄에서 못 찾은 것(예전 데이터)은 맨 끝에 모은다.
  const placed = new Set(sections.flatMap((section) => section.settlements));
  const rest = broadcast.settlements.filter((item) => !placed.has(item));
  if (rest.length) sections.push({ label: sections.length > 1 ? "기타" : null, settlements: rest });
  return sections.filter((section) => section.settlements.length);
}

/** settlementId를 주면(후보에서 고른 경우) 아이디 대신 그 정산 줄을 연다. */
export function buyerLookup(state: DashboardState, broadcastId: string, instagramId: string, phoneLast4: string, settlementId?: string): BuyerLookup {
  const broadcast = state.broadcasts.find((item) => item.id === broadcastId);
  if (!broadcast) return { ok: false, message: "방송을 찾을 수 없어요. 링크를 다시 확인해 주세요." };
  const key = canonicalInstagramId(instagramId);
  if (!key) return { ok: false, message: "인스타그램 아이디를 입력해 주세요." };
  const settlement = settlementId
    ? broadcast.settlements.find((item) => item.id === settlementId)
    : broadcast.settlements.find((item) => canonicalInstagramId(item.instagramId) === key);
  if (!settlement) {
    const candidates = similarSettlements(broadcast, instagramId);
    return { ok: false, message: candidates.length ? "같은 아이디는 없지만 비슷한 아이디가 있어요. 내 정산을 골라 주세요." : "이 방송 정산에서 같은 아이디를 찾지 못했어요. 전체 정산에서 내 주문을 찾아 주세요.", candidates };
  }
  const order = broadcast.orders.find((item) => item.settlementId === settlement.id);
  // 인스타그램 아이디는 누구나 알 수 있어서, 배송정보가 이미 있는 주문은 연락처 뒤 4자리가 맞아야 연다.
  const phone = knownPhone(order);
  const last4 = digits(phoneLast4);
  if (phone && last4 !== phone.slice(-4)) {
    return { ok: false, message: last4 ? "연락처 뒤 4자리가 맞지 않아요. 번호가 바뀌었다면 판매자에게 DM으로 알려 주세요." : "이전에 받은 배송정보가 있어요. 연락처 뒤 4자리를 입력해 주세요." };
  }
  const stage: BuyerStage = order?.status === "COMPLETED" ? order.trackingNo ? "SHIPPED" : "COMPLETED" : order?.status === "READY" ? "READY" : order?.buyerReport ? "REPORTED" : "FORM";
  return { ok: true, view: { broadcast, settlement, order, stage, savedDelivery: phone && order?.delivery ? { ...order.delivery } : null, payment: paymentFor(state) } };
}

export function submitBuyerOrder(state: DashboardState, broadcastId: string, instagramId: string, phoneLast4: string, input: BuyerInput, at = new Date().toISOString(), settlementId?: string): DashboardState {
  const found = buyerLookup(state, broadcastId, instagramId, phoneLast4, settlementId);
  if (!found.ok) throw new Error(found.message);
  const { broadcast, settlement, order, stage } = found.view;
  if (stage === "READY" || stage === "COMPLETED") throw new Error("입금이 확인된 주문은 여기서 바꿀 수 없어요. 판매자에게 DM으로 알려 주세요.");
  const delivery = normalizedDelivery(input.delivery);
  const issue = deliveryIssues(delivery)[0];
  if (issue) throw new Error(issue.code === "PHONE" ? "연락처를 010-0000-0000 형식으로 입력해 주세요." : issue.code === "NAME" ? "받는분 성함을 입력해 주세요." : "주소를 입력해 주세요.");
  const depositorName = input.depositorName.trim().replace(/\s+/g, " ");
  const typed = canonicalInstagramId(input.typedInstagramId ?? "");
  if (!depositorName) throw new Error("입금자명을 입력해 주세요.");
  // 주문자가 정산 아이디와 다른 자기 아이디로 이 주문을 골랐으면, 주문의 아이디를 주문자 아이디로 바꿔 판매자 화면·고객 정보에 바로 이어지게 한다.
  // 정산 줄(판매자가 적은 아이디)은 그대로 두고, 판매자 화면에는 "정산 아이디 @…"로 같이 보여준다.
  const picked = Boolean(typed && typed !== canonicalInstagramId(settlement.instagramId) && !(customerFor(state, typed) && customerIds(customerFor(state, typed)!).includes(canonicalInstagramId(settlement.instagramId))));
  const ownerId = picked ? typed : order?.instagramId || settlement.instagramId;
  // 저장된 고객 정보와 다르면 판매자 화면의 "고객 정보가 달라요"에서 고르게 한다(기존 흐름 그대로).
  const customer = customerFor(state, ownerId);
  const conflict = customer && hasSavedDelivery(customer) && !sameDelivery(customer.delivery, delivery)
    ? { previous: { ...customer.delivery }, incoming: { ...delivery }, customerId: customer.id } : null;
  const next: Order = {
    id: order?.id ?? crypto.randomUUID(),
    instagramId: ownerId,
    settlementId: settlement.id,
    delivery,
    shippingMessage: input.shippingMessage.trim().replace(/\s+/g, " "),
    status: "WAITING",
    registrationConfirmed: false,
    sourceText: order?.sourceText ?? "",
    extractionWarnings: [],
    conflict,
    buyerReport: picked ? { depositorName, reportedAt: at, instagramId: typed } : { depositorName, reportedAt: at },
  };
  const orders = order ? broadcast.orders.map((item) => item.id === order.id ? next : item) : [...broadcast.orders, next];
  return { ...state, broadcasts: state.broadcasts.map((item) => item.id === broadcast.id ? { ...item, orders, updatedAt: at } : item) };
}

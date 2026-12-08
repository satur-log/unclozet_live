import { setBroadcastTracking } from "./broadcast-tracking";
import { submitBuyerOrder, savePaymentAccount } from "./buyer";
import { addBroadcast, confirmPreviousInfo, exportReadyOrders, saveSettlement } from "./model";
import { createMockState } from "./mock-data";
import { LOCAL_TEST_STORAGE_KEY, loadMockState, saveMockState } from "./repository";
import type { DashboardState, Delivery } from "./types";

// /test 전용 예시 데이터. 누른 시각 기준 최근 20일 방송 10개를 실제 판매자·주문자 흐름(정산 분석 → 주문자 접수 → 입금 확인 → 출력)으로 만든다.
// 이름·주소·연락처는 모두 가짜다. 실제 고객 정보는 넣지 않는다.

type Step = "new" | "report" | "ready" | "done";
type Plan = { daysAgo: number; memo: string; steps: Record<string, Step> };

const people: Record<string, Delivery> = {
  sangeun: { name: "테스트상은", address: "테스트시 가상구 샘플로 1 101호", phone: "010-1000-0001" },
  minji: { name: "테스트민지", address: "테스트시 가상구 샘플로 2 202호", phone: "010-1000-0002" },
  gaeun: { name: "테스트가은", address: "테스트시 예시구 연습길 3", phone: "010-1000-0003" },
  yuri: { name: "테스트유리", address: "테스트시 예시구 연습길 4 1층", phone: "010-1000-0004" },
  "hana.b": { name: "테스트하나", address: "테스트시 견본구 모의로 5 503호", phone: "010-1000-0005" },
  jieun: { name: "테스트지은", address: "테스트시 견본구 모의로 6", phone: "010-1000-0006" },
  dami: { name: "테스트다미", address: "테스트시 가상구 샘플로 7 707호", phone: "010-1000-0007" },
  sora_k: { name: "테스트소라", address: "테스트시 예시구 연습길 8", phone: "010-1000-0008" },
  nari: { name: "테스트나리", address: "테스트시 견본구 모의로 9 2층", phone: "010-1000-0009" },
  bomi: { name: "테스트보미", address: "테스트시 가상구 샘플로 10", phone: "010-1000-0010" },
};

/** 오래된 방송부터. 오래된 방송은 대부분 출력 완료, 최근 방송일수록 입금 전·입금 확인 중이 많다.
 *  sangeun_ 은 판매자가 아이디를 다르게 적은 경우, newbie 는 처음 주문한 사람이다. */
const plans: Plan[] = [
  { daysAgo: 19, memo: "sangeun - 2.09\nminji - 1.5 + 1.29\ngaeun - 3.2\nyuri - 1.9", steps: { sangeun: "done", minji: "done", gaeun: "done", yuri: "done" } },
  { daysAgo: 17, memo: "hana.b - 2.5\njieun - 1.29*2\nsangeun - 1.8", steps: { "hana.b": "done", jieun: "done", sangeun: "done" } },
  { daysAgo: 14, memo: "1.\ngaeun - 2.2\ndami - 1.5\n2.\nsora_k - 3.9\nminji - 2.09", steps: { gaeun: "done", dami: "done", sora_k: "done", minji: "ready" } },
  { daysAgo: 12, memo: "nari - 1.6\nyuri - 2.4 + 1\nbomi - 2.8", steps: { nari: "done", yuri: "done", bomi: "ready" } },
  { daysAgo: 10, memo: "sangeun - 3.3\nhana.b - 1.29\njieun - 2", steps: { sangeun: "done", "hana.b": "ready", jieun: "done" } },
  { daysAgo: 8, memo: "gaeun - 1.7\nminji - 2.6\ndami - 1.2\nnari - 1.9", steps: { gaeun: "ready", minji: "done", dami: "report", nari: "new" } },
  { daysAgo: 6, memo: "sangeun_ - 2.3\nsora_k - 1.5\nyuri - 3.1\nbomi - 1.29", steps: { sangeun_: "new", sora_k: "report", yuri: "ready", bomi: "done" } },
  { daysAgo: 5, memo: "1.\njieun - 2.7\ngaeun - 1.4\n2.\nhana.b - 3.5", steps: { jieun: "done", gaeun: "ready", "hana.b": "new" } },
  { daysAgo: 3, memo: "minji - 1.9\nsangeun - 2.5 + 1.29\ndami - 1.6\nnewbie01 - 2.2", steps: { minji: "report", sangeun: "ready", dami: "new", newbie01: "new" } },
  { daysAgo: 1, memo: "1.\nsangeun - 1.5\nyuri - 2.09\n2.\nnari - 1.8\nnewbie02 - 3\nsora_k - 1.29*2", steps: { sangeun: "new", yuri: "report", nari: "new", newbie02: "new", sora_k: "new" } },
];

const weekday = ["일", "월", "화", "수", "목", "금", "토"];
const at = (now: Date, daysAgo: number, hour: number, minute = 0) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(hour, minute, 0, 0); return d; };

export function createBuyerDemoState(now = new Date()): DashboardState {
  let state = savePaymentAccount(createMockState(), { bankName: "테스트은행", bankAccount: "000-0000-0000-00", bankHolder: "테스트판매자" });
  for (const plan of plans) {
    const start = at(now, plan.daysAgo, 20);
    const settled = at(now, plan.daysAgo, 22, 10);
    const title = `방송 ${start.getMonth() + 1}월 ${start.getDate()}일 (${weekday[start.getDay()]}) 20:00`;
    const created = addBroadcast(state, title);
    const id = created.broadcastId;
    // 방송 날짜를 먼저 맞춰 두어야 고객의 최근 주문일도 그 날짜로 남는다.
    state = { ...created.state, broadcasts: created.state.broadcasts.map((b) => b.id === id ? { ...b, createdAt: start.toISOString() } : b) };
    state = saveSettlement(state, id, plan.memo);
    const report = (instagramId: string) => {
      const order = state.broadcasts.find((b) => b.id === id)!.orders.find((o) => o.instagramId === instagramId)!;
      const delivery = people[instagramId];
      if (!delivery) return order.id;
      const last4 = order.delivery ? order.delivery.phone.slice(-4) : "";
      state = submitBuyerOrder(state, id, instagramId, last4, { delivery, shippingMessage: "", depositorName: delivery.name, typedInstagramId: instagramId }, settled.toISOString());
      return order.id;
    };
    const confirm = (instagramId: string) => { const orderId = report(instagramId); state = confirmPreviousInfo(state, id, orderId); };
    // 출력 완료할 주문만 먼저 입금 확인 → 출력하고, 출력 대기로 남길 주문은 그 뒤에 입금 확인한다.
    const entries = Object.entries(plan.steps);
    for (const [who, step] of entries) if (step === "done") confirm(who);
    if (entries.some(([, step]) => step === "done")) state = exportReadyOrders(state, id, () => undefined);
    for (const [who, step] of entries) if (step === "ready") confirm(who);
    for (const [who, step] of entries) if (step === "report") report(who);
    // 10일 넘은 방송의 출력 완료 주문은 송장까지 올라간 발송 완료로, 그보다 최근 것은 송장 대기로 둔다.
    if (plan.daysAgo >= 10) {
      const printed = state.broadcasts.find((b) => b.id === id)!.orders.filter((o) => o.status === "COMPLETED");
      state = setBroadcastTracking(state, id, printed.map((o, index) => ({ orderId: o.id, courier: "CJ대한통운", trackingNo: `6932${String(plan.daysAgo).padStart(2, "0")}${String(index + 1).padStart(6, "0")}` })));
    }
    state = { ...state, broadcasts: state.broadcasts.map((b) => b.id === id ? { ...b, createdAt: start.toISOString(), settledAt: settled.toISOString(), updatedAt: settled.toISOString() } : b) };
  }
  return state;
}

/** /test 작업공간이 비어 있으면(이 브라우저에서 처음 열면) 예시 방송을 넣는다. 이미 테스트 데이터가 있으면 건드리지 않는다. */
export const isEmptyTestState = (state: DashboardState | null) => !state || (!state.broadcasts.length && !state.customers.length);
export function seedTestStateIfEmpty(state: DashboardState | null, storage: Pick<Storage, "getItem" | "setItem">): DashboardState | null {
  if (!isEmptyTestState(state)) return state;
  const seeded = createBuyerDemoState();
  try { saveMockState(storage, seeded, LOCAL_TEST_STORAGE_KEY); } catch { /* 저장을 못 해도 화면에는 보여준다 */ }
  return seeded;
}
export function loadTestState(storage: Pick<Storage, "getItem" | "setItem">): DashboardState {
  return seedTestStateIfEmpty(loadMockState(storage, LOCAL_TEST_STORAGE_KEY), storage)!;
}

/** 테스트하는 사람에게 알려 줄 예시 아이디와 연락처 뒤 4자리. */
export const BUYER_DEMO_IDS = [["sangeun", "0001"], ["minji", "0002"], ["sora_k", "0008"], ["newbie02", ""]] as const;

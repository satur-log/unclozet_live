import assert from "node:assert/strict";
import test from "node:test";
import { buyerHome, stampSettlement, buyerLookup, findBuyerBroadcasts, recentBuyerBroadcasts, paymentFor, savePaymentAccount, settlementSections, submitBuyerOrder } from "../app/dashboard-v2/buyer";
import { addBroadcast, confirmPreviousInfo, editCustomer, ensureCustomer, exportReadyOrders, mergeCustomers, orderIssues, saveSettlement } from "../app/dashboard-v2/model";
import { broadcastStage, matchBroadcastTracking, setBroadcastTracking } from "../app/dashboard-v2/broadcast-tracking";
import { createMockState } from "../app/dashboard-v2/mock-data";
import { createBuyerDemoState, seedTestStateIfEmpty } from "../app/dashboard-v2/buyer-demo";
import { needsReview } from "../app/dashboard-v2/summary";
import { hasMeaningfulDashboardChange, isDashboardState } from "../app/dashboard-v2/repository";

const delivery = { name: "테스트가람", address: "테스트시 가상구 샘플로 0 101호", phone: "010-1234-5678" };
const input = { delivery, shippingMessage: "문 앞", depositorName: "가람" };

function setup() {
  const created = addBroadcast(createMockState(), "테스트 방송");
  return { state: saveSettlement(created.state, created.broadcastId, "first_buyer - 2.09 + 5\nsecond.buyer - 3.5"), id: created.broadcastId };
}

test("주문자는 정산에 있는 아이디로만 정산을 본다", () => {
  const { state, id } = setup();
  assert.equal(buyerLookup(state, id, "nobody", "").ok, false);
  const found = buyerLookup(state, id, "@First_Buyer", "");
  assert.ok(found.ok);
  assert.equal(found.view.settlement.total, 70900);
  assert.equal(found.view.stage, "FORM");
  assert.equal(found.view.savedDelivery, null);
});

test("주문자 접수는 입금 전으로 남고, 판매자 입금 확인으로 출력 대기가 된다", () => {
  const { state, id } = setup();
  const next = submitBuyerOrder(state, id, "first_buyer", "", input);
  assert.ok(isDashboardState(next));
  const order = next.broadcasts[0].orders.find((o) => o.instagramId === "first_buyer")!;
  assert.equal(order.status, "WAITING");
  assert.equal(order.registrationConfirmed, false);
  assert.equal(order.buyerReport?.depositorName, "가람");
  assert.deepEqual(orderIssues(next.broadcasts[0], order), []);
  assert.equal(next.broadcasts[0].orders.length, 2);
  // 배송정보가 생긴 뒤에는 연락처 뒤 4자리가 있어야 다시 열린다.
  assert.equal(buyerLookup(next, id, "first_buyer", "").ok, false);
  assert.equal(buyerLookup(next, id, "first_buyer", "0000").ok, false);
  const reopened = buyerLookup(next, id, "first_buyer", "5678");
  assert.ok(reopened.ok && reopened.view.stage === "REPORTED");
  const confirmed = confirmPreviousInfo(next, id, order.id);
  const after = buyerLookup(confirmed, id, "first_buyer", "5678");
  assert.ok(after.ok && after.view.stage === "READY");
  assert.throws(() => submitBuyerOrder(confirmed, id, "first_buyer", "5678", input));
});

test("저장된 고객은 본인 확인 뒤 지난 배송정보를 받고, 다른 주소면 판매자가 고르게 한다", () => {
  const created = addBroadcast(createMockState(), "테스트 방송");
  const ensured = ensureCustomer(created.state, "first_buyer");
  const withCustomer = editCustomer(ensured.state, ensured.customerId, delivery);
  const state = saveSettlement(withCustomer, created.broadcastId, "first_buyer - 2.09");
  const id = created.broadcastId;
  assert.equal(buyerLookup(state, id, "first_buyer", "").ok, false);
  const found = buyerLookup(state, id, "first_buyer", "5678");
  assert.ok(found.ok);
  assert.deepEqual(found.view.savedDelivery, delivery);
  const moved = submitBuyerOrder(state, id, "first_buyer", "5678", { ...input, delivery: { ...delivery, address: "테스트시 가상구 샘플로 9 202호" } });
  assert.ok(moved.broadcasts[0].orders[0].conflict);
});

test("배송정보가 비면 접수하지 않는다", () => {
  const { state, id } = setup();
  assert.throws(() => submitBuyerOrder(state, id, "first_buyer", "", { ...input, delivery: { ...delivery, address: "" } }), /주소/);
  assert.throws(() => submitBuyerOrder(state, id, "first_buyer", "", { ...input, depositorName: " " }), /입금자명/);
});

test("입금 계좌는 방송 공통 설정 하나를 쓰고, 고정 링크에는 정산이 있는 방송만 최근순으로 나온다", () => {
  const { state, id } = setup();
  assert.equal(paymentFor(state), null);
  assert.throws(() => savePaymentAccount(state, { bankName: "테스트은행", bankAccount: "abc", bankHolder: "가람" }), /숫자/);
  const saved = savePaymentAccount(state, { bankName: " 테스트은행 ", bankAccount: "000-00-0000", bankHolder: "가람" });
  assert.ok(isDashboardState(saved));
  assert.ok(hasMeaningfulDashboardChange(state, saved));
  assert.deepEqual(paymentFor(saved), { bankName: "테스트은행", bankAccount: "000-00-0000", bankHolder: "가람" });
  const found = buyerLookup(saved, id, "first_buyer", "");
  assert.ok(found.ok && found.view.payment?.bankName === "테스트은행");
  const empty = addBroadcast(saved, "정산 없는 방송");
  assert.deepEqual(recentBuyerBroadcasts(empty.state).map((item) => item.id), [id]);
});

test("판매자가 아이디를 틀리게 적어도 비슷한 정산을 고르고, 주문자가 적은 아이디를 남긴다", () => {
  const created = addBroadcast(createMockState(), "테스트 방송");
  const state = saveSettlement(created.state, created.broadcastId, "jieun - 2.09\nseoyeon_lee - 3.5\nharin - 1.29");
  const id = created.broadcastId;
  const missed = buyerLookup(state, id, "jieun_.k", "");
  assert.equal(missed.ok, false);
  assert.ok(!missed.ok && missed.candidates?.[0].instagramId === "jieun");
  const dotted = buyerLookup(state, id, "seoyeon.lee", "");
  assert.ok(!dotted.ok && dotted.candidates?.[0].instagramId === "seoyeon_lee");
  const none = buyerLookup(state, id, "totally_other", "");
  assert.ok(!none.ok && none.candidates?.length === 0);
  const target = state.broadcasts[0].settlements.find((s) => s.instagramId === "jieun")!;
  const picked = buyerLookup(state, id, "jieun_.k", "", target.id);
  assert.ok(picked.ok && picked.view.settlement.id === target.id);
  const next = submitBuyerOrder(state, id, "jieun_.k", "", { ...input, typedInstagramId: "@Jieun_.k" }, undefined, target.id);
  const order = next.broadcasts[0].orders.find((o) => o.settlementId === target.id)!;
  assert.equal(order.instagramId, "jieun_.k"); // 주문자가 고른 아이디로 관리자 화면에도 바로 연결된다.
  assert.equal(order.buyerReport?.instagramId, "jieun_.k");
  assert.ok(isDashboardState(next));
  const same = submitBuyerOrder(state, id, "harin", "", { ...input, typedInstagramId: "harin" });
  assert.equal(same.broadcasts[0].orders.find((o) => o.instagramId === "harin")!.buyerReport?.instagramId, undefined);
});

test("전체 정산은 정산 입력의 1. 2. 구역대로 나눠 보여준다", () => {
  const created = addBroadcast(createMockState(), "테스트 방송");
  const state = saveSettlement(created.state, created.broadcastId, "안내 문구\nfirst_id - 1.29\n1.\nalpha - 2.09\nbeta - 1.5\n2) 니트\ngamma - 3.5\nalpha - 1\n3번\n");
  const sections = settlementSections(state.broadcasts[0]);
  assert.deepEqual(sections.map((s) => [s.label, s.settlements.map((x) => x.instagramId)]), [
    [null, ["first_id"]],
    ["1구역", ["alpha", "beta"]],
    ["2구역 · 니트", ["gamma", "alpha"]],
  ]);
  const plain = saveSettlement(created.state, created.broadcastId, "alpha - 2.09\nbeta - 1.29");
  assert.deepEqual(settlementSections(plain.broadcasts[0]).map((s) => s.label), [null]);
});

test("고정 링크는 아이디로 최근 1주일 방송만 찾고, 없으면 비슷한 아이디가 있는 방송을 보여준다", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const make = (state: ReturnType<typeof createMockState>, daysAgo: number, memo: string) => {
    const created = addBroadcast(state, "방송");
    const at = new Date(now.getTime() - daysAgo * 86400000).toISOString();
    const saved = saveSettlement(created.state, created.broadcastId, memo);
    return { state: { ...saved, broadcasts: saved.broadcasts.map((b) => b.id === created.broadcastId ? { ...b, createdAt: at } : b) }, id: created.broadcastId };
  };
  const a = make(createMockState(), 1, "mina - 2.09\nsora - 1");
  const b = make(a.state, 3, "mina - 1.5");
  const old = make(b.state, 10, "mina - 3");
  const found = findBuyerBroadcasts(old.state, "@Mina", now);
  assert.deepEqual(found.exact.map((item) => item.id), [a.id, b.id]);
  assert.deepEqual(findBuyerBroadcasts(old.state, "sora_k", now), { exact: [], similar: [{ id: a.id, createdAt: a.state.broadcasts.find((x) => x.id === a.id)!.createdAt }] });
  assert.deepEqual(findBuyerBroadcasts(old.state, "nobody_here", now), { exact: [], similar: [] });
  // 같은 주문자가 한 방송에는 정확히, 다른 방송에는 조금 다르게 적혀도 둘 다 나온다.
  const typo = make(old.state, 2, "sangeun_ - 2.09");
  const right = make(typo.state, 0, "sangeun - 1.29");
  const both = findBuyerBroadcasts(right.state, "sangeun", now);
  assert.deepEqual(both.exact.map((item) => item.id), [right.id]);
  assert.deepEqual(both.similar.map((item) => item.id), [typo.id]);
  assert.equal(recentBuyerBroadcasts(old.state, now).length, 2);
});

test("내 주문은 최근 방송의 내 주문을 모두 모으고, 재방문 고객은 지난 배송지·입금자명이 기본값이다", () => {
  const now = new Date();
  const first = addBroadcast(createMockState(), "첫 방송");
  let state = saveSettlement(first.state, first.broadcastId, "sangeun - 2.09");
  state = submitBuyerOrder(state, first.broadcastId, "sangeun", "", input);
  const firstOrder = state.broadcasts.find((b) => b.id === first.broadcastId)!.orders[0];
  state = confirmPreviousInfo(state, first.broadcastId, firstOrder.id);
  const second = addBroadcast(state, "둘째 방송");
  state = saveSettlement(second.state, second.broadcastId, "sangeun - 1.29\nother - 1");
  const third = addBroadcast(state, "셋째 방송");
  state = saveSettlement(third.state, third.broadcastId, "sang_eun_ - 3");

  const locked = buyerHome(state, "sangeun", "", now);
  assert.ok(!locked.ok && locked.needsPhone);
  const home = buyerHome(state, "@SangEun", "5678", now);
  assert.ok(home.ok);
  assert.deepEqual(home.cards.map((c) => [c.broadcastId, c.view.stage]).sort(), [[first.broadcastId, "READY"], [second.broadcastId, "FORM"]].sort());
  assert.deepEqual(home.similar.map((b) => b.id), [third.broadcastId]);
  assert.equal(home.depositorName, "가람");
  const next = home.cards.find((c) => c.broadcastId === second.broadcastId)!;
  assert.deepEqual(next.view.savedDelivery, delivery);

  // 아이디가 다르게 적힌 방송도 주문자가 골라 접수하면 다음부터 내 주문에 나온다.
  const target = state.broadcasts.find((b) => b.id === third.broadcastId)!.settlements[0];
  state = submitBuyerOrder(state, third.broadcastId, "sangeun", "", { ...input, typedInstagramId: "sangeun" }, undefined, target.id);
  const again = buyerHome(state, "sangeun", "5678", now);
  assert.ok(again.ok && again.cards.length === 3 && again.similar.length === 0);
  assert.ok(!buyerHome(state, "nobody", "", now).ok);
});

test("테스트 방송 채우기는 최근 20일 방송 10개에 모든 상태를 넣고, 내 주문에서 바로 쓸 수 있다", () => {
  const now = new Date("2026-12-08T15:00:00");
  const state = createBuyerDemoState(now);
  assert.ok(isDashboardState(state));
  assert.equal(state.broadcasts.length, 10);
  const oldest = Math.min(...state.broadcasts.map((b) => new Date(b.createdAt).getTime()));
  assert.ok(now.getTime() - oldest <= 20 * 86400000);
  const orders = state.broadcasts.flatMap((b) => b.orders);
  assert.ok(orders.some((o) => o.status === "WAITING" && !o.delivery));
  assert.ok(orders.some((o) => o.status === "WAITING" && o.delivery && !o.buyerReport));
  assert.ok(orders.some((o) => o.status === "WAITING" && o.buyerReport));
  assert.ok(orders.some((o) => o.status === "READY"));
  assert.ok(orders.some((o) => o.status === "COMPLETED"));
  assert.ok(state.broadcasts.every((b) => b.settledAt));
  const home = buyerHome(state, "sangeun", "0001", now);
  assert.ok(home.ok);
  assert.deepEqual(home.cards.map((c) => c.view.stage), ["FORM", "READY"]);
  assert.equal(home.similar.length, 1);
  assert.ok(paymentFor(state));
});

test("운영 정산 분석은 정산 시각을 남기지 않고, /test에서 부르는 stampSettlement만 남긴다", () => {
  const created = addBroadcast(createMockState(), "방송");
  const first = saveSettlement(created.state, created.broadcastId, "alpha - 2.09");
  assert.equal(first.broadcasts[0].settledAt, undefined);
  const stamped = stampSettlement(created.state, first, created.broadcastId, "2026-12-08T10:00:00.000Z");
  assert.equal(stamped.broadcasts[0].settledAt, "2026-12-08T10:00:00.000Z");
  const same = stampSettlement(stamped, saveSettlement(stamped, created.broadcastId, "alpha - 2.09"), created.broadcastId, "2026-12-09T10:00:00.000Z");
  assert.equal(same.broadcasts[0].settledAt, "2026-12-08T10:00:00.000Z");
  const cleared = stampSettlement(same, saveSettlement(same, created.broadcastId, ""), created.broadcastId);
  assert.equal(cleared.broadcasts[0].settledAt, undefined);
});

test("/test가 비어 있을 때만 예시 방송을 넣고, 이미 있는 테스트 데이터는 건드리지 않는다", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  const seeded = seedTestStateIfEmpty(null, storage)!;
  assert.equal(seeded.broadcasts.length, 10);
  assert.equal(store.size, 2);
  const mine = addBroadcast(createMockState(), "내 테스트").state;
  assert.equal(seedTestStateIfEmpty(mine, storage), mine);
  // 예시 버전이 바뀌면 한 번만 새 예시로 바꾼다.
  store.set("unclozet-test-demo-version", "1");
  assert.equal(seedTestStateIfEmpty(mine, storage)!.broadcasts.length, 10);
  assert.equal(seedTestStateIfEmpty(mine, storage), mine);
});

test("판매자가 다른 아이디를 취합하면 주문자는 본래 아이디로 취합된 방송까지 본다", () => {
  const now = new Date("2026-12-08T12:00:00.000Z");
  let state = addBroadcast(createMockState(), "방송 A").state;
  const a = state.broadcasts[0].id;
  state = saveSettlement(state, a, "gaon - 2.09");
  const createdB = addBroadcast(state, "방송 B");
  state = saveSettlement(createdB.state, createdB.broadcastId, "gaon_typo - 1.5");
  state = { ...state, broadcasts: state.broadcasts.map((b) => ({ ...b, createdAt: "2026-12-07T11:00:00.000Z", settledAt: "2026-12-07T12:00:00.000Z" })) };
  const before = buyerHome(state, "gaon", "", now);
  assert.ok(before.ok);
  assert.equal(before.cards.length, 1);
  const idOf = (instagramId: string) => state.customers.find((c) => c.instagramId === instagramId)?.id;
  for (const who of ["gaon", "gaon_typo"]) if (!idOf(who)) state = ensureCustomer(state, who).state;
  const merged = mergeCustomers(state, idOf("gaon")!, [idOf("gaon_typo")!]);
  const after = buyerHome(merged, "gaon", "", now);
  assert.ok(after.ok);
  assert.equal(after.cards.length, 2);
});

test("주문자가 다르게 적힌 아이디를 내 것이라고 고르면 주문이 주문자 아이디로 연결된다", () => {
  const { state, id } = setup();
  const next = submitBuyerOrder(state, id, "first_buyer", "", { ...input, typedInstagramId: "real_buyer" });
  const order = next.broadcasts[0].orders.find((o) => o.buyerReport)!;
  assert.equal(order.instagramId, "real_buyer");
  assert.equal(order.buyerReport?.instagramId, "real_buyer");
  assert.ok(isDashboardState(next));
});

test("방송 주문 4단계와 송장 엑셀 연결", () => {
  const { state, id } = setup();
  let next = submitBuyerOrder(state, id, "first_buyer", "", input);
  const orderId = next.broadcasts[0].orders.find((o) => o.instagramId === "first_buyer")!.id;
  assert.equal(broadcastStage(next.broadcasts[0].orders.find((o) => o.id === orderId)!), "WAITING");
  next = confirmPreviousInfo(next, id, orderId);
  assert.equal(broadcastStage(next.broadcasts[0].orders.find((o) => o.id === orderId)!), "READY");
  next = exportReadyOrders(next, id, () => undefined);
  const printed = next.broadcasts[0].orders.find((o) => o.id === orderId)!;
  assert.equal(broadcastStage(printed), "TRACKING");
  const matches = matchBroadcastTracking(next.broadcasts[0], [
    { row: 2, name: "테스트 가람", phone: "01012345678", trackingNo: "111122223333", courier: "CJ대한통운" },
    { row: 3, name: "없는사람", phone: "010-0000-0000", trackingNo: "999", courier: "CJ대한통운" },
  ]);
  assert.deepEqual(matches.map((m) => m.candidates), [[orderId], []]);
  assert.throws(() => setBroadcastTracking(next, id, [{ orderId: next.broadcasts[0].orders.find((o) => o.id !== orderId)!.id, courier: "CJ대한통운", trackingNo: "1" }]));
  const shipped = setBroadcastTracking(next, id, [{ orderId, courier: "CJ대한통운", trackingNo: "111122223333" }]);
  assert.ok(isDashboardState(shipped));
  assert.equal(broadcastStage(shipped.broadcasts[0].orders.find((o) => o.id === orderId)!), "SHIPPED");
  const view = buyerLookup(shipped, id, "first_buyer", "5678");
  assert.ok(view.ok);
  assert.equal(view.view.stage, "SHIPPED");
  const cleared = setBroadcastTracking(shipped, id, [{ orderId, courier: "", trackingNo: "" }]);
  assert.equal(broadcastStage(cleared.broadcasts[0].orders.find((o) => o.id === orderId)!), "TRACKING");
});

test("예시 방송: 오래된 출력 완료는 발송 완료, 최근 출력 완료는 송장 대기", () => {
  const state = createBuyerDemoState(new Date("2026-12-08T12:00:00.000Z"));
  const stages = new Set(state.broadcasts.flatMap((b) => b.orders.map(broadcastStage)));
  assert.deepEqual([...stages].sort(), ["READY", "SHIPPED", "TRACKING", "WAITING"]);
  const review = state.broadcasts.flatMap((b) => b.orders.filter((o) => needsReview(b, o)));
  assert.ok(review.length >= 5);
  assert.ok(state.broadcasts.flatMap((b) => b.orders).filter((o) => broadcastStage(o) === "SHIPPED").length >= 15);
});

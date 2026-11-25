import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import readXlsxFile from "read-excel-file/node";
import { analyzeSettlement } from "../app/dashboard-v2/settlement";
import { normalizePhoneNumber, parseKakaoOrder } from "../app/dashboard-v2/shipping-parser";
import { parseCustomerWorkbookRows } from "../app/dashboard-v2/customer-import";
import { mergeLegacyData } from "../app/dashboard-v2/legacy-import";
import { createShippingWorkbook, createWorkbook } from "../app/dashboard-v2/workbook";
import {
  addBroadcast, addCustomerCheck, confirmPreviousInfo, customerCheckCount, customerLastOrderedAt, customerOrderHistory, customerStatusLabel, deleteBroadcast, deleteCustomer,
  deleteCustomerCheck, editCustomer, editCustomerCheck, editOrder, exportReadyOrders, importCustomers, registerOrder, resolveConflict, restoreOrder, revertToWaiting, sortByReadyTime,
  customerDuplicateGroups, customerFor, dismissOrderSuggestion, ensureCustomer, linkOrderToCustomer, markCustomerDistinct, mergeCustomers, orderCustomerSuggestions, saveSettlement, setCustomerBlocked, splitCustomer,
} from "../app/dashboard-v2/model";
import { createMockState } from "../app/dashboard-v2/mock-data";
import { hasMeaningfulDashboardChange, isDashboardState, loadMockState, saveMockState, STORAGE_KEY } from "../app/dashboard-v2/repository";
import { mergeDashboardStates } from "../app/dashboard-v2/remote-repository";
import type { DashboardState, Delivery, Order } from "../app/dashboard-v2/types";

const info = (room = "101"): Delivery => ({ name: "테스트가람", address: `테스트시 가상구 샘플로 0 ${room}호`, phone: "010-1234-5678" });
function emptyState(): DashboardState { return { version: 2, broadcasts: [], customers: [] }; }
function setup(instagramIds = ["case.dot", "2.case__under"]) {
  let state = emptyState(); const added = addBroadcast(state, "테스트 방송"); state = added.state;
  state = saveSettlement(state, added.broadcastId, instagramIds.map((name, i) => `${name} - ${i + 1}번 ${i + 1}.5`).join("\n"));
  return { state, broadcastId: added.broadcastId };
}

test("existing settlement parser behavior is retained and invalid residue is reported", () => {
  const parsed = analyzeSettlement("배송 안내 문구는 정산에서 제외\ncase.dot - 1번 1.5 + 2번 2.0\ncase__under - 15,000\nbroken - 1.2 + 메모확인");
  assert.equal(parsed.buyers.length, 2);
  assert.equal(parsed.buyers[0].total, 35_000);
  assert.equal(parsed.buyers[1].total, 15_000);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.announcement, /case\.dot/);
  assert.match(parsed.announcement, /배송 안내 문구는 정산에서 제외/);
  assert.match(parsed.announcement, /case\.dot - 1번 1\.5 \+ 2번 2\.0 = 35,000/);
  assert.match(parsed.announcement, /broken - 1\.2 \+ 메모확인/);
});

test("non-settlement prose is ignored without adding errors to valid orders", () => {
  let { state, broadcastId } = setup(["case.dot"]);
  state = saveSettlement(state, broadcastId, "방송 공지입니다\ncase.dot - 1.5\nbroken.case - 1.2 + 메모확인\n오늘 배송은 쉽니다");
  assert.equal(state.broadcasts[0].settlementErrors.length, 1);
  state = registerOrder(state, broadcastId, `인스타 아이디: case.dot\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  assert.equal(state.broadcasts[0].orders.find((order) => order.instagramId === "case.dot")?.status, "READY");
});

test("order form for an ID containing id links to its settlement instead of creating a separate order", () => {
  for (const instagramId of ["old.id", "david", "idol_fan"]) {
    let { state, broadcastId } = setup([instagramId]);
    const settlementId = state.broadcasts[0].settlements[0].id;
    state = registerOrder(state, broadcastId, `인스타 아이디: ${instagramId}\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
    assert.equal(state.broadcasts[0].orders.length, 1);
    assert.equal(state.broadcasts[0].orders[0].instagramId, instagramId);
    assert.equal(state.broadcasts[0].orders[0].settlementId, settlementId);
    assert.equal(state.broadcasts[0].orders[0].status, "READY");
  }
});

test("order parser accepts dot, consecutive underscore and digit-leading IDs", () => {
  for (const instagramId of ["case.dot", "case__under", "2.case__under", "2211221_"]) {
    const parsed = parseKakaoOrder(`인스타 아이디: ${instagramId}\n성함: 테스트나래\n주소: 테스트시 가상구 샘플로 0 101호\n연락처: 01012345678`, []);
    assert.equal(parsed.instagramId, instagramId);
    assert.equal(parsed.shippingInfo.phone1, "010-1234-5678");
  }

  const numericOnlyLabeled = parseKakaoOrder("인스타 아이디: 2211221\n성함: 테스트나래\n주소: 테스트시 가상구 샘플로 0 101호\n연락처: 01012345678", []);
  assert.equal(numericOnlyLabeled.instagramId, "2211221");
  assert.equal(parseKakaoOrder("01012345678\n성함: 테스트나래", []).instagramId, "");

  // "id" inside an Instagram ID is not a label.
  for (const instagramId of ["david", "old.id", "my_id", "kid", "idol_fan", "id.old", "ID_Kim", "instagram.fan", "instagram_lover", "@david"]) {
    const labeled = parseKakaoOrder(`인스타 아이디: ${instagramId}\n성함: 테스트\n주소: 테스트시 가상구 샘플로 0 1호\n연락처: 010-1234-5678`, []);
    assert.equal(labeled.instagramId, instagramId);
    assert.deepEqual([labeled.shippingInfo.name, labeled.shippingInfo.address, labeled.shippingInfo.phone1], ["테스트", "테스트시 가상구 샘플로 0 1호", "010-1234-5678"]);
    assert.equal(parseKakaoOrder(`${instagramId}, 테스트\n서울시 가상구 샘플로 1\n01012345678`, []).instagramId, instagramId);
  }

  // Real labels keep working with or without a separator.
  for (const text of ["id: david", "ID:david", "id david", "id = david", "id - david", "- id: david", "1. id: david", "id\ndavid", "아이디 david", "아이디david", "인스타: david", "인스타 아이디\ndavid", "인스타id: david", "인스타그램 아이디: david", "instagram id: david", "Instagram ID david", "instagramid: david", "instagram: david"]) {
    assert.equal(parseKakaoOrder(`${text}\n성함: 테스트`, []).instagramId, "david", text);
  }
  assert.equal(parseKakaoOrder("id: old.id\n성함: 테스트", []).instagramId, "old.id");
  assert.equal(parseKakaoOrder("instagram id idol_fan\n성함: 테스트", []).instagramId, "idol_fan");

  const multiLineFreeform = parseKakaoOrder("gwangsoo_m, 이광수\n광주시 동구 필문대로 1\n01077774444", []);
  assert.equal(multiLineFreeform.instagramId, "gwangsoo_m");
  assert.equal(multiLineFreeform.shippingInfo.name, "이광수");
  assert.equal(multiLineFreeform.shippingInfo.address, "광주시 동구 필문대로 1");
  assert.equal(multiLineFreeform.shippingInfo.phone1, "010-7777-4444");

  const oneLineFreeform = parseKakaoOrder("areum_glow 백아름 서울시 동작구 사당로 12 010-5555-6666", []);
  assert.equal(oneLineFreeform.instagramId, "areum_glow");
  assert.equal(oneLineFreeform.shippingInfo.name, "백아름");
  assert.equal(oneLineFreeform.shippingInfo.address, "서울시 동작구 사당로 12");
  assert.equal(oneLineFreeform.shippingInfo.phone1, "010-5555-6666");
  const withShippingMessage = parseKakaoOrder("인스타 아이디: message.case\n성함: 테스트나래\n주소: 테스트시 가상구 샘플로 0 101호\n연락처: 01012345678\n배송메세지: 부재 시 문 앞에 놓아주세요", []);
  assert.equal(withShippingMessage.shippingInfo.memo, "부재 시 문 앞에 놓아주세요");
  const freeformMessage = parseKakaoOrder("**yenny_moon**\n문예은\n010-1234-5678\n대구 동구 팔공로 8\n절대 초인종 누르지 말아주세요", []);
  assert.equal(freeformMessage.instagramId, "yenny_moon");
  assert.equal(freeformMessage.shippingInfo.name, "문예은");
  assert.equal(freeformMessage.shippingInfo.address, "대구 동구 팔공로 8");
  assert.equal(freeformMessage.shippingInfo.memo, "절대 초인종 누르지 말아주세요");
  const slashSeparatedMessage = parseKakaoOrder("Jisookgood81 / 이지숙 / 서울 중구 대봉로 100길 1층 / 010.1234.5678 / 강아지 있으니 조심히 놔주세요", []);
  assert.equal(slashSeparatedMessage.instagramId, "Jisookgood81");
  assert.equal(slashSeparatedMessage.shippingInfo.name, "이지숙");
  assert.equal(slashSeparatedMessage.shippingInfo.address, "서울 중구 대봉로 100길 1층");
  assert.equal(slashSeparatedMessage.shippingInfo.phone1, "010-1234-5678");
  assert.equal(slashSeparatedMessage.shippingInfo.memo, "강아지 있으니 조심히 놔주세요");
  assert.equal(multiLineFreeform.shippingInfo.memo, "");
  assert.equal(normalizePhoneNumber("12345678"), "12345678");
});

test("new and unchanged customer orders become READY, changed customer waits for a choice", () => {
  let { state, broadcastId } = setup(["new.case", "same.case", "change.case"]);
  state.customers = [
    { id: "same", instagramId: "same.case", delivery: info("201"), updatedAt: new Date().toISOString() },
    { id: "change", instagramId: "change.case", delivery: info("301"), updatedAt: new Date().toISOString() },
  ];
  state = registerOrder(state, broadcastId, `인스타 아이디: new.case\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  state = registerOrder(state, broadcastId, `인스타 아이디: same.case\n성함: ${info("201").name}\n주소: ${info("201").address}\n연락처: ${info("201").phone}`).state;
  const changed = registerOrder(state, broadcastId, `인스타 아이디: change.case\n성함: ${info("302").name}\n주소: ${info("302").address}\n연락처: ${info("302").phone}`);
  state = changed.state;
  const orders = state.broadcasts[0].orders;
  assert.equal(orders.find((o) => o.instagramId === "new.case")?.status, "READY");
  assert.equal(orders.find((o) => o.instagramId === "same.case")?.status, "READY");
  assert.equal(orders.find((o) => o.instagramId === "change.case")?.status, "WAITING");
  assert.ok(orders.find((o) => o.instagramId === "change.case")?.conflict);
  state = resolveConflict(state, broadcastId, changed.orderId, "incoming");
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === changed.orderId)?.status, "READY");
  assert.match(state.customers.find((c) => c.id === "change")?.delivery.address ?? "", /302호/);
});

test("historical information requires confirmation and incomplete orders wait until fixed", () => {
  let { state, broadcastId } = setup(["return.case", "missing.case"]);
  state.customers = [{ id: "return", instagramId: "return.case", delivery: info(), updatedAt: new Date().toISOString() }];
  // Reapply settlement so the customer card is prefilled in the new broadcast.
  state = saveSettlement(state, broadcastId, "return.case - 1.5\nmissing.case - 2.0");
  const historical = state.broadcasts[0].orders.find((o) => o.instagramId === "return.case")!;
  assert.equal(historical.status, "WAITING");
  assert.equal(historical.registrationConfirmed, false);
  state = confirmPreviousInfo(state, broadcastId, historical.id);
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === historical.id)?.status, "READY");
  const missing = registerOrder(state, broadcastId, "인스타 아이디: missing.case\n성함: 테스트보라\n주소:\n연락처: 01012345678");
  state = missing.state;
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === missing.orderId)?.status, "WAITING");
  state = editOrder(state, broadcastId, missing.orderId, info("401"));
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === missing.orderId)?.status, "READY");
});

test("READY information remains editable and export handles every READY order atomically", () => {
  let { state, broadcastId } = setup(["ready.one", "ready.two"]);
  for (const instagramId of ["ready.one", "ready.two"]) state = registerOrder(state, broadcastId, `인스타 아이디: ${instagramId}\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  state = registerOrder(state, broadcastId, `인스타 아이디: ready.one\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}\n부재 시 문 앞에 놓아주세요`).state;
  const order = state.broadcasts[0].orders.find((o) => o.instagramId === "ready.one")!;
  state = editOrder(state, broadcastId, order.id, info("777"));
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === order.id)?.status, "READY");
  assert.match(state.broadcasts[0].orders.find((o) => o.id === order.id)?.delivery?.address ?? "", /777호/);
  state = editOrder(state, broadcastId, order.id, info("777"), "@revised.case");
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === order.id)?.instagramId, "revised.case");
  assert.ok(state.customers.some((customer) => customer.instagramId === "revised.case"));
  const before = state;
  assert.throws(() => exportReadyOrders(state, broadcastId, () => { throw new Error("download failed"); }), /download failed/);
  assert.equal(before.broadcasts[0].orders.filter((o) => o.status === "READY").length, 2);
  let workbook = new Uint8Array(); let name = "";
  state = exportReadyOrders(state, broadcastId, (bytes, fileName) => { workbook = new Uint8Array(bytes); name = fileName; });
  assert.equal(String.fromCharCode(workbook[0], workbook[1]), "PK");
  const workbookText = new TextDecoder().decode(workbook);
  assert.match(workbookText, /받는분성명/);
  assert.match(workbookText, /010-1234-5678/);
  assert.match(workbookText, /<mergeCell ref="A1:G1"\/>/);
  const firstDataRow = workbookText.match(/<row r="3">(.+?)<\/row>/)?.[1] ?? "";
  assert.equal((firstDataRow.match(/<c /g) ?? []).length, 7);
  assert.match(firstDataRow, /revised\.case/);
  assert.match(workbookText, /부재 시 문 앞에 놓아주세요/);
  assert.match(name, /2건\.xlsx$/);
  assert.equal(state.broadcasts[0].orders.filter((o) => o.status === "COMPLETED").length, 2);
  state = restoreOrder(state, broadcastId, order.id);
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === order.id)?.status, "READY");
});

test("duplicate customers: same phone or similar ID is suggested, 다른 사람 removes it", () => {
  const delivery = (name: string, phone: string): Delivery => ({ name, address: "서울시 샘플구 1", phone });
  const person = (id: string, instagramId: string, d: Delivery, lastOrderedAt?: string) => ({ id, instagramId, delivery: d, updatedAt: "2026-01-01T00:00:00.000Z", lastOrderedAt });
  const state: DashboardState = { ...emptyState(), customers: [
    person("a", "M.oon_", delivery("가", "010-1111-1111"), "2026-01-01"), person("b", "totally.other", delivery("가", "01011111111"), "2026-02-01"),
    person("c", "m_oon", delivery("나", "010-2222-2222")), person("d", "someone1", delivery("다", "010-3333-3333")), person("e", "someone2", delivery("라", "010-4444-4444")),
    person("f", "moon", delivery("", "")), person("g", "noon", delivery("마", "010-5555-5555")),
  ] };
  const groups = customerDuplicateGroups(state);
  assert.deepEqual(groups.map((group) => group.customers.map((customer) => customer.id).sort().join()).sort(), ["a,b,c,f", "d,e"]);
  const first = groups.find((group) => group.customers.some((customer) => customer.id === "a"))!;
  assert.equal(first.customers[0].id, "b", "가장 최근 주문이 먼저");
  assert.equal(first.samePhone, false);
  assert.equal(groups.find((group) => group.customers.some((customer) => customer.id === "d"))!.sameName, false);
  const dismissed = markCustomerDistinct(state, "e", ["d"]);
  assert.equal(customerDuplicateGroups(dismissed).some((group) => group.customers.some((customer) => customer.id === "d")), false);
});

const kakao = (instagramId: string, room: string) => `인스타 아이디: ${instagramId}\n성함: ${info(room).name}\n주소: ${info(room).address}\n연락처: ${info(room).phone}`;

test("merging customers keeps the main ID, links old IDs to it, and can be split back", () => {
  let { state, broadcastId } = setup(["M.oon_", "M_.oon"]);
  state = registerOrder(state, broadcastId, kakao("M.oon_", "101")).state;
  state = registerOrder(state, broadcastId, kakao("M_.oon", "202")).state;
  const main = customerFor(state, "M.oon_")!; const other = customerFor(state, "M_.oon")!;
  state = addCustomerCheck(state, other.id, "2026-01-02", "미입금");
  state = setCustomerBlocked(state, other.id, true);
  const before = state;

  state = mergeCustomers(state, main.id, [other.id]);
  assert.equal(state.customers.length, before.customers.length - 1);
  const merged = customerFor(state, "M_.oon")!;
  assert.equal(merged.id, main.id, "예전 아이디도 대표 고객으로 찾는다");
  assert.equal(merged.instagramId, "M.oon_");
  assert.match(merged.delivery.address, /101호/);
  assert.equal(merged.blocked, true);
  assert.equal(customerCheckCount(merged), 1);
  assert.equal(customerOrderHistory(state, merged).length, 2);
  assert.deepEqual(state.broadcasts, before.broadcasts, "방송 주문은 바꾸지 않는다");
  assert.ok(isDashboardState(state));
  const third = ensureCustomer(state, "third.case");
  assert.throws(() => editCustomer(third.state, third.customerId, info(), "m_.oon"), /이미 저장된/);
  assert.equal(ensureCustomer(state, "M_.oon").customerId, main.id);
  assert.equal(importCustomers(state, [{ instagramId: "M_.oon", delivery: info("909"), row: 2 }]).state.customers.length, state.customers.length, "엑셀의 예전 아이디도 새 고객을 만들지 않는다");
  assert.equal(importCustomers(state, [{ instagramId: "M_.oon", delivery: info("909"), row: 2 }]).state.customers.find((customer) => customer.id === main.id)!.instagramId, "M.oon_");

  // 다음 방송에서 예전 아이디로 주문해도 갈라지지 않는다
  const next = addBroadcast(state, "다음 방송"); state = next.state;
  state = saveSettlement(state, next.broadcastId, "M_.oon - 1번 1.5");
  state = registerOrder(state, next.broadcastId, kakao("M_.oon", "101")).state;
  assert.equal(state.customers.filter((customer) => customer.instagramId === "M_.oon").length, 0);
  assert.equal(customerOrderHistory(state, customerFor(state, "M.oon_")!).length, 3);

  state = splitCustomer(state, main.id, other.id);
  const restored = customerFor(state, "M_.oon")!;
  assert.equal(restored.id, other.id);
  assert.match(restored.delivery.address, /202호/);
  assert.equal(restored.blocked, true);
  assert.equal(customerCheckCount(restored), 1);
  assert.equal(customerCheckCount(customerFor(state, "M.oon_")!), 0);
  assert.equal(customerDuplicateGroups(state).some((group) => group.customers.some((customer) => customer.id === other.id)), false, "분리한 고객은 다시 추천하지 않는다");
  assert.ok(isDashboardState(state));
});

test("after settlement a similar ID is suggested; linking fills the saved delivery; dismissal sticks", () => {
  let { state, broadcastId } = setup(["m.oon_x", "new.person", "known.one"]);
  const saved = (id: string, instagramId: string, room: string) => ({ id, instagramId, delivery: info(room), updatedAt: "2026-01-01T00:00:00.000Z" });
  state.customers = [{ ...saved("moon", "moon_x", "101"), delivery: { ...info("101"), phone: "010-8888-8888" } }, saved("known", "known.one", "102"), { ...saved("known2", "known.ones", "103"), delivery: { ...info("103"), phone: "010-9999-9999" } }];
  const orderOf = (name: string) => state.broadcasts[0].orders.find((order) => order.instagramId === name)!;
  const found = orderCustomerSuggestions(state, state.broadcasts[0]);
  assert.equal(found.get(orderOf("m.oon_x").id)?.reason, "id");
  assert.deepEqual(found.get(orderOf("m.oon_x").id)?.customers.map((customer) => customer.id), ["moon"]);
  assert.equal(found.has(orderOf("new.person").id), false, "비슷한 고객이 없으면 제안 없음");
  assert.equal(found.has(orderOf("known.one").id), false, "이미 아는 고객은 아이디로 제안하지 않음");

  const dismissed = dismissOrderSuggestion(state, "m.oon_x", ["moon"]);
  assert.equal(orderCustomerSuggestions(dismissed, dismissed.broadcasts[0]).has(orderOf("m.oon_x").id), false);

  state = linkOrderToCustomer(state, broadcastId, orderOf("m.oon_x").id, "moon");
  assert.equal(customerFor(state, "m.oon_x")?.id, "moon");
  assert.match(orderOf("m.oon_x").delivery?.address ?? "", /101호/);
  assert.equal(orderOf("m.oon_x").status, "WAITING", "입금 확인 전에는 대기");
  assert.equal(orderCustomerSuggestions(state, state.broadcasts[0]).has(orderOf("m.oon_x").id), false);
  assert.ok(isDashboardState(state));
});

test("after an order form the same phone is suggested, and a different address asks which to use", () => {
  let { state, broadcastId } = setup(["other.name"]);
  state.customers = [{ id: "main", instagramId: "main.name", delivery: info("101"), updatedAt: "2026-01-01T00:00:00.000Z" }];
  state = registerOrder(state, broadcastId, kakao("other.name", "202")).state;
  const order = () => state.broadcasts[0].orders[0];
  const found = orderCustomerSuggestions(state, state.broadcasts[0]).get(order().id);
  assert.equal(found?.reason, "phone");
  assert.deepEqual(found?.customers.map((customer) => customer.id), ["main"]);

  state = linkOrderToCustomer(state, broadcastId, order().id, "main");
  assert.equal(customerFor(state, "other.name")?.id, "main");
  assert.equal(order().status, "WAITING");
  assert.match(order().conflict?.incoming.address ?? "", /202호/);
  assert.match(order().conflict?.previous.address ?? "", /101호/);
  state = resolveConflict(state, broadcastId, order().id, "incoming");
  assert.equal(order().status, "READY");
  assert.match(customerFor(state, "main.name")?.delivery.address ?? "", /202호/);
  assert.equal(orderCustomerSuggestions(state, state.broadcasts[0]).size, 0);
});

test("saving an edit on an unpaid order keeps it waiting, and READY orders can go back to waiting", () => {
  let { state, broadcastId } = setup(["old.case"]);
  state = registerOrder(state, broadcastId, kakao("old.case", "101")).state;
  const next = addBroadcast(state, "다음 방송"); state = next.state;
  state = saveSettlement(state, next.broadcastId, "old.case - 1번 1.5");
  const order = () => state.broadcasts.find((broadcast) => broadcast.id === next.broadcastId)!.orders[0];
  assert.equal(order().status, "WAITING");
  assert.equal(order().registrationConfirmed, false);

  // 저장된 배송 정보로 채워진 입금 전 주문: 아이디를 고쳐 저장해도 입금 전
  state = editOrder(state, next.broadcastId, order().id, order().delivery!, "new.case");
  assert.equal(order().instagramId, "new.case");
  assert.equal(order().status, "WAITING");
  assert.equal(order().registrationConfirmed, false);
  assert.equal(customerFor(state, "new.case"), undefined, "입금 확인 전에는 고객을 만들지 않는다");

  state = confirmPreviousInfo(state, next.broadcastId, order().id);
  assert.equal(order().status, "READY");
  assert.ok(customerFor(state, "new.case"), "입금 확인 때 고친 아이디를 고객에 남긴다");

  const delivery = order().delivery;
  state = revertToWaiting(state, next.broadcastId, order().id);
  assert.equal(order().status, "WAITING");
  assert.deepEqual(order().delivery, delivery);
  state = editOrder(state, next.broadcastId, order().id, info("909"));
  assert.equal(order().status, "WAITING", "되돌린 주문도 저장만으로 출력 대기로 가지 않는다");
  state = confirmPreviousInfo(state, next.broadcastId, order().id);
  assert.equal(order().status, "READY");
  assert.match(customerFor(state, "new.case")?.delivery.address ?? "", /909호/);
  assert.throws(() => revertToWaiting(state, next.broadcastId, "nope"), /출력 대기 주문이 아닙니다/);
});

test("customer deletion leaves historical broadcast orders intact", () => {
  let { state, broadcastId } = setup(["delete.case"]);
  state = registerOrder(state, broadcastId, `인스타 아이디: delete.case\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  const customer = state.customers[0]; const orderCount = state.broadcasts.reduce((n, b) => n + b.orders.length, 0);
  state = deleteCustomer(state, customer.id);
  assert.equal(state.customers.some((c) => c.id === customer.id), false);
  assert.equal(state.broadcasts.reduce((n, b) => n + b.orders.length, 0), orderCount);
});

test("customer information and Instagram ID can be edited and are normalized", () => {
  let { state, broadcastId } = setup(["edit.case"]);
  state = registerOrder(state, broadcastId, `인스타 아이디: edit.case\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  const customer = state.customers[0];
  state = editCustomer(state, customer.id, { name: "수정 고객", address: "서울시 수정구 수정로 2", phone: "01099998888" }, "@updated.case");
  assert.deepEqual(state.customers[0].delivery, { name: "수정 고객", address: "서울시 수정구 수정로 2", phone: "010-9999-8888" });
  assert.equal(state.customers[0].instagramId, "updated.case");
  assert.throws(() => editCustomer(state, customer.id, { name: "", address: "", phone: "123" }), /성명, 주소/);
});

test("shipping workbook rows import new customers and update matching IDs", () => {
  const records = parseCustomerWorkbookRows([
    [],
    ["받는분성명", "받는분 주소", "우편번호", "전화번호", "기타 연락처", "배송메세지", "품목명"],
    ["신규 고객", "서울시 신규구 1", "", "01011112222", "", "", "@new.case"],
    ["기존 고객 수정", "서울시 수정구 2", "", "", "01033334444", "", "same.case"],
  ]);
  let state = emptyState();
  state.customers = [{ id: "same", instagramId: "SAME.CASE", delivery: info(), updatedAt: "2026-01-01T00:00:00.000Z" }];
  const imported = importCustomers(state, records);
  assert.deepEqual(imported.summary, { created: 1, updated: 1, unchanged: 0, total: 2 });
  assert.equal(imported.state.customers.length, 2);
  assert.deepEqual(imported.state.customers.find((customer) => customer.id === "same")?.delivery, { name: "기존 고객 수정", address: "서울시 수정구 2", phone: "010-3333-4444" });
  assert.ok(imported.state.customers.some((customer) => customer.instagramId === "new.case"));
});

test("customer workbook import rejects missing fields and conflicting duplicate IDs", () => {
  assert.throws(() => parseCustomerWorkbookRows([["품목명", "받는분성명", "받는분 주소", "전화번호"], ["bad.case", "", "서울시", "01012345678"]]), /2행의 받는분 성명/);
  assert.throws(() => parseCustomerWorkbookRows([
    ["품목명", "받는분성명", "받는분 주소", "전화번호"],
    ["same.case", "고객", "서울시 1", "01012345678"],
    ["same.case", "고객", "서울시 2", "01012345678"],
  ]), /같은 인스타그램 ID/);
});

test("courier invoice workbook imports recipient columns U through Z from the first row", () => {
  const headers = [
    "No", "", "선택", "접수\n순서", "예약\n구분", "상태", "집화예정일자", "운송장번호", "집화예정점소", "보내는분",
    "보내는분전화번호", "운임\n구분", "박스\n타입", "수량", "내품수량", "기본운임", "기타운임", "운임합계", "고객주문번호", "배송계획점소",
    "받는분", "받는분전화번호", "받는분우편번호", "받는분주소", "상품코드", "상품명", "단품코드", "단품명", "배송메시지", "기타1",
    "기타2", "기타3", "기타4", "기타5", "기타6", "기타7", "기타8", "기타9", "기타10", "휴일배송",
  ];
  const row: unknown[] = Array.from({ length: 40 }, () => "");
  row[20] = "송장 고객";
  row[21] = 1012345678;
  row[22] = "01234";
  row[23] = "서울시 송장구 배송로 1";
  row[24] = "상품 코드";
  row[25] = "@invoice.case";
  const records = parseCustomerWorkbookRows([headers, row]);
  assert.deepEqual(records, [{
    instagramId: "invoice.case",
    delivery: { name: "송장 고객", address: "서울시 송장구 배송로 1", phone: "010-1234-5678" },
    row: 2,
  }]);
});

test("customer checks, blocking, and recent order time stay separate from order status", () => {
  let { state, broadcastId } = setup(["status.case"]);
  state.broadcasts[0].createdAt = "2026-08-28T20:14:00.000Z";
  state = registerOrder(state, broadcastId, `인스타 아이디: status.case\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  const customer = state.customers[0];
  customer.legacyCheckCount = 2;
  assert.equal(customerCheckCount(customer), 2);
  assert.equal(customerStatusLabel(customer), "체크 2회");
  assert.equal(customerLastOrderedAt(state, customer), "2026-08-28T20:14:00.000Z");
  const orderStatus = state.broadcasts[0].orders[0].status;

  state = addCustomerCheck(state, customer.id, "2026-09-01", "연락 없이 미입금");
  const check = state.customers[0].checkHistory![0];
  assert.equal(customerStatusLabel(state.customers[0]), "체크 3회");
  state = editCustomerCheck(state, customer.id, check.id, "2026-09-02", "메모 수정");
  assert.deepEqual(state.customers[0].checkHistory![0], { id: check.id, date: "2026-09-02", note: "메모 수정" });
  state = setCustomerBlocked(state, customer.id, true);
  assert.equal(customerStatusLabel(state.customers[0]), "차단");
  assert.equal(state.broadcasts[0].orders[0].status, orderStatus);
  state = setCustomerBlocked(state, customer.id, false);
  assert.equal(customerStatusLabel(state.customers[0]), "체크 3회");
  state = deleteCustomerCheck(state, customer.id, check.id);
  assert.equal(customerStatusLabel(state.customers[0]), "체크 2회");
});

test("customer order history accumulates matching broadcast orders newest first", () => {
  let state = emptyState();
  const older = addBroadcast(state, "8월 방송"); state = older.state; state.broadcasts[0].createdAt = "2026-08-20T12:00:00.000Z";
  state = saveSettlement(state, older.broadcastId, "history.case - 1번 1.5");
  state = registerOrder(state, older.broadcastId, `인스타 아이디: history.case\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  const newer = addBroadcast(state, "9월 방송"); state = newer.state; state.broadcasts[0].createdAt = "2026-09-01T12:00:00.000Z";
  state = saveSettlement(state, newer.broadcastId, "history.case - 2번 2.5");
  state = registerOrder(state, newer.broadcastId, `인스타 아이디: history.case\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  const customer = state.customers.find((item) => item.instagramId === "history.case")!;
  const history = customerOrderHistory(state, customer);
  assert.equal(history.length, 2);
  assert.deepEqual(history.map((item) => item.broadcastTitle), ["9월 방송", "8월 방송"]);
  assert.deepEqual(history.map((item) => [item.quantity, item.total]), [[1, 25_000], [1, 15_000]]);
});

test("the exported XLSX can be read back into customer records", async () => {
  const bytes = createShippingWorkbook(
    ["받는분성명", "받는분 주소", "우편번호", "전화번호", "기타 연락처", "배송메세지", "품목명"],
    [["왕복 고객", "서울시 왕복구 3", "", "010-5555-6666", "010-5555-6666", "", "round.trip"]],
  );
  const sheets = await readXlsxFile(Buffer.from(bytes));
  const records = parseCustomerWorkbookRows(sheets[0].data);
  assert.deepEqual(records, [{ instagramId: "round.trip", delivery: { name: "왕복 고객", address: "서울시 왕복구 3", phone: "010-5555-6666" }, row: 3 }]);
});

test("broadcast deletion removes only the selected broadcast", () => {
  let state = emptyState();
  const first = addBroadcast(state, "첫 번째 방송"); state = first.state;
  const second = addBroadcast(state, "두 번째 방송"); state = second.state;
  state = deleteBroadcast(state, first.broadcastId);
  assert.deepEqual(state.broadcasts.map((broadcast) => broadcast.id), [second.broadcastId]);
});

test("repository reads and writes only the V2 mock namespace and rejects corrupt data", () => {
  const values = new Map<string, string>(); const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const state = loadMockState(storage); assert.ok(isDashboardState(state)); assert.equal(state.broadcasts.length, 0); assert.equal(state.customers.length, 0); saveMockState(storage, state);
  assert.deepEqual([...values.keys()], [STORAGE_KEY]);
  values.set(STORAGE_KEY, JSON.stringify({ version: 2, broadcasts: "bad", customers: [] }));
  assert.throws(() => loadMockState(storage), /형식/);
});

test("timestamps alone do not create a meaningful dashboard change", () => {
  const state = emptyState();
  const broadcast = addBroadcast(state, "수정 시각 테스트").state;
  const timestampOnly = { ...broadcast, broadcasts: broadcast.broadcasts.map((item) => ({ ...item, updatedAt: "2026-09-09T00:00:00.000Z" })) };
  assert.equal(hasMeaningfulDashboardChange(broadcast, timestampOnly), false);
  const changedTitle = { ...timestampOnly, broadcasts: timestampOnly.broadcasts.map((item) => ({ ...item, title: "변경된 제목" })) };
  assert.equal(hasMeaningfulDashboardChange(broadcast, changedTitle), true);
});

test("legacy Supabase broadcasts and shipping rounds migrate once without overwriting local data", () => {
  const local = emptyState();
  local.customers.push({ id: "local-customer", instagramId: "same.case", delivery: info("999"), updatedAt: "2026-09-01T00:00:00.000Z" });
  const memos = [{
    id: "memo-1", title: "이전 방송", memo: "same.case - 1번 1.5\nwaiting.case - 2번 2.0", paidNicknames: [],
    createdAt: "2026-08-20T12:00:00.000Z", updatedAt: "2026-08-20T13:00:00.000Z",
  }];
  const shippingInfo = { name: "이전 고객", address: "서울시 이전구 1", zipCode: "", phone1: "01011112222", phone2: "", memo: "", items: "" };
  const rounds = [{
    id: "memo-memo-1", createdAt: memos[0].createdAt, updatedAt: memos[0].updatedAt,
    participants: [
      { instagramId: "same.case", status: "READY" as const, shippingInfo },
      { instagramId: "waiting.case", status: "WAITING" as const, shippingInfo: null },
    ],
  }];
  const first = mergeLegacyData(local, memos, rounds);
  assert.equal(first.importedBroadcasts, 1);
  assert.equal(first.state.broadcasts.length, 1);
  assert.equal(first.state.broadcasts[0].settlements.length, 2);
  assert.deepEqual(first.state.broadcasts[0].orders.map((order) => order.status), ["READY", "WAITING"]);
  assert.match(first.state.customers.find((customer) => customer.id === "local-customer")!.delivery.address, /999호/);
  const second = mergeLegacyData(first.state, memos, rounds);
  assert.equal(second.importedBroadcasts, 0);
  assert.equal(second.state.broadcasts.length, 1);
});

test("remote initialization keeps newer local records and remote-only records", () => {
  let remote = emptyState();
  const remoteOnly = addBroadcast(remote, "원격 방송"); remote = remoteOnly.state;
  remote.broadcasts[0].createdAt = "2026-09-01T00:00:00.000Z";
  remote.broadcasts[0].updatedAt = "2026-09-01T00:00:00.000Z";
  remote.customers = [{ id: "remote", instagramId: "same.case", delivery: info("100"), updatedAt: "2026-09-01T00:00:00.000Z", checkHistory: [{ id: "remote-check", date: null, note: "기존" }] }];

  let local = emptyState();
  const localOnly = addBroadcast(local, "로컬 방송"); local = localOnly.state;
  local.broadcasts[0].createdAt = "2026-09-02T00:00:00.000Z";
  local.broadcasts[0].updatedAt = "2026-09-02T00:00:00.000Z";
  local.customers = [{ id: "local", instagramId: "SAME.CASE", delivery: info("200"), updatedAt: "2026-09-02T00:00:00.000Z", checkHistory: [{ id: "local-check", date: "2026-09-02", note: "신규" }] }];

  const merged = mergeDashboardStates(remote, local);
  assert.deepEqual(new Set(merged.broadcasts.map((broadcast) => broadcast.title)), new Set(["원격 방송", "로컬 방송"]));
  assert.equal(merged.customers.length, 1);
  assert.match(merged.customers[0].delivery.address, /200호/);
  assert.deepEqual(new Set(merged.customers[0].checkHistory?.map((check) => check.id)), new Set(["remote-check", "local-check"]));
});

test("an ID-only customer keeps checks and blocks across broadcasts without inventing delivery conflicts", () => {
  // 첫 방송: 주문서를 안 쓴 사람을 아이디만으로 체크해 둔다.
  let { state, broadcastId } = setup(["first.timer"]);
  const ensured = ensureCustomer(state, "@First.Timer");
  state = addCustomerCheck(ensured.state, ensured.customerId, "2026-10-15", "주문서 미작성");
  assert.equal(ensureCustomer(state, "first.timer").created, false);
  assert.equal(state.customers.length, 1);
  assert.deepEqual(state.customers[0].delivery, { name: "", address: "", phone: "" });
  // 아이디만 있는 고객은 정산 분석 때 빈 배송정보를 채우지 않는다.
  state = saveSettlement(state, broadcastId, "first.timer - 1번 1.5");
  const order = state.broadcasts[0].orders[0];
  assert.equal(order.delivery, null);
  assert.equal(order.status, "WAITING");
  // 다음에 주문서를 쓰면 충돌 없이 출력 대기가 되고, 체크 이력은 그대로 이어진다.
  state = registerOrder(state, broadcastId, `인스타 아이디: first.timer\n성함: ${info().name}\n주소: ${info().address}\n연락처: ${info().phone}`).state;
  const registered = state.broadcasts[0].orders[0];
  assert.equal(registered.conflict, null);
  assert.equal(registered.status, "READY");
  assert.equal(state.customers.length, 1);
  assert.equal(customerCheckCount(state.customers[0]), 1);
  assert.equal(state.customers[0].delivery.name, info().name);
  // 배송정보 없이 아이디만 고쳐 저장할 수도 있다.
  const blank = ensureCustomer(state, "only.id");
  assert.doesNotThrow(() => editCustomer(blank.state, blank.customerId, { name: "", address: "", phone: "" }, "only.id2"));
  assert.throws(() => editCustomer(blank.state, blank.customerId, { name: "이름만", address: "", phone: "" }));
});

test("a settlement line with a wrong separator is reported, and fixing it links the waiting order form", () => {
  // "_"로 잘못 친 줄은 안내문처럼 건너뛰지 않고 오류로 알린다.
  const typo = analyzeSettlement("9/22\n1.\nNadoo_nadoo_ _ 2.09 + 5\nBomi415 1.29\n오늘 배송은 쉽니다\nok.buyer - 1.5");
  assert.deepEqual(typo.errors.map((error) => error.line), [3, 4]);
  assert.equal(typo.buyers.length, 1);
  let { state, broadcastId } = setup(["ok.buyer"]);
  state = saveSettlement(state, broadcastId, "ok.buyer - 1.5\nNadoo_nadoo_ _ 2.09 + 5");
  state = registerOrder(state, broadcastId, `nadoo_nadoo_\n${info().name}\n${info().address}\n${info().phone}`).state;
  let orphan = state.broadcasts[0].orders.find((order) => order.instagramId === "nadoo_nadoo_")!;
  assert.equal(orphan.settlementId, null);
  // 줄을 고쳐 다시 분석하면 중복 주문 없이 그 주문서에 이어지고 출력 대기가 된다.
  state = saveSettlement(state, broadcastId, "ok.buyer - 1.5\nNadoo_nadoo_ - 2.09 + 5");
  const nadoo = state.broadcasts[0].orders.filter((order) => order.instagramId.toLowerCase() === "nadoo_nadoo_");
  assert.equal(nadoo.length, 1);
  orphan = nadoo[0];
  assert.notEqual(orphan.settlementId, null);
  assert.equal(orphan.status, "READY");
  assert.equal(state.customers.some((customer) => customer.instagramId === "nadoo_nadoo_"), true);
});

test("큰 엑셀도 만든다 (바이트를 한 번에 펼치면 호출 스택이 넘친다)", async () => {
  const rows = Array.from({ length: 3000 }, (_, index) => [`주문 ${index}`, "서울특별시 강남구 테헤란로 123 101동 1001호", "010-1234-5678", "슬림 롱 FREE 블랙 1, 와이드 L 멜란지 2"]);
  const bytes = createWorkbook([{ name: "주문", rows: [["주문", "주소", "전화", "품목"], ...rows] }]);
  const sheets = await readXlsxFile(Buffer.from(bytes));
  assert.equal(sheets[0].data.length, 3001);
});

test("CSS는 색과 글자 크기를 tokens.css에서만 가져온다", () => {
  for (const file of ["app/globals.css", "app/group-buy/group-buy.css", "app/group-buy/admin-v2.css", "app/dashboard-v2/broadcasts-v2.css"]) {
    const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g), null, `${file}: 색은 --uc-* 토큰으로`);
    assert.deepEqual(css.match(/font-size:\s*[\d.]+px/g), null, `${file}: 글자 크기는 --uc-fs-* 토큰으로`);
  }
});

test("출력 대기가 된 시각을 남기고, 출력 대기·완료 탭은 그 시각이 최근인 것부터 보여 준다", () => {
  const at = "2026-11-25T00:00:00.000Z";
  const order = (n: number): Order => ({ id: `o${n}`, instagramId: `user${n}`, settlementId: `s${n}`, delivery: info(String(n)), status: "READY", registrationConfirmed: true, sourceText: "주문서", extractionWarnings: [], conflict: null });
  let state: DashboardState = { version: 2, customers: [], broadcasts: [{ id: "b", title: "방송", memo: "", memoDraft: "", orderDraft: "", settlementErrors: [], createdAt: at, updatedAt: at,
    settlements: [1, 2].map((n) => ({ id: `s${n}`, instagramId: `user${n}`, quantity: 1, total: 10000, items: ["상품"] })), orders: [{ ...order(1), readyAt: "2026-11-24T09:00:00.000Z" }, order(2)] }] };
  state = exportReadyOrders(state, "b", () => {});
  const done = state.broadcasts[0].orders;
  assert.ok(done.every((o) => o.status === "COMPLETED"));
  assert.equal(done[0].readyAt, "2026-11-24T09:00:00.000Z");
  state = restoreOrder(state, "b", "o2");
  assert.ok(state.broadcasts[0].orders.find((o) => o.id === "o2")!.readyAt);
  state = revertToWaiting(state, "b", "o2");
  assert.equal(state.broadcasts[0].orders.find((o) => o.id === "o2")!.readyAt, undefined);
  const list = [order(1), { ...order(2), readyAt: "2026-11-25T01:00:00.000Z" }, { ...order(3), status: "COMPLETED" as const, readyAt: "2026-11-25T02:00:00.000Z" }];
  assert.deepEqual(sortByReadyTime(list).map((o) => o.id), ["o3", "o2", "o1"]);
});

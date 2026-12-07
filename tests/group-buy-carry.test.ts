import test from "node:test";
import assert from "node:assert/strict";
import { adjustStock, duplicateGroupBuy, saveGroupBuy, settleCarriedStock } from "../app/group-buy/model";
import { createSeedState } from "../app/group-buy/mock";
import { publicGroupBuy, withOrderedQty } from "../app/group-buy/sync";
import type { GbOption, GroupBuy, GroupBuyState } from "../app/group-buy/types";

const DAY = 24 * 60 * 60 * 1000;
const options = (groupBuy: GroupBuy) => groupBuy.products.flatMap((product) => product.options);

/** 원본 A: 지금 진행 중이고 copyAt + 1일에 마감. 재고 있는 옵션 하나에는 주문이 들어와 있다. */
function setup() {
  const copyAt = new Date("2026-12-01T03:00:00Z");
  let state = withOrderedQty(createSeedState(copyAt));
  const sourceId = state.groupBuys[0].id;
  state = {
    ...state,
    groupBuys: state.groupBuys.map((groupBuy) => groupBuy.id !== sourceId ? groupBuy : {
      ...groupBuy, status: "open", statusSetAt: new Date(copyAt.getTime() - 3 * DAY).toISOString(),
      opensAt: new Date(copyAt.getTime() - 2 * DAY).toISOString(), closesAt: new Date(copyAt.getTime() + DAY).toISOString(),
    }),
  };
  const source = state.groupBuys.find((item) => item.id === sourceId)!;
  const stocked = options(source).find((option) => option.stockQty != null && option.orderedQty > 0) ?? options(source).find((option) => option.stockQty != null)!;
  const copied = duplicateGroupBuy(state, sourceId, copyAt);
  return { copyAt, sourceId, stocked, state: copied.state, copyId: copied.groupBuyId };
}
const copyOf = (state: GroupBuyState, id: string) => state.groupBuys.find((item) => item.id === id)!;
const linkedTo = (state: GroupBuyState, copyId: string, sourceOptionId: string) => options(copyOf(state, copyId)).find((option) => option.carryFrom?.optionId === sourceOptionId);
/** 원본 옵션에 주문 수량을 더한 것처럼 만든다(남은 재고가 줄어듦). */
function orderMore(state: GroupBuyState, optionId: string, qty: number): GroupBuyState {
  return { ...state, groupBuys: state.groupBuys.map((groupBuy) => ({ ...groupBuy, products: groupBuy.products.map((product) => ({ ...product, options: product.options.map((option: GbOption) => option.id === optionId ? { ...option, orderedQty: option.orderedQty + qty } : option) })) })) };
}

test("복제: 재고 있는 옵션은 원본 옵션과 연결되고 원본의 남은 재고로 시작한다", () => {
  const { state, sourceId, stocked, copyId } = setup();
  const source = copyOf(state, sourceId);
  const linked = linkedTo(state, copyId, stocked.id)!;
  assert.ok(linked, "원본 옵션과 연결");
  assert.equal(linked.carryFrom!.groupBuyId, sourceId);
  assert.equal(linked.stockQty, Math.max(0, stocked.stockQty! - stocked.orderedQty));
  assert.equal(linked.orderedQty, 0);
  for (const option of options(copyOf(state, copyId))) if (option.stockQty == null) assert.equal(option.carryFrom, undefined, "무제한 옵션은 연결하지 않음");
  assert.equal(options(source).every((option) => !option.carryFrom), true, "원본은 그대로");
});

test("원본이 진행 중이면 복제본 재고는 원본의 지금 남은 재고를 따라가고 저장하지 않는다", () => {
  const { state, copyAt, stocked, copyId } = setup();
  const later = orderMore(state, stocked.id, 2);
  const result = settleCarriedStock(later, new Date(copyAt.getTime() + 60 * 60 * 1000));
  const linked = linkedTo(result.state, copyId, stocked.id)!;
  assert.equal(linked.stockQty, Math.max(0, stocked.stockQty! - stocked.orderedQty - 2));
  assert.deepEqual(result.settled, []);
});

test("원본이 마감되면 그때 남은 재고로 확정하고 연결을 끊는다", () => {
  const { state, copyAt, stocked, copyId } = setup();
  const later = orderMore(state, stocked.id, 1);
  const result = settleCarriedStock(later, new Date(copyAt.getTime() + 2 * DAY));
  assert.deepEqual(result.settled, [copyId]);
  const copy = copyOf(result.state, copyId);
  assert.equal(options(copy).some((option) => option.carryFrom), false);
  const index = options(copyOf(state, copyId)).findIndex((option) => option.carryFrom?.optionId === stocked.id);
  assert.equal(options(copy)[index].stockQty, Math.max(0, stocked.stockQty! - stocked.orderedQty - 1));
  assert.deepEqual(settleCarriedStock(result.state, new Date(copyAt.getTime() + 3 * DAY)).settled, [], "확정 뒤에는 다시 바뀌지 않음");
});

test("복제본을 먼저 시작하면 그 시점에 확정한다", () => {
  const { state, copyAt, copyId } = setup();
  const started = { ...state, groupBuys: state.groupBuys.map((groupBuy) => groupBuy.id === copyId ? { ...groupBuy, status: "open" as const, statusSetAt: new Date(copyAt.getTime() + 60_000).toISOString() } : groupBuy) };
  const result = settleCarriedStock(started, new Date(copyAt.getTime() + 2 * 60_000));
  assert.deepEqual(result.settled, [copyId]);
  assert.equal(options(copyOf(result.state, copyId)).some((option) => option.carryFrom), false);
});

test("재고를 직접 고치면 그 옵션은 따라가지 않는다", () => {
  const { state, stocked, copyId } = setup();
  const copy = copyOf(state, copyId);
  const target = options(copy).find((option) => option.carryFrom?.optionId === stocked.id)!;
  const edited: GroupBuy = { ...copy, bankName: "농협", bankAccount: "1", bankHolder: "a", products: copy.products.map((product) => ({ ...product, options: product.options.map((option) => option.id === target.id ? { ...option, stockQty: 99 } : option) })) };
  const saved = options(copyOf(saveGroupBuy(state, edited), copyId));
  assert.equal(saved.find((option) => option.id === target.id)!.carryFrom, undefined);
  assert.equal(saved.find((option) => option.id === target.id)!.stockQty, 99);
  assert.ok(saved.some((option) => option.id !== target.id && option.carryFrom), "다른 옵션은 계속 따라감");

  const unchanged = options(copyOf(saveGroupBuy(state, { ...copy, title: "제목만 바꿈" }), copyId));
  assert.ok(unchanged.find((option) => option.id === target.id)!.carryFrom, "재고를 안 고치면 유지");

  const adjusted = options(copyOf(adjustStock(state, copyId, target.id, 3, "입고"), copyId));
  assert.equal(adjusted.find((option) => option.id === target.id)!.carryFrom, undefined);
});

test("고객 화면에는 원본 연결 정보를 보내지 않는다", () => {
  const { state, copyId } = setup();
  assert.equal(options(publicGroupBuy(copyOf(state, copyId))).some((option) => "carryFrom" in option), false);
});

import { normalizePhoneNumber } from "./shipping-parser";
import type { Broadcast, DashboardState, Order } from "./types";

// 방송 주문 4단계(공구와 같은 결): 입금 대기 → 출력 대기 → 송장 대기 → 발송 완료.
// 저장 상태(OrderStatus)는 그대로 두고, 출력 완료(COMPLETED)를 송장번호 유무로 송장 대기·발송 완료로 나눠 본다.
// 지금은 /test 화면에서만 이 단계로 보여준다. 운영 방송 내역은 전처럼 입금 전·출력 대기·출력 완료로 보인다.

export type BroadcastStage = "WAITING" | "READY" | "TRACKING" | "SHIPPED";
export const STAGE_LABEL: Record<BroadcastStage, string> = { WAITING: "입금 대기", READY: "출력 대기", TRACKING: "송장 대기", SHIPPED: "발송 완료" };
export const STAGE_ORDER: BroadcastStage[] = ["WAITING", "READY", "TRACKING", "SHIPPED"];

export function broadcastStage(order: Order): BroadcastStage {
  if (order.status === "WAITING") return "WAITING";
  if (order.status === "READY") return "READY";
  return order.trackingNo ? "SHIPPED" : "TRACKING";
}

export type BroadcastTrackingRow = { row: number; name: string; phone: string; trackingNo: string; courier: string };
export type BroadcastTrackingMatch = BroadcastTrackingRow & { candidates: string[] };
const nameKey = (value: string) => value.replace(/\s+/g, "");
const phoneKey = (value: string) => normalizePhoneNumber(value);

/** 송장 엑셀 행을 받는 분 이름·전화번호로 이 방송의 출력 완료 주문과 맞춘다. 후보가 정확히 1개일 때만 자동 연결. */
export function matchBroadcastTracking(broadcast: Broadcast, rows: BroadcastTrackingRow[]): BroadcastTrackingMatch[] {
  const printed = broadcast.orders.filter((order) => order.status === "COMPLETED" && order.delivery);
  return rows.map((row) => {
    const name = nameKey(row.name);
    const phone = phoneKey(row.phone);
    const both = printed.filter((order) => nameKey(order.delivery!.name) === name && phoneKey(order.delivery!.phone) === phone);
    const either = both.length ? both : printed.filter((order) => (name && nameKey(order.delivery!.name) === name) || (/^010-\d{4}-\d{4}$/.test(phone) && phoneKey(order.delivery!.phone) === phone));
    // 같은 사람이 이 방송에서 주문이 2건 이상이면 송장이 아직 없는 주문을 먼저 후보로 둔다.
    const pending = either.filter((order) => !order.trackingNo);
    return { ...row, candidates: (pending.length ? pending : either).map((order) => order.id) };
  });
}

export function setBroadcastTracking(state: DashboardState, broadcastId: string, assignments: { orderId: string; courier: string; trackingNo: string }[], at = new Date().toISOString()): DashboardState {
  const byId = new Map(assignments.map((item) => [item.orderId, item]));
  const broadcast = state.broadcasts.find((item) => item.id === broadcastId);
  if (!broadcast) throw new Error("방송 작업을 찾을 수 없습니다.");
  if (assignments.some((item) => broadcast.orders.find((order) => order.id === item.orderId)?.status !== "COMPLETED")) throw new Error("송장은 출력 완료 주문에만 등록할 수 있어요.");
  const orders = broadcast.orders.map((order) => {
    const found = byId.get(order.id);
    if (!found) return order;
    const trackingNo = found.trackingNo.trim();
    if (!trackingNo) { const { courier: _courier, trackingNo: _trackingNo, ...rest } = order; return rest; }
    return { ...order, courier: found.courier.trim(), trackingNo };
  });
  return { ...state, broadcasts: state.broadcasts.map((item) => item.id === broadcastId ? { ...item, orders, updatedAt: at } : item) };
}

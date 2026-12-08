export type OrderStatus = "WAITING" | "READY" | "COMPLETED";
export type Delivery = { name: string; address: string; phone: string };
export type CustomerCheck = { id: string; date: string | null; note: string };
export type Customer = {
  id: string;
  instagramId: string;
  delivery: Delivery;
  updatedAt: string;
  lastOrderedAt?: string;
  blocked?: boolean;
  legacyCheckCount?: number;
  checkHistory?: CustomerCheck[];
  /** 이 고객으로 합쳐진 고객의 합치기 전 모습. 그 아이디로 온 주문도 이 고객으로 묶고, 분리할 때 되살린다. */
  mergedCustomers?: Customer[];
  /** "다른 사람"으로 확인한 고객 id. 중복 추천에서 뺀다. */
  distinctFrom?: string[];
};
export type Settlement = {
  id: string;
  instagramId: string;
  quantity: number;
  total: number;
  items: string[];
};
export type SettlementError = { line: number; text: string; message: string };
export type Order = {
  id: string;
  instagramId: string;
  settlementId: string | null;
  delivery: Delivery | null;
  shippingMessage?: string;
  status: OrderStatus;
  /** 출력 대기가 된 시각. 출력 대기·완료 탭은 이 시각이 최근인 것부터 보여 준다. */
  readyAt?: string;
  registrationConfirmed: boolean;
  sourceText: string;
  extractionWarnings: string[];
  conflict: { previous: Delivery; incoming: Delivery; customerId: string } | null;
  /** 주문자가 주문자 화면에서 배송정보와 입금자명을 직접 남긴 기록. 입금 확인은 여전히 판매자가 한다. */
  buyerReport?: BuyerReport;
  /** 송장(출력 완료 뒤 택배사 송장 엑셀로 등록). 송장번호가 있으면 발송 완료, 없으면 송장 대기로 본다. */
  courier?: string;
  trackingNo?: string;
};
export type PaymentAccount = { bankName: string; bankAccount: string; bankHolder: string };
/** instagramId: 주문자가 직접 적은 아이디. 판매자가 정산에 적은 아이디와 다를 때만 남긴다. */
export type BuyerReport = { depositorName: string; reportedAt: string; instagramId?: string };
export type Broadcast = {
  id: string;
  title: string;
  memo: string;
  memoDraft: string;
  orderDraft: string;
  settlements: Settlement[];
  settlementErrors: SettlementError[];
  orders: Order[];
  /** 정산 분석으로 정산 내용이 마지막으로 바뀐 시각. 주문자 화면 공지("정산 업데이트 완료")에 쓴다. */
  settledAt?: string;
  createdAt: string;
  updatedAt: string;
};
/** payment: 주문자 화면에 보여줄 입금 계좌(방송 공통 설정). */
export type DashboardState = { version: 2; broadcasts: Broadcast[]; customers: Customer[]; payment?: PaymentAccount };
export type Issue = { code: string; message: string };
export type CustomerImportRecord = { instagramId: string; delivery: Delivery; row: number };
export type CustomerImportSummary = { created: number; updated: number; unchanged: number; total: number };

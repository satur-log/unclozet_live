"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ExternalLink, Search, Truck } from "lucide-react";
import { buyerLookup, settlementSections, submitBuyerOrder, type BuyerStage, type BuyerView, type SettlementSection } from "./buyer";
import { LOCAL_TEST_STORAGE_KEY, saveMockState } from "./repository";
import { loadTestState } from "./buyer-demo";
import type { DashboardState, Settlement } from "./types";
import { maskAddress, maskName, maskPhone, trackingUrl } from "../group-buy/model";
import { formatPhoneInput } from "../group-buy/ui";
import { CopyButton, loadPostcodeScript } from "../group-buy/customer";
import "../group-buy/group-buy.css";
import "./buyer-page.css";

// 주문자 화면(테스트). /test 방송 내역과 같은 이 브라우저의 localStorage만 읽고 쓴다.
// 서버·Supabase는 건드리지 않으므로, 같은 브라우저에서 판매자 탭과 나란히 열어 흐름을 확인하는 용도다.

export const won = (value: number) => `${value.toLocaleString("ko-KR")}원`;
export const stageText: Record<BuyerStage, { label: string; note: string }> = {
  FORM: { label: "입금 대기", note: "입금하신 뒤 받는 곳을 확인하고 '입금했어요'를 눌러 주세요." },
  REPORTED: { label: "입금 확인 중", note: "판매자가 입금을 확인하면 출력 대기로 바뀌어요. 그 전까지는 정보를 고칠 수 있어요." },
  READY: { label: "출력 대기", note: "입금이 확인됐어요. 곧 택배를 보낼 준비를 해요. 배송정보를 바꾸려면 판매자에게 DM으로 알려 주세요." },
  COMPLETED: { label: "송장 대기", note: "택배 접수 중이에요. 송장번호가 나오면 여기서 배송 조회를 할 수 있어요." },
  SHIPPED: { label: "발송 완료", note: "택배를 보냈어요. 아래에서 배송 조회를 할 수 있어요." },
};

/** 발송 완료 주문의 송장번호와 배송 조회 링크. */
export function TrackingBox({ courier, trackingNo }: { courier: string; trackingNo: string }) {
  return <section className="gb-tracking bb-tracking"><Truck /><div><span>{courier || "택배"}</span><strong className="mono">{trackingNo}</strong></div><a href={trackingUrl(courier, trackingNo)} target="_blank" rel="noreferrer">배송 조회<ExternalLink /></a></section>;
}

export function readState(): DashboardState { return loadTestState(window.localStorage); }

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="gb-field full"><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}

export const BUYER_HOME = "/test/b";
const weekday = ["일", "월", "화", "수", "목", "금", "토"];
const pad = (n: number) => String(n).padStart(2, "0");
export const broadcastDate = (value: string) => { const d = new Date(value); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${weekday[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** 고정 링크에서 고른 아이디를 방송 화면으로 넘긴다. 주소(URL)에 아이디·연락처를 남기지 않으려고 sessionStorage를 쓴다. */
export const HANDOFF_KEY = "unclozet-broadcast-buyer-handoff";
type Handoff = { instagramId: string; last4: string };
function readHandoff(): Handoff | null {
  // 화면이 두 번 그려져도(개발 모드·페이지 전환) 같은 값을 읽도록 여기서는 지우지 않는다. 처음 화면으로 돌아가거나 다시 찾을 때 지운다.
  try { const raw = window.sessionStorage.getItem(HANDOFF_KEY); return raw ? JSON.parse(raw) as Handoff : null; }
  catch { return null; }
}
export function clearHandoff() { try { window.sessionStorage.removeItem(HANDOFF_KEY); } catch { /* 없으면 그만 */ } }

export function BroadcastBuyerPage({ broadcastId }: { broadcastId: string }) {
  const [title, setTitle] = useState<string | null | undefined>(undefined);
  const [instagramId, setInstagramId] = useState("");
  const [last4, setLast4] = useState("");
  const [view, setView] = useState<BuyerView | null>(null);
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", postcode: "", address: "", addressDetail: "", phone: "", shippingMessage: "", depositorName: "" });
  const [addressNote, setAddressNote] = useState("");
  /** 같은 아이디가 없을 때 고를 수 있는 정산 줄. null이면 아직 찾기 전이거나 바로 찾은 경우. */
  const [candidates, setCandidates] = useState<Settlement[] | null>(null);
  const [sections, setSections] = useState<SettlementSection[] | null>(null);
  const [sectionOf, setSectionOf] = useState<Map<string, string>>(new Map());

  // 공구 주문서와 같은 도로명주소 검색. 불러오지 못하면 직접 입력으로 계속 진행한다(외부 API가 접수를 막지 않게).
  async function searchAddress() {
    try {
      await loadPostcodeScript();
      new window.daum!.Postcode({ oncomplete: (data) => { setForm((current) => ({ ...current, postcode: data.zonecode, address: data.roadAddress || data.jibunAddress })); setAddressNote(""); } }).open();
    } catch { setAddressNote("주소 검색을 불러오지 못했어요. 주소를 직접 입력해 주세요."); }
  }

  useEffect(() => {
    try { setTitle(readState().broadcasts.find((item) => item.id === broadcastId)?.title ?? null); }
    catch { setTitle(null); }
  }, [broadcastId]);

  // 고정 링크에서 아이디를 받고 왔으면 바로 찾는다.
  useEffect(() => {
    if (!title) return;
    const handoff = readHandoff();
    if (!handoff?.instagramId) return;
    setInstagramId(handoff.instagramId); setLast4(handoff.last4);
    lookup(undefined, handoff.instagramId, handoff.last4);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  // 판매자 탭에서 입금 확인·출력을 하면 이 화면 상태도 바로 바뀐다.
  useEffect(() => {
    if (!view) return;
    const verified = { id: view.settlement.instagramId, last4, settlementId: view.settlement.id };
    function sync(event: StorageEvent) {
      if (event.key !== LOCAL_TEST_STORAGE_KEY) return;
      try { const found = buyerLookup(readState(), broadcastId, verified.id, verified.last4, verified.settlementId); if (found.ok) setView(found.view); } catch { /* 다음 변경 때 다시 읽는다 */ }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [view, broadcastId, last4]);

  function lookup(settlementId?: string, typed = instagramId, phoneLast4 = last4) {
    let found;
    try { found = buyerLookup(readState(), broadcastId, typed, phoneLast4, settlementId); }
    catch { setMessage("저장된 테스트 데이터를 읽지 못했어요."); return; }
    if (!found.ok) {
      setMessage(found.message);
      if (found.candidates) {
        const all = readSections();
        setCandidates(found.candidates);
        setSectionOf(new Map(all.flatMap((section) => section.label ? section.settlements.map((item) => [item.id, section.label!] as const) : [])));
        setSections(found.candidates.length ? null : all);
      }
      return;
    }
    setMessage(""); setCandidates(null); setSections(null);
    setView(found.view);
    const saved = found.view.order?.delivery ?? found.view.savedDelivery;
    setForm({
      name: saved?.name ?? "", postcode: "", address: saved?.address ?? "", addressDetail: "", phone: saved?.phone ?? "",
      shippingMessage: found.view.order?.shippingMessage ?? "", depositorName: found.view.order?.buyerReport?.depositorName ?? "",
    });
    setEditing(found.view.stage === "FORM");
  }
  function open(event: React.FormEvent) { event.preventDefault(); lookup(); }
  function readSections() {
    try { const broadcast = readState().broadcasts.find((item) => item.id === broadcastId); return broadcast ? settlementSections(broadcast) : []; }
    catch { return []; }
  }
  const showAll = () => setSections(readSections());

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!view) return;
    try {
      // 판매자 탭이 그사이 바꾼 내용을 덮어쓰지 않도록 저장 직전에 다시 읽는다.
      const next = submitBuyerOrder(readState(), broadcastId, view.settlement.instagramId, last4, {
        typedInstagramId: instagramId,
        delivery: { name: form.name, address: [form.address, form.addressDetail].map((part) => part.trim()).filter(Boolean).join(" "), phone: form.phone }, shippingMessage: form.shippingMessage, depositorName: form.depositorName,
      }, undefined, view.settlement.id);
      saveMockState(window.localStorage, next, LOCAL_TEST_STORAGE_KEY);
      const phoneLast4 = form.phone.replace(/\D/g, "").slice(-4);
      setLast4(phoneLast4);
      const found = buyerLookup(next, broadcastId, view.settlement.instagramId, phoneLast4, view.settlement.id);
      if (found.ok) setView(found.view);
      setEditing(false);
      setMessage("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "저장하지 못했어요."); }
  }

  function reset() { clearHandoff(); setView(null); setInstagramId(""); setLast4(""); setMessage(""); setEditing(false); setCandidates(null); setSections(null); }
  const pickList = (list: Settlement[], withSection = false) => <ul className="bb-picks">{list.map((item) => <li key={item.id}><button type="button" onClick={() => lookup(item.id)}><b>@{item.instagramId}</b><span>{withSection && sectionOf.get(item.id) ? `${sectionOf.get(item.id)} · ` : ""}{item.items.join(" · ")}</span><strong>{won(item.total)}</strong></button></li>)}</ul>;

  if (title === undefined) return <div className="gb-customer"><p className="gb-center-note">불러오는 중…</p></div>;
  if (title === null) return <div className="gb-customer"><div className="gb-view-page"><div className="gb-notice"><strong>방송을 찾을 수 없어요</strong><p>이 테스트 링크는 /test 방송 내역을 만든 같은 브라우저에서만 열려요.</p></div></div></div>;

  const settlement = view?.settlement;
  const order = view?.order;
  const stage = view ? stageText[view.stage] : null;
  /** 입금 전이면 금액·계좌 복사 상자를 보여준다. 금액이 두 번 보이지 않게 위쪽 합계 줄은 갯수만 남긴다. */
  const payNow = Boolean(view && (view.stage === "FORM" || view.stage === "REPORTED") && view.payment);

  return <div className="gb-customer">
    <div className="bb-test-bar">테스트 화면 · 이 브라우저에만 저장돼요. 실제 주문자에게 보내지 마세요.</div>
    <div className="gb-view-page gb-shop">
      <Link className="bb-back" href={BUYER_HOME}>← 내 주문으로</Link>
      <header className="gb-lookup-head"><h1>{title} 정산 확인</h1><p>공지에 적힌 인스타그램 아이디로 내 정산을 확인하고 배송정보를 남겨 주세요.</p></header>

      {!view ? <form className="gb-lookup-form" onSubmit={open}>
        <Field label="인스타그램 아이디"><input value={instagramId} onChange={(e) => setInstagramId(e.target.value)} placeholder="instagram_id" autoCapitalize="off" autoComplete="off" /></Field>
        <Field label="연락처 뒤 4자리" hint="이전에 주문한 적이 있으면 입력해 주세요. 처음이면 비워 두세요."><input value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" maxLength={4} /></Field>
        <button type="submit">내 정산 보기</button>
        {message ? <p className="gb-error" role="alert">{message}</p> : null}
        {candidates?.length ? <>{pickList(candidates, true)}{sections ? null : <div><button type="button" className="gb-secondary" onClick={showAll}>목록에 없어요 · 전체 정산 보기</button></div>}</> : null}
        {sections ? <div className="bb-sections">
          <p className="gb-help">판매자가 아이디를 다르게 적었을 수 있어요. 방송 구역과 품목·금액을 보고 내 주문을 골라 주세요.</p>
          {sections.length > 1 ? <nav className="bb-section-nav" aria-label="구역">{sections.map((section, index) => <a key={index} href={`#bb-section-${index}`}>{section.label ?? "구역 없음"}<b>{section.settlements.length}</b></a>)}</nav> : null}
          {sections.length ? sections.map((section, index) => <section key={index} id={`bb-section-${index}`} className="bb-section">{section.label ? <h3>{section.label}</h3> : null}{pickList(section.settlements)}</section>) : <p className="gb-help">이 방송에 정산이 아직 없어요.</p>}
        </div> : null}
      </form> : null}

      {view && settlement && stage ? <section className="gb-order-card bb-card" aria-live="polite">
        <header><h2>@{settlement.instagramId}</h2><span className={`gb-pill bb-pill ${view.stage === "FORM" ? "todo" : view.stage === "REPORTED" ? "wait" : "done"}`}>{stage.label}</span></header>
        <ul className="bb-items">{settlement.items.map((item, i) => <li key={`${item}-${i}`}>{item}</li>)}</ul>
        {payNow ? <p className="bb-count">총 {settlement.quantity}개</p> : <dl className="bb-total"><dt>총 {settlement.quantity}개 · 정산 금액</dt><dd>{won(settlement.total)}</dd></dl>}
        <p className="gb-help">{stage.note}</p>

        {payNow && view.payment ? <section className="gb-pay bb-pay">
          <div className="gb-pay-row"><span>입금하실 금액</span><strong>{won(settlement.total)}</strong><CopyButton text={String(settlement.total)} label="입금액" /></div>
          <div className="gb-pay-row"><span>{view.payment.bankName} · {view.payment.bankHolder}</span><strong className="mono">{view.payment.bankAccount}</strong><CopyButton text={view.payment.bankAccount.replace(/\D/g, "")} label="계좌번호" /></div>
        </section> : payNow ? <p className="bb-saved">입금 계좌는 방송 공지에서 확인해 주세요.</p> : null}

        {order?.trackingNo ? <TrackingBox courier={order.courier ?? ""} trackingNo={order.trackingNo} /> : null}
        {editing ? <form className="gb-lookup-form bb-form" onSubmit={submit}>
          {view.savedDelivery && view.stage === "FORM" ? <p className="bb-saved">지난번 배송정보를 채워 두었어요. 바뀐 곳만 고쳐 주세요.</p> : null}
          <Field label="입금자명"><input value={form.depositorName} onChange={(e) => setForm({ ...form, depositorName: e.target.value })} placeholder="홍길동" /></Field>
          <Field label="받는분 성함"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></Field>
          <label className="gb-field full"><span>주소</span>
            <div className="gb-address-row"><input className="postcode" value={form.postcode} onChange={(e) => setForm({ ...form, postcode: e.target.value.replace(/\D/g, "").slice(0, 5) })} placeholder="우편번호" inputMode="numeric" aria-label="우편번호" /><button type="button" className="gb-secondary" onClick={() => void searchAddress()}><Search />주소 검색</button></div>
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="기본 주소" autoComplete="street-address" aria-label="기본 주소" />
            <input value={form.addressDetail} onChange={(e) => setForm({ ...form, addressDetail: e.target.value })} placeholder="상세 주소 (동·호수)" aria-label="상세 주소" />
            {addressNote ? <small className="error">{addressNote}</small> : null}
          </label>
          <Field label="연락처"><input value={form.phone} onChange={(e) => setForm({ ...form, phone: formatPhoneInput(e.target.value) })} inputMode="numeric" placeholder="010-0000-0000" autoComplete="tel" /></Field>
          <Field label="배송 메시지 (선택)"><input value={form.shippingMessage} onChange={(e) => setForm({ ...form, shippingMessage: e.target.value })} placeholder="문 앞에 놓아 주세요" /></Field>
          <button type="submit">{view.stage === "FORM" ? "입금했어요" : "정보 수정"}</button>
          {message ? <p className="gb-error" role="alert">{message}</p> : null}
        </form> : order?.delivery ? <dl className="bb-ship">
          <div><dt>받는분</dt><dd>{maskName(order.delivery.name)} · {maskPhone(order.delivery.phone)}</dd></div>
          <div><dt>주소</dt><dd>{maskAddress(order.delivery.address)}</dd></div>
          {order.buyerReport ? <div><dt>입금자명</dt><dd>{order.buyerReport.depositorName}</dd></div> : null}
        </dl> : null}

        <div className="bb-actions">
          {!editing && view.stage === "REPORTED" ? <button type="button" onClick={() => setEditing(true)}>정보 고치기</button> : null}
          <button type="button" onClick={reset}>다른 아이디로 보기</button>
        </div>
      </section> : null}
    </div>
  </div>;
}

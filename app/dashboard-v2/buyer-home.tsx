"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Search } from "lucide-react";
import { buyerHome, settlementNotices, submitBuyerOrder, type BuyerBroadcast, type BuyerHome, type BuyerOrderCard } from "./buyer";
import { BUYER_HOME, broadcastDate, clearHandoff, Field, HANDOFF_KEY, readState, stageText, TrackingBox, won } from "./buyer-page";
import { LOCAL_TEST_STORAGE_KEY, saveMockState } from "./repository";
import type { Delivery } from "./types";
import { maskPhone } from "../group-buy/model";
import { formatPhoneInput } from "../group-buy/ui";
import { CopyButton, loadPostcodeScript } from "../group-buy/customer";
import "../group-buy/group-buy.css";
import "./buyer-page.css";

// 주문자 고정 링크(/test/b) "내 주문" 화면(테스트).
// 재방문 고객이 대부분이라, 한 번 확인한 아이디는 이 기기에 기억해 두고 다음부터는 링크만 열면 최근 주문이 바로 보이게 한다.
// 최근 1주일 방송의 내 주문을 날짜별 카드로 한 화면에 모두 보여주고, 입금은 방송별로 따로 한다.
// 이 브라우저 저장소만 쓰므로 서버·Supabase는 건드리지 않는다.

const ME_KEY = "unclozet-broadcast-buyer-me";
type Me = { instagramId: string; last4: string };
const readMe = (): Me | null => { try { const raw = window.localStorage.getItem(ME_KEY); return raw ? JSON.parse(raw) as Me : null; } catch { return null; } };
const saveMe = (me: Me) => { try { window.localStorage.setItem(ME_KEY, JSON.stringify(me)); } catch { /* 기억 못 해도 조회는 된다 */ } };
const forgetMe = () => { try { window.localStorage.removeItem(ME_KEY); } catch { /* 없으면 그만 */ } };
const shortTime = (value: string) => { const d = new Date(value); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** 정산이 올라온 방송 공지. 주문자가 "내 방송 정산이 올라왔나" 바로 알 수 있게 한다. */
function Notices() {
  const [list, setList] = useState<ReturnType<typeof settlementNotices>>([]);
  useEffect(() => {
    const load = () => { try { setList(settlementNotices(readState()).slice(0, 5)); } catch { setList([]); } };
    load();
    const sync = (event: StorageEvent) => { if (event.key === LOCAL_TEST_STORAGE_KEY) load(); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  if (!list.length) return null;
  return <section className="bb-notice" aria-label="공지">
    <h2>공지</h2>
    <ul>{list.map((item) => <li key={item.id}><b>{broadcastDate(item.createdAt)} 방송</b><span>정산 업데이트 완료{item.settledAt ? ` · ${shortTime(item.settledAt)}` : ""}</span></li>)}</ul>
  </section>;
}

const pillClass = { FORM: "todo", REPORTED: "wait", READY: "progress", COMPLETED: "progress", SHIPPED: "done" } as const;

export function BroadcastBuyerHome() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [home, setHome] = useState<BuyerHome | null>(null);
  const [instagramId, setInstagramId] = useState("");
  const [last4, setLast4] = useState("");
  const [askPhone, setAskPhone] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback((who: Me, remember: boolean) => {
    let result: BuyerHome;
    try { result = buyerHome(readState(), who.instagramId, who.last4); }
    catch { setMessage("저장된 테스트 데이터를 읽지 못했어요."); return; }
    if (!result.ok && result.needsPhone) {
      // 기억해 둔 번호가 맞지 않으면(번호가 바뀐 경우 등) 기억을 지우고 다시 확인한다.
      forgetMe(); setMe(null); setHome(null); setInstagramId(who.instagramId); setAskPhone(true); setMessage(result.message); return;
    }
    setMessage(""); setHome(result);
    if (result.ok) { setMe(who); if (remember) saveMe(who); }
  }, []);

  useEffect(() => {
    clearHandoff();
    const saved = readMe();
    if (saved) load(saved, true);
    setReady(true);
  }, [load]);

  // 판매자 탭에서 입금 확인·출력을 하면 카드 상태도 바로 바뀐다.
  useEffect(() => {
    if (!me) return;
    const sync = (event: StorageEvent) => { if (event.key === LOCAL_TEST_STORAGE_KEY) load(me, false); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [me, load]);

  function find(event: React.FormEvent) {
    event.preventDefault();
    if (!instagramId.trim()) { setMessage("인스타그램 아이디를 입력해 주세요."); return; }
    load({ instagramId: instagramId.trim().replace(/^@/, ""), last4 }, true);
  }
  function switchId() { forgetMe(); setMe(null); setHome(null); setInstagramId(""); setLast4(""); setAskPhone(false); setMessage(""); }
  function openBroadcast(id: string) {
    try { window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ instagramId: me?.instagramId ?? instagramId.trim(), last4: me?.last4 ?? last4 })); } catch { /* 방송 화면에서 다시 받는다 */ }
    router.push(`${BUYER_HOME}/${encodeURIComponent(id)}`);
  }
  /** 카드에서 접수하면 연락처가 바뀌었을 수 있으니 뒤 4자리를 새로 기억한다. */
  function saved(phone: string) {
    if (!me) return;
    const next = { ...me, last4: phone.replace(/\D/g, "").slice(-4) || me.last4 };
    load(next, true);
  }

  if (!ready) return <div className="gb-customer"><p className="gb-center-note">불러오는 중…</p></div>;
  const dateCards = (list: BuyerBroadcast[]) => <ul className="bb-picks bb-dates">{list.map((item) => <li key={item.id}><button type="button" onClick={() => openBroadcast(item.id)}><b>{broadcastDate(item.createdAt)}</b></button></li>)}</ul>;

  return <div className="gb-customer">
    <div className="bb-test-bar">테스트 화면 · 이 브라우저에만 저장돼요. 실제 주문자에게 보내지 마세요.</div>
    <div className="gb-view-page gb-shop">
      {me && home?.ok ? <>
        <header className="gb-lookup-head bb-me-head"><div><h1>@{me.instagramId}님 주문</h1><p>최근 7일 방송이에요. 입금은 방송마다 따로 해 주세요.</p></div><button type="button" className="bb-link" onClick={switchId}>다른 아이디</button></header>
        {home.cards.length ? <div className="bb-cards">{home.cards.map((card) => <OrderCard key={card.broadcastId} card={card} me={me} depositorName={home.depositorName} onSaved={saved} />)}</div> : null}
        {home.similar.length ? <section className="bb-similar">
          <h2>아이디가 다르게 적힌 방송이 있어요</h2>
          <p className="gb-help">판매자가 아이디를 조금 다르게 적었을 수 있어요. 내가 주문한 방송이면 눌러서 내 주문을 골라 주세요.</p>
          {dateCards(home.similar)}
        </section> : null}
        <Notices />
      </> : <>
        <header className="gb-lookup-head"><h1>방송 주문 확인</h1><p>인스타그램 아이디를 한 번만 입력하면 다음부터는 링크만 열어도 내 주문이 바로 보여요.</p></header>
        <form className="gb-lookup-form" onSubmit={find}>
          <Field label="인스타그램 아이디"><input value={instagramId} onChange={(e) => { setInstagramId(e.target.value); setAskPhone(false); setMessage(""); setHome(null); }} placeholder="instagram_id" autoCapitalize="off" autoComplete="off" /></Field>
          {askPhone ? <Field label="연락처 뒤 4자리" hint="지난번 주문 때 남긴 연락처예요."><input value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" maxLength={4} autoFocus /></Field> : null}
          <button type="submit">내 주문 보기</button>
          {message ? <p className="gb-error" role="alert">{message}</p> : null}
        </form>
        {home && !home.ok && home.recent.length ? dateCards(home.recent) : null}
        <Notices />
      </>}
    </div>
  </div>;
}

type Form = { depositorName: string; name: string; postcode: string; address: string; addressDetail: string; phone: string; shippingMessage: string };
const formFrom = (delivery: Delivery | null | undefined, depositorName: string, shippingMessage = ""): Form =>
  ({ depositorName, name: delivery?.name ?? "", postcode: "", address: delivery?.address ?? "", addressDetail: "", phone: delivery?.phone ?? "", shippingMessage });

/** 날짜별 주문 카드. 맨 위에는 날짜와 진행 상태만 보이고, 입금이 남은 카드는 펼쳐 둔다. */
function OrderCard({ card, me, depositorName, onSaved }: { card: BuyerOrderCard; me: Me; depositorName: string; onSaved: (phone: string) => void }) {
  const { view } = card;
  const { settlement, order, stage, payment } = view;
  const known = order?.delivery ?? view.savedDelivery;
  const waiting = stage === "FORM" || stage === "REPORTED";
  const [open, setOpen] = useState(waiting);
  // 재방문 고객은 지난 배송지를 그대로 쓰는 것이 기본. 처음이거나 "다른 주소로 받기"를 누르면 입력칸을 연다.
  const [editing, setEditing] = useState(stage === "FORM" && !known);
  const [form, setForm] = useState<Form>(formFrom(known, order?.buyerReport?.depositorName || depositorName || known?.name || "", order?.shippingMessage ?? ""));
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const text = stageText[stage];

  async function searchAddress() {
    try {
      await loadPostcodeScript();
      new window.daum!.Postcode({ oncomplete: (data) => { setForm((current) => ({ ...current, postcode: data.zonecode, address: data.roadAddress || data.jibunAddress })); setNote(""); } }).open();
    } catch { setNote("주소 검색을 불러오지 못했어요. 주소를 직접 입력해 주세요."); }
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    const delivery = editing
      ? { name: form.name, address: [form.address, form.addressDetail].map((part) => part.trim()).filter(Boolean).join(" "), phone: form.phone }
      : known!;
    try {
      // 판매자 탭이 그사이 바꾼 내용을 덮어쓰지 않도록 저장 직전에 다시 읽는다.
      const next = submitBuyerOrder(readState(), card.broadcastId, settlement.instagramId, me.last4, {
        typedInstagramId: me.instagramId, delivery, shippingMessage: form.shippingMessage, depositorName: form.depositorName,
      }, undefined, settlement.id);
      saveMockState(window.localStorage, next, LOCAL_TEST_STORAGE_KEY);
      setError(""); setEditing(false);
      onSaved(delivery.phone);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "저장하지 못했어요."); }
  }

  return <article className={`bb-order ${open ? "open" : ""}`}>
    <button type="button" className="bb-order-head" onClick={() => setOpen(!open)} aria-expanded={open}>
      <b>{broadcastDate(card.createdAt)}</b><span className={`gb-pill bb-pill ${pillClass[stage]}`}>{text.label}</span>
    </button>
    {open ? <div className="bb-order-body">
      <ul className="bb-items">{settlement.items.map((item, i) => <li key={`${item}-${i}`}>{item}</li>)}</ul>
      {waiting && payment ? <section className="gb-pay bb-pay">
        <div className="gb-pay-row"><span>입금하실 금액 · 총 {settlement.quantity}개</span><strong>{won(settlement.total)}</strong><CopyButton text={String(settlement.total)} label="입금액" /></div>
        <div className="gb-pay-row"><span>{payment.bankName} · {payment.bankHolder}</span><strong className="mono">{payment.bankAccount}</strong><CopyButton text={payment.bankAccount.replace(/\D/g, "")} label="계좌번호" /></div>
      </section> : <dl className="bb-total"><dt>총 {settlement.quantity}개</dt><dd>{won(settlement.total)}</dd></dl>}
      <p className="gb-help">{text.note}</p>
      {order?.trackingNo ? <TrackingBox courier={order.courier ?? ""} trackingNo={order.trackingNo} /> : null}

      {stage === "FORM" || (stage === "REPORTED" && editing) ? <form className="gb-lookup-form bb-form" onSubmit={submit}>
        {!editing && known ? <div className="bb-ship-pick">
          <div><span>받는 곳</span><b>{known.name} · {maskPhone(known.phone)}</b><p>{known.address}</p></div>
          <button type="button" className="bb-link" onClick={() => { setEditing(true); setForm(formFrom(null, form.depositorName, form.shippingMessage)); }}>다른 주소로 받기</button>
        </div> : <>
          {known ? <button type="button" className="bb-link" onClick={() => { setEditing(false); setForm(formFrom(known, form.depositorName, form.shippingMessage)); }}>← 지난 배송지로 받기</button> : null}
          <Field label="받는분 성함"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></Field>
          <label className="gb-field full"><span>주소</span>
            <div className="gb-address-row"><input className="postcode" value={form.postcode} onChange={(e) => setForm({ ...form, postcode: e.target.value.replace(/\D/g, "").slice(0, 5) })} placeholder="우편번호" inputMode="numeric" aria-label="우편번호" /><button type="button" className="gb-secondary" onClick={() => void searchAddress()}><Search />주소 검색</button></div>
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="기본 주소" autoComplete="street-address" aria-label="기본 주소" />
            <input value={form.addressDetail} onChange={(e) => setForm({ ...form, addressDetail: e.target.value })} placeholder="상세 주소 (동·호수)" aria-label="상세 주소" />
            {note ? <small className="error">{note}</small> : null}
          </label>
          <Field label="연락처"><input value={form.phone} onChange={(e) => setForm({ ...form, phone: formatPhoneInput(e.target.value) })} inputMode="numeric" placeholder="010-0000-0000" autoComplete="tel" /></Field>
        </>}
        <Field label="입금자명"><input value={form.depositorName} onChange={(e) => setForm({ ...form, depositorName: e.target.value })} placeholder="홍길동" /></Field>
        <button type="submit">{stage === "FORM" ? "입금했어요" : "정보 수정"}</button>
        {error ? <p className="gb-error" role="alert">{error}</p> : null}
      </form> : order?.delivery ? <>
        <dl className="bb-ship">
          <div><dt>받는 곳</dt><dd>{order.delivery.name} · {maskPhone(order.delivery.phone)}<br />{order.delivery.address}</dd></div>
          {order.buyerReport ? <div><dt>입금자명</dt><dd>{order.buyerReport.depositorName}</dd></div> : null}
        </dl>
        {stage === "REPORTED" ? <div className="bb-actions"><button type="button" onClick={() => setEditing(true)}>정보 고치기</button></div> : null}
      </> : null}
    </div> : null}
  </article>;
}

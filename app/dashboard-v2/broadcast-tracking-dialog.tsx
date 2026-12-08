"use client";

import { useMemo, useRef, useState } from "react";
import readXlsxFile from "read-excel-file/browser";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { matchBroadcastTracking, setBroadcastTracking, type BroadcastTrackingMatch } from "./broadcast-tracking";
import { useDashboard } from "./provider";
import { createWorkbook } from "./workbook";
import type { Broadcast } from "./types";
import { CJ_TRACKING_HEADER, Modal } from "../group-buy/dialogs-v2";
import { COURIERS, detectTrackingColumns, trackingRowsFrom, type TrackingColumns } from "../group-buy/model";
import { downloadBytes } from "../group-buy/ui";

// 방송 송장 엑셀 올리기(/test). 공구 송장 엑셀 창과 같은 방식: 택배사 송장 엑셀의 받는 분 이름·전화번호로 송장 대기 주문과 맞춘다.

type Sheet = { fileName: string; rows: string[][]; headerRow: number; columns: TrackingColumns };

export function BroadcastTrackingImport({ broadcast, close }: { broadcast: Broadcast; close: () => void }) {
  const { commit } = useDashboard();
  const inputRef = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [defaultCourier, setDefaultCourier] = useState<string>(COURIERS[0]);
  const [manual, setManual] = useState<Record<number, string>>({});
  const [error, setError] = useState("");
  const printed = broadcast.orders.filter((order) => order.status === "COMPLETED" && order.delivery);
  const waiting = printed.filter((order) => !order.trackingNo);
  const byId = new Map(printed.map((order) => [order.id, order]));
  const matches: BroadcastTrackingMatch[] = useMemo(() => sheet ? matchBroadcastTracking(broadcast, trackingRowsFrom(sheet.rows, sheet.headerRow, sheet.columns, defaultCourier)) : [], [sheet, broadcast, defaultCourier]);
  const assignments = matches.map((match) => ({ match, orderId: manual[match.row] ?? (match.candidates.length === 1 ? match.candidates[0] : "") })).filter((item) => item.orderId);
  const duplicate = new Set(assignments.map((item) => item.orderId).filter((id, index, all) => all.indexOf(id) !== index));
  const needs = matches.filter((match) => match.candidates.length !== 1);

  async function read(file: File) {
    setError(""); setManual({});
    try {
      const sheets = await readXlsxFile(file);
      const data = (sheets[0]?.data ?? []).map((row) => row.map((cell) => cell == null ? "" : cell instanceof Date ? cell.toISOString() : String(cell)));
      const detected = detectTrackingColumns(data);
      setSheet({ fileName: file.name, rows: data, headerRow: detected?.headerRow ?? 0, columns: detected?.columns ?? { name: 0, phone: 1, trackingNo: 2, courier: null } });
      if (!detected) setError("받는 분·전화번호·송장번호 칸을 찾지 못했어요. 칸 이름을 확인해 주세요.");
    } catch { setError("엑셀 파일을 읽지 못했어요. .xlsx 파일인지 확인해 주세요."); }
    finally { if (inputRef.current) inputRef.current.value = ""; }
  }

  /** 테스트용: 이 방송의 송장 대기 주문으로 CJ대한통운 양식 송장 엑셀을 만든다. 마지막 줄은 일부러 연결 안 되는 행. */
  function sampleFile() {
    if (!waiting.length) { setError("송장 대기 주문이 없어요. 먼저 출력 대기 엑셀을 출력하세요."); return; }
    const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const serial = Math.floor(Date.now() / 1000) % 10000;
    const row = (index: number, name: string, phone: string, address: string, item: string) => {
      const no = `6932-${String(serial).padStart(4, "0")}-${String(1000 + index * 11).padStart(4, "0")}`;
      return [String(index + 1), "", "0", String(index + 1), "일반", "출력확정", day, no, "테스트점소", "언클로젯", "010-0000-0000", "신용", "극소", "1", "1", "2500", "0", "2500", "", "", name, phone, "", address, "", item, "", "", "", ...Array(10).fill(""), "제공"];
    };
    const rows = waiting.map((order, index) => row(index, order.delivery!.name, index === 1 ? order.delivery!.phone.replace(/\D/g, "") : order.delivery!.phone, order.delivery!.address, order.instagramId));
    rows.push(row(rows.length, "없는고객", "010-0000-1234", "테스트 주소", "연결 안 되는 행"));
    downloadBytes(createWorkbook([{ name: "Sheet1", rows: [CJ_TRACKING_HEADER, ...rows] }]), `샘플-CJ송장-${rows.length}행.xlsx`);
  }

  function confirm() {
    if (duplicate.size) { setError("한 주문에 송장 2개가 연결돼 있어요. 연결을 다시 골라 주세요."); return; }
    if (commit((state) => setBroadcastTracking(state, broadcast.id, assignments.map(({ match, orderId }) => ({ orderId, courier: match.courier, trackingNo: match.trackingNo }))), `송장 ${assignments.length}건을 등록했어요. 발송 완료로 바뀌고 주문자 화면에 배송 조회가 보여요.`)) close();
  }

  const label = (id: string) => { const order = byId.get(id); return order ? `@${order.instagramId} · ${order.delivery!.name} ${order.delivery!.phone.slice(-4)}${order.trackingNo ? " (송장 있음)" : ""}` : id; };

  return <Modal title="송장 엑셀 올리기" description={<>택배사 송장 엑셀을 올리면 받는 분 이름·전화번호로 이 방송의 송장 대기 주문 <b>{waiting.length}건</b>과 맞춰요.</>} onClose={close} wide
    footer={<>
      <span className="gbx-modal-total">{sheet ? <>등록 예정 <b>{assignments.length}건</b>{needs.length ? ` · 확인 필요 ${needs.length}건` : ""}</> : ""}</span>
      <button type="button" className="gbx-btn ghost" onClick={close}>닫기</button>
      <button type="button" className="gbx-btn primary" disabled={!assignments.length} onClick={confirm}>송장 {assignments.length}건 등록</button>
    </>}>
    <input ref={inputRef} type="file" className="sr-only" accept=".xlsx" onChange={(e) => { const file = e.target.files?.[0]; if (file) void read(file); }} />
    {!sheet ? <>
      <button type="button" className="gbx-drop" onClick={() => inputRef.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file) void read(file); }}>
        <FileSpreadsheet /><strong>송장 엑셀(.xlsx)을 끌어다 놓거나 눌러서 고르세요</strong><small>받는분 · 전화번호 · 운송장번호 칸을 자동으로 찾아요</small>
      </button>
      <button type="button" className="gbx-link" onClick={sampleFile}><Download />테스트용 샘플 송장 엑셀 만들기</button>
    </> : <>
      <div className="gbx-file"><FileSpreadsheet /><strong>{sheet.fileName}</strong><span>{matches.length}행</span><button type="button" className="gbx-btn sm" onClick={() => inputRef.current?.click()}><Upload />다른 파일</button></div>
      <label className="gbx-help">기본 택배사 <select value={defaultCourier} onChange={(e) => setDefaultCourier(e.target.value)}>{COURIERS.map((item) => <option key={item}>{item}</option>)}</select></label>
      <ul className="gbx-matches">{matches.map((match) => {
        const chosen = manual[match.row] ?? (match.candidates.length === 1 ? match.candidates[0] : "");
        const options = match.candidates.length ? match.candidates : printed.map((order) => order.id);
        const kind = match.candidates.length === 1 ? "auto" : match.candidates.length ? "multi" : "none";
        return <li key={match.row} className={`gbx-match ${kind} ${duplicate.has(chosen) ? "dup" : ""}`}>
          <div><small>{match.row}행 · {kind === "auto" ? "자동 연결" : kind === "multi" ? `후보 ${match.candidates.length}건` : "연결할 주문 없음"}</small><strong>{match.name || "(이름 없음)"} · {match.phone}</strong><span className="gbx-mono">{match.courier} {match.trackingNo}</span></div>
          <select value={chosen} onChange={(e) => setManual({ ...manual, [match.row]: e.target.value })} aria-label={`${match.row}행 연결할 주문`}>
            <option value="">{kind === "auto" ? "연결 안 함" : "건너뛰기 (또는 직접 고르기)"}</option>
            {options.map((id) => <option key={id} value={id}>{label(id)}</option>)}
          </select>
        </li>;
      })}</ul>
      {!matches.length ? <p className="gbx-help">송장번호가 있는 행이 없어요.</p> : null}
    </>}
    {error ? <p className="gbx-error">{error}</p> : null}
  </Modal>;
}

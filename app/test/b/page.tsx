import type { Metadata } from "next";
import { BroadcastBuyerHome } from "@/app/dashboard-v2/buyer-home";

export const metadata: Metadata = { title: "방송 정산 확인 (테스트)", robots: { index: false, follow: false } };

// 방송 주문자 고정 링크(테스트). 아이디로 최근 1주일 내 주문을 한 화면에 모아 보여준다.
export default function LocalTestBroadcastBuyerHome() {
  return <BroadcastBuyerHome />;
}

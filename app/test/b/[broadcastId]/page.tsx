import type { Metadata } from "next";
import { BroadcastBuyerPage } from "@/app/dashboard-v2/buyer-page";

export const metadata: Metadata = { title: "방송 정산 확인 (테스트)", robots: { index: false, follow: false } };

// 방송 주문자 화면(테스트). /test 방송 내역과 같은 브라우저 저장소만 쓴다. proxy matcher 밖이라 관리자 로그인 없이 열린다.
export default async function LocalTestBroadcastBuyerPage({ params }: { params: Promise<{ broadcastId: string }> }) {
  return <BroadcastBuyerPage broadcastId={decodeURIComponent((await params).broadcastId)} />;
}

"use client";

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="site-shell">
      <div className="state-card error">
        <strong>節目表載入出錯</strong>
        <span>請重新載入；如持續出錯，資料可能正在更新。</span>
        <button className="today-button" onClick={reset}>重新載入</button>
      </div>
    </main>
  );
}

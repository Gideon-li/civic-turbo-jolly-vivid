import { definePlugin } from "nitro";
import { startCloseCapture } from "../../src/lib/research/prediction.server";
import { loadMarketView } from "../../src/lib/research/market-view.server";
import { loadMarketIntel } from "../../src/lib/research/market-intel.server";
import { loadTiming } from "../../src/lib/research/timing-view.server";
import { refreshContest } from "../../src/lib/research/contest-local.server";
import { hasLocalArchive } from "../../src/lib/research/forecast-archive.server";
import { marketClock } from "../../src/lib/research/history-data";

export default definePlugin(() => {
  if (hasLocalArchive()) {
    // A long-period prediction must be stored after the previous calendar
    // month is complete and before trading opens in the new month.
    setInterval(() => {
      const {date, minutes} = marketClock();
      if (date.endsWith("-01") && minutes < 9 * 60)
        void refreshContest().catch(() => console.warn("[contest] 月初训练未完成。"));
    }, 30 * 60_000).unref();
  }
  startCloseCapture(async () => {
    // The timing scan also computes and stores the calibration run.
    const results = await Promise.allSettled([loadMarketView(), loadMarketIntel(), loadTiming()]);
    if (results.some(r => r.status === "rejected")) console.warn("[market] 部分数据无法归档。");
    await refreshContest();
  });
});

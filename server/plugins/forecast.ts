import { definePlugin } from "nitro";
import { startCloseCapture } from "../../src/lib/research/prediction.server";
import { loadMarketView } from "../../src/lib/research/market-view.server";
import { loadMarketIntel } from "../../src/lib/research/market-intel.server";
import { loadTiming } from "../../src/lib/research/timing-view.server";

export default definePlugin(() => {
  startCloseCapture(async () => {
    // The timing scan also computes and stores the calibration run.
    const results = await Promise.allSettled([loadMarketView(), loadMarketIntel(), loadTiming()]);
    if (results.some(r => r.status === "rejected")) console.warn("[market] 部分数据无法归档。");
  });
});

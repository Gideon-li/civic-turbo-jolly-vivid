import { definePlugin } from "nitro";
import { startCloseCapture } from "../../src/lib/research/prediction.server";
import { loadMarketView } from "../../src/lib/research/market-view.server";
import { loadMarketIntel } from "../../src/lib/research/market-intel.server";
import { loadCalibration } from "../../src/lib/research/calibration-view.server";

export default definePlugin(() => {
  startCloseCapture(async () => {
    const results = await Promise.allSettled([loadMarketView(), loadMarketIntel(), loadCalibration()]);
    if (results.some(r => r.status === "rejected")) console.warn("[market] 部分数据无法归档。");
  });
});

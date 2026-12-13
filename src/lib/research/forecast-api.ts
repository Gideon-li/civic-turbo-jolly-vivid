import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { UNIVERSE } from "./universe";
import { loadPrediction } from "./prediction.server";

const requestSchema = z.object({ symbol: z.string().refine((symbol) => UNIVERSE.some((s) => s.symbol === symbol), "请选择研究范围内的股票。") });

export const fetchForecast = createServerFn({ method: "POST" })
  .validator((input: unknown) => requestSchema.parse(input))
  .handler(async ({ data }) => {
    try {
      return { ok: true as const, ...await loadPrediction(data.symbol) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "历史数据暂不可用，请重试。" };
    }
  });

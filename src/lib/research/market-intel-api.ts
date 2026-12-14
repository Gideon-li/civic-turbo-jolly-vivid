import { createServerFn } from "@tanstack/react-start";
import { loadMarketIntel } from "./market-intel.server";

export const fetchMarketIntel = createServerFn({ method: "POST" })
  .handler(async () => loadMarketIntel());

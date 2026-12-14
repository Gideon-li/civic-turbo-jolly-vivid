import { createServerFn } from "@tanstack/react-start";
import { loadMarketView, marketJournal } from "./market-view.server";

export const fetchMarketView = createServerFn({ method: "POST" }).handler(() => loadMarketView());
export const fetchMarketJournal = createServerFn({ method: "POST" }).handler(() => marketJournal());

import type { Board } from "./types";

/** 新能源产业链（车/电/锂电/光伏/电控） */
const ENERGY = new Set([
  "300750", "002594", "601127", "300274", "601012", "300014", "300124", "01211", "02015",
]);

/** 静态两地对照名单，不代表当前港股通资格。 */
const CONNECT = new Set([
  "600036", "601318", "000333", "002594", "300750", "688981", "603259", "000063",
  "01211", "00981",
]);

export const MARKET_FILTERS = ["全部", "沪深", "沪市主板", "深市主板", "科创板", "创业板", "港股", "新能源"] as const;
export type MarketFilter = (typeof MARKET_FILTERS)[number];
export type StockFilterRow = { board: Board; code: string; name: string; industry: string };

export function marketLabel(board: Board) {
  if (board === "沪市") return "沪市主板";
  return board;
}

export function tagsOf(s: { board: Board; code: string }) {
  const tags: string[] = [marketLabel(s.board)];
  if (s.board !== "港股") tags.unshift("沪深");
  if (ENERGY.has(s.code)) tags.push("新能源");
  if (CONNECT.has(s.code)) tags.push("两地对照");
  return tags;
}

export function displayTags(s: { board: Board; code: string }) {
  return tagsOf(s).filter((t) => t !== "沪深");
}

export function matchesFilter(s: StockFilterRow, f: MarketFilter) {
  if (f === "全部") return true;
  return tagsOf(s).includes(f);
}

/** Board/theme, industry, and search are independent filters combined with AND. */
export function matchesStockFilters(s: StockFilterRow, market: MarketFilter, industry = "", keyword = "") {
  if (!matchesFilter(s, market) || (industry && s.industry !== industry)) return false;
  const needle = keyword.trim().toLocaleLowerCase();
  return !needle || [s.code, s.name, s.industry, ...tagsOf(s)].some((value) => value.toLocaleLowerCase().includes(needle));
}

export function stockIndustries(rows: readonly StockFilterRow[]) {
  return [...new Set(rows.map((s) => s.industry).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function tagTone(tag: string): "neutral" | "steel" | "warn" | "down" | "up" {
  if (tag === "科创板" || tag === "港股") return "steel";
  if (tag === "创业板" || tag === "新能源") return "warn";
  if (tag === "两地对照") return "down";
  return "neutral";
}

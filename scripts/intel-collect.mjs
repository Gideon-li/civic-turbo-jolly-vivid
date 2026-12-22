import { resolve } from "node:path";
import { collectPolicy } from "./intel-policy.mjs";
import { collectNews } from "./intel-news.mjs";
import { collectAnn } from "./intel-ann.mjs";

const root = resolve(".local/contest");
const backfill = process.argv.includes("--backfill");
const feeds = [collectPolicy, collectNews, collectAnn];
const results = await Promise.allSettled(feeds.map(fn => fn(root, { backfill })));
for (const [i, result] of results.entries()) {
  if (result.status === "rejected" || !result.value.events.length) {
    console.warn(feeds[i].name, "未获取有效情报，保留上次训练结果");
    process.exitCode = 1;
  } else {
    const { events, status } = result.value;
    console.log(feeds[i].name, events.length, status);
    if (i < 2 && status.length) process.exitCode = 1;
  }
}

// Keep complete series from a single provider. A later request for the
// same close may fill gaps, but must not drop coverage or replace history
// with a shorter intraday response. Never splice adjusted price series.
function valid(series, cut) {
  if (!series?.source || series.stale || !series.bars?.length ||
      !series.asOf || series.asOf > cut || series.asOf !== series.bars.at(-1).date) return false;
  return series.bars.every((bar, i, bars) =>
    bar.date && (!i || bar.date > bars[i - 1].date) &&
    [bar.open, bar.high, bar.low, bar.close, bar.volume].every(v => Number.isFinite(v) && v > 0));
}

export function dailyArchive(symbols, incoming, previous = {}) {
  const cut = incoming.sh000300?.asOf;
  if (!/^\d{4}-\d\d-\d\d$/.test(cut) || !valid(incoming.sh000300, cut) ||
      (previous.sh000300 && previous.sh000300.asOf !== cut))
    throw Error("沪深 300 收盘日期不一致");
  const days = {};
  for (const symbol of symbols) {
    const before = previous[symbol], next = incoming[symbol];
    const old = valid(before, cut) ? before : null;
    const fresh = valid(next, cut) ? next : null;
    if (!old && !fresh) continue;
    // For the same session prefer the first observation. A short series
    // can be completed by a longer history that still contains every date.
    let chosen = old ?? fresh;
    if (old && fresh) {
      if (fresh.asOf > old.asOf) chosen = fresh;
      else if (old.asOf === fresh.asOf && old.bars.length < 640 && fresh.bars.length > old.bars.length) {
        const dates = new Set(fresh.bars.map(b => b.date));
        if (old.bars.every(b => dates.has(b.date))) chosen = fresh;
      }
    }
    days[symbol] = chosen;
  }
  const missing = symbols.filter(s => days[s]?.asOf !== cut);
  if (symbols.slice(0, 3).some(s => missing.includes(s)) || missing.length > (symbols.length - 3) * .2)
    throw Error("缺少同日行情 " + missing.join(","));
  return { days, missing };
}

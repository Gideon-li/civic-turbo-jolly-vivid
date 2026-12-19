"""Rebuild and cross-check the A-share listing dates. Python 3.11+, Node 22.6+."""

import argparse
import datetime as dt
import gzip
import io
import json
from pathlib import Path
import subprocess
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".local/listings"
OUTPUT = ROOT / "src/lib/research/listings.json"
SSE = (
    "https://query.sse.com.cn/sseQuery/commonQuery.do?STOCK_TYPE={}"
    "&REG_PROVINCE=&CSRC_CODE=&STOCK_CODE=&sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L"
    "&COMPANY_STATUS=2,4,5,7,8&type=inParams&isPagination=true"
    "&pageHelp.cacheSize=1&pageHelp.beginPage=1&pageHelp.pageSize=2000&pageHelp.pageNo=1"
)
SZSE = "https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1"
IPO = (
    "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_APP_IPOAPPLY"
    "&columns=SECURITY_CODE,SECURITY_NAME,LISTING_DATE&pageSize=8000&pageNumber=1"
)
PROFILE = "https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code="


def download(key, url, referer, offline):
    path = CACHE / key
    if offline:
        raw = path.read_bytes()
    else:
        request = Request(url, headers={"Referer": referer, "User-Agent": "Mozilla/5.0"})
        with urlopen(request, timeout=30) as response:
            raw = response.read()
        CACHE.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
    return gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw


def exchange_rows(offline):
    for board in ("1", "8"):
        raw = download("ssetype" + board, SSE.format(board), "https://www.sse.com.cn/", offline)
        data = json.loads(raw)
        rows = data["result"]
        if not rows or len(rows) != int(data["pageHelp"]["total"]):
            raise ValueError(f"Incomplete SSE list, board {board}")
        for row in rows:
            if row["STOCK_TYPE"] != board:
                raise ValueError("Unexpected SSE board")
            yield "sh" + row["A_STOCK_CODE"], row["LIST_DATE"]

    raw = download("szse", SZSE, "https://www.szse.cn/", offline)
    with zipfile.ZipFile(io.BytesIO(raw)) as book:
        sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
    rows = iter(sheet.findall(".//{*}row"))
    columns = {c.findtext(".//{*}t"): c.get("r").rstrip("0123456789") for c in next(rows)}
    code, listed = columns["A股代码"], columns["A股上市日期"]
    for row in rows:
        cells = {c.get("r").rstrip("0123456789"): c.findtext(".//{*}t") for c in row}
        if cells.get(code):
            yield "sz" + cells[code], cells[listed]


def cross_check(symbols, dates, offline):
    ref = "https://quote.eastmoney.com/"
    ipo = json.loads(download("eastall", IPO, ref, offline))["result"]
    if len(ipo["data"]) != int(ipo["count"]):
        raise ValueError("Incomplete secondary list")
    secondary = {}
    for row in ipo["data"]:
        secondary.setdefault(row["SECURITY_CODE"], []).append(row["LISTING_DATE"])
    profiles = []
    for symbol in symbols:
        code = symbol[2:]
        entries = secondary.get(code, [])
        if not entries:
            profiles.append(symbol)
            raw = download("east" + code, PROFILE + symbol.upper(), ref, offline)
            entries = [r["LISTING_DATE"] for r in json.loads(raw)["fxxg"]
                       if r["SECUCODE"] == code + "." + symbol[:2].upper()]
        if len(entries) != 1 or not entries[0] or entries[0][:10] != dates[symbol]:
            raise ValueError(f"{symbol} exchange={dates[symbol]} secondary={entries}")
    print(f"Cross-check passed for {len(symbols)} stocks. F10 lookups: {profiles}")


def generate(offline):
    source = ('import {CALIBRATION_UNIVERSE as stocks} from "./src/lib/research/calibration-universe.ts";'
              'console.log(JSON.stringify(stocks.map(s=>s.symbol)))')
    symbols = json.loads(subprocess.check_output(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", source], cwd=ROOT))
    if not symbols or len(set(symbols)) != len(symbols):
        raise ValueError("Empty or duplicate stock universe")
    dates = {}
    for symbol, value in exchange_rows(offline):
        if symbol in symbols:
            if symbol in dates:
                raise ValueError(f"Duplicate exchange record: {symbol}")
            date = dt.date.fromisoformat(value)
            if date < dt.date(1990, 1, 1) or date > dt.date.today():
                raise ValueError(f"Invalid listing date for {symbol}: {date}")
            dates[symbol] = date.isoformat()
    if missing := set(symbols) - dates.keys():
        raise ValueError(f"No exchange record: {sorted(missing)}")
    cross_check(symbols, dates, offline)
    return {s: dict(listingDate=dates[s], listingTime="09:30",
                    city="上海" if s.startswith("sh") else "深圳", timeEstimated=True)
            for s in sorted(symbols)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Read local source snapshots only")
    parser.add_argument("--write", action="store_true", help="Update listings.json after verification")
    args = parser.parse_args()
    result = generate(args.offline)
    if args.write:
        OUTPUT.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    elif json.loads(OUTPUT.read_text(encoding="utf-8")) != result:
        raise SystemExit("Committed listing metadata differs from the verified result.")

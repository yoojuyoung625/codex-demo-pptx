from __future__ import annotations

import json
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from naver_api import NaverClient
from storage import make_store


settings = dict(os.environ)
required = ["NAVER_AD_API_KEY", "NAVER_AD_SECRET_KEY", "NAVER_AD_CUSTOMER_ID", "NAVER_API_HUB_CLIENT_ID", "NAVER_API_HUB_CLIENT_SECRET", "SUPABASE_URL"]
missing = [key for key in required if not settings.get(key)]
if not (settings.get("SUPABASE_SECRET_KEY") or settings.get("SUPABASE_SERVICE_ROLE_KEY")):
    missing.append("SUPABASE_SECRET_KEY 또는 SUPABASE_SERVICE_ROLE_KEY")
if missing:
    raise SystemExit(f"Required secrets missing: {', '.join(missing)}")

kst = timezone(timedelta(hours=9))
target_date = datetime.now(kst).date() - timedelta(days=1)
target = target_date.isoformat()
keywords = json.loads((ROOT / "config" / "keywords.json").read_text(encoding="utf-8"))
store = make_store(settings)
all_keywords = set(keywords["brand"] + keywords["nonbrand"])
final_by_date: dict[str, set[str]] = {}
for record in store.records():
    if record.get("status") == "FINAL" and record.get("date"):
        final_by_date.setdefault(record["date"], set()).add(record["keyword"])
# 최근 31일을 다시 훑어 완료된 날짜는 건너뛰고, 과거의 부분 실패도 빠짐없이 재시도합니다.
automation_start = date.fromisoformat(settings.get("COLLECTION_START_DATE", "2026-09-01"))
start_date = max(automation_start, target_date - timedelta(days=30))

class DailyClient(NaverClient):
    def datalab(self, keywords, start, end):
        data = super().datalab(keywords, start, end)
        self.unavailable = set()
        day = date.fromisoformat(end)
        if day >= target_date:
            return data
        before = (day - timedelta(days=1)).isoformat()
        after = (day + timedelta(days=1)).isoformat()
        for keyword in keywords:
            rows = data.get(keyword, [])
            if any(r.get("period") == end for r in rows):
                continue
            # Recheck one keyword in a wider window. Never combine ratios from separate requests.
            extra = super().datalab([keyword], start, after).get(keyword, [])
            valid = {r["period"] for r in extra if r.get("period") and r.get("ratio") is not None}
            if end in valid:
                data[keyword] = [r for r in extra if start <= r["period"] <= end]
            elif (any(r.get("period") == before and r.get("ratio") is not None for r in rows)
                  and {before, after} <= valid and not any(r.get("period") == end for r in extra)):
                self.unavailable.add(keyword)
        return data


client = DailyClient(settings)
unavailable = []
any_failed = False
jobs = []
dates = [target_date] + [start_date + timedelta(days=i) for i in range((target_date - start_date).days)]
for current in dates:
    day = current.isoformat()
    final = final_by_date.get(day, set())
    targets = all_keywords - final
    if not targets:
        continue

    started = datetime.now(timezone.utc).isoformat()
    try:
        rows = client.collect_day(day, keywords, targets)
    except Exception as exc:
        any_failed = True
        print(json.dumps({"targetDate": day, "status": "FAILED", "errorType": type(exc).__name__, "httpStatus": getattr(getattr(exc, "response", None), "status_code", None)}, ensure_ascii=False))
        continue
    if current < target_date:
        for row in rows:
            if row.get("status") == "FINAL":
                row["calculationMode"] = "BACKFILL_CURRENT_SNAPSHOT"
    # Only isolated, twice-confirmed gaps are pending. Actual errors still fail the run.
    pending = [r for r in rows if r["keyword"] in client.unavailable
               and r.get("error", "").startswith("DataLab ")]
    for row in pending:
        label = day + " · " + row["keyword"]
        unavailable.append(label)
        print("::warning::DataLab 지수 미제공 (앞뒤 일자 확인, 31일 조회 기간 내 재시도): " + label)
    rows = [r for r in rows if r not in pending]
    if not rows:
        continue
    store.upsert_records(rows)
    final_by_date.setdefault(day, set()).update(row["keyword"] for row in rows if row.get("status") == "FINAL")
    final_count = sum(row["status"] == "FINAL" for row in rows)
    failed_count = len(rows) - final_count
    job = {"id": f"{int(time.time() * 1000)}-github-actions", "targetDate": day, "startedAt": started, "finishedAt": datetime.now(timezone.utc).isoformat(),
           "status": "FINAL" if not failed_count else "PARTIAL", "requested": len(rows), "finalCount": final_count, "failedCount": failed_count}
    store.add_job(job)
    jobs.append(job)
    print(json.dumps(job, ensure_ascii=False))
    any_failed = any_failed or bool(failed_count)
    for row in rows:
        if row.get("status") != "FINAL":
            print(json.dumps({"targetDate": day, "keyword": row.get("keyword"), "error": row.get("error")}, ensure_ascii=False))
    time.sleep(2)

if unavailable and settings.get("GITHUB_STEP_SUMMARY"):
    with open(settings["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        print("### DataLab 지수 미제공 · 0으로 대체하지 않음", file=summary)
        for label in unavailable:
            print("- " + label, file=summary)
if not jobs and not unavailable and not any_failed:
    print(json.dumps({"status": "SKIPPED", "targetDate": target, "message": "전일까지 모두 확정됨"}, ensure_ascii=False))
if any_failed:
    raise SystemExit(1)

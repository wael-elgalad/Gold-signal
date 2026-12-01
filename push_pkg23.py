#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
دفع الباقتين الثانية والثالثة إلى فرع improvements في wael-elgalad/Gold-signal ثم إنشاء/تحديث PR موحد.

يُرفع (محلي → مستودع):
  gold-signal-package3/index.html       → index.html                (الملف الكامل: رقعة SYMBOL + تحسين 7)
  gold-signal-package3/run_backtest.js  → run_backtest.js           (v1.3.0: تحسينا 8 و9 + أعلام العزل)
  gold-signal-package3/CHANGELOG.md     → CHANGELOG.md
  gold-signal-package3/VERSION          → VERSION
  patches/*.patch (الثلاث)              → patches/…                 (مرجعية للتوثيق)

الاستخدام:
  GH_TOKEN=ghp_xxxx python3 push_pkg23.py [--repo owner/name]

ملاحظات:
  - التوكن من متغير البيئة GH_TOKEN فقط ولا يُطبع أبداً. الصلاحيات: Contents + Pull requests (كتابة).
  - آمن لإعادة التشغيل: كل ملف موجود يُحدَّث عبر sha، وPR مفتوح يُحدَّث عنوانه ونصه بدل إنشاء مكرر.
"""
import argparse
import base64
import json
import os
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.github.com"
BRANCH = "improvements"
BASE = "main"
PR_TITLE = "الباقتان 2+3: مخرجات JSON وتحليلات الاستقرار + ثابت SYMBOL مركزي + بوابة تأكيد الزخم وفلتر التقلب والتعادل الآلي (v1.3.0)"

# (مسار محلي نسبةً لمجلد السكربت، مسار المستودع، رسالة الالتزام)
FILES = [
    ("gold-signal-package3/index.html", "index.html",
     "تحديث index.html: ثابت SYMBOL مركزي + بوابة تأكيد زخم الشراء الاتجاهي (التحسين 7)"),
    ("gold-signal-package3/run_backtest.js", "run_backtest.js",
     "ترقية run_backtest.js إلى v1.3.0: فلتر انفجار التقلب + تعادل 2×ATR + أعلام عزل الأثر"),
    ("gold-signal-package3/CHANGELOG.md", "CHANGELOG.md",
     "توثيق v1.3.0 في سجل التغييرات مع نتائج القياس قبل/بعد"),
    ("gold-signal-package3/VERSION", "VERSION",
     "رفع الإصدار إلى 1.3.0"),
    ("patches/index-central-SYMBOL.patch", "patches/index-central-SYMBOL.patch",
     "رقعة مرجعية: ثابت SYMBOL المركزي (تُطبَّق على index.html قبل رقعة التحسين 7)"),
    ("patches/index-trend-confirm.patch", "patches/index-trend-confirm.patch",
     "رقعة مرجعية: تحسين 7 — تأكيد الزخم (تُطبَّق بعد رقعة SYMBOL)"),
    ("patches/run_backtest-v1.3.0.patch", "patches/run_backtest-v1.3.0.patch",
     "رقعة مرجعية: تحسينا 8 و9 في العدّاء"),
]


def api(method, path, token, payload=None):
    req = urllib.request.Request(API + path, method=method)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req.add_header("Content-Type", "application/json; charset=utf-8")
    try:
        with urllib.request.urlopen(req, data=data, timeout=60) as r:
            body = r.read().decode("utf-8")
            return r.status, (json.loads(body) if body.strip() else {})
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(body)
        except ValueError:
            return e.code, {"message": body}


def fail(msg, hint=None):
    print("❌ " + msg)
    if hint:
        print("   " + hint)
    sys.exit(1)


def put_file(repo, token, repo_path, local_path, message):
    """رفع ملف عبر contents API — إنشاء أو تحديث. يعيد (الحالة، الرابط)."""
    content = base64.b64encode(pathlib.Path(local_path).read_bytes()).decode("ascii")
    status, resp = api("PUT", f"/repos/{repo}/contents/{repo_path}", token,
                       {"message": message, "content": content, "branch": BRANCH})
    if status in (200, 201):
        return "ok", resp.get("content", {}).get("html_url", repo_path)
    if status in (401, 403):
        fail(f"رفض GitHub رفع {repo_path} (HTTP {status}): " + str(resp.get("message")),
             "تأكد أن التوكن صالح وبصلاحيات Contents (كتابة) على هذا المستودع.")
    # 422 غالباً = الملف موجود — جلب sha ثم تحديث
    s2, r2 = api("GET", f"/repos/{repo}/contents/{repo_path}?ref={BRANCH}", token)
    if s2 == 200 and r2.get("sha"):
        s3, r3 = api("PUT", f"/repos/{repo}/contents/{repo_path}", token,
                     {"message": message + " (تحديث)", "content": content,
                      "branch": BRANCH, "sha": r2["sha"]})
        if s3 in (200, 201):
            return "updated", r3.get("content", {}).get("html_url", repo_path)
        fail(f"فشل تحديث {repo_path} (HTTP {s3}): " + str(r3.get("message")))
    fail(f"فشل رفع {repo_path} (HTTP {status}): " + str(resp.get("message")))


def main():
    here = pathlib.Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description="دفع الباقتين 2+3 وإنشاء PR موحد")
    ap.add_argument("--repo", default="wael-elgalad/Gold-signal")
    ap.add_argument("--pr-body", default=str(here / "PR_BODY.md"))
    args = ap.parse_args()

    token = os.environ.get("GH_TOKEN", "").strip()
    if not token:
        fail("متغير البيئة GH_TOKEN غير مضبوط.",
             "الاستخدام:  GH_TOKEN=ghp_xxxx python3 push_pkg23.py  (توكن بصلاحيات Contents + Pull requests)")
    repo = urllib.parse.quote(args.repo, safe="")

    body_path = pathlib.Path(args.pr_body)
    if not body_path.is_file():
        fail("ملف وصف الـ PR غير موجود: " + str(body_path))
    pr_body = body_path.read_text(encoding="utf-8")

    # التحقق من وجود كل الملفات قبل أي رفع
    for local, _, _ in FILES:
        if not (here / local).is_file():
            fail("ملف مطلوب غير موجود: " + str(here / local))

    # 1) رفع الملفات
    for local, remote, msg in FILES:
        kind, url = put_file(repo, token, remote, here / local, msg)
        print(("✅" if kind == "ok" else "♻️ "), remote, "←", url)

    # 2) إنشاء الـ PR أو تحديث الموجود
    status, resp = api("POST", f"/repos/{repo}/pulls", token,
                       {"title": PR_TITLE, "head": BRANCH, "base": BASE, "body": pr_body})
    if status in (200, 201):
        print("✅ أُنشئ الـ PR: " + resp.get("html_url", ""))
    elif status == 422 and "already exists" in str(resp.get("message", "")).lower():
        s2, r2 = api("GET", f"/repos/{repo}/pulls?head={args.repo}:{BRANCH}&base={BASE}&state=open", token)
        if s2 == 200 and isinstance(r2, list) and r2:
            num, url = r2[0]["number"], r2[0].get("html_url", "")
            s3, r3 = api("PATCH", f"/repos/{repo}/pulls/{num}", token,
                         {"title": PR_TITLE, "body": pr_body})
            if s3 in (200, 201):
                print("♻️ حُدّث الـ PR الموجود: " + url)
            else:
                print("ℹ️ يوجد PR مفتوح (تعذر تحديث نصه HTTP %d): %s" % (s3, url))
        else:
            print("ℹ️ يوجد PR مفتوح بالفعل (تعذر جلب رابطه).")
    elif status in (401, 403):
        fail(f"رفض GitHub إنشاء الـ PR (HTTP {status}): " + str(resp.get("message")),
             "تأكد أن التوكن يمنح صلاحية Pull requests (كتابة).")
    else:
        fail(f"فشل إنشاء الـ PR (HTTP {status}): " + str(resp.get("message")))

    print("🎉 اكتمل الدفع — الباقتان 2+3 جاهزتان للمراجعة والدمج على الفرع " + BRANCH + ".")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
دفع مكوّنات الباقة الثانية المتبقية إلى فرع improvements في wael-elgalad/Gold-signal:
  1) رفع الرقعة patches/index-central-SYMBOL.patch عبر contents API
  2) إنشاء Pull Request من improvements إلى main (النص من PR_BODY.md بجوار السكربت)

الاستخدام:
  GH_TOKEN=ghp_xxxx python3 push_pkg2.py [--patch مسار] [--pr-body مسار] [--repo owner/name]

ملاحظات:
  - التوكن يُقرأ من متغير البيئة GH_TOKEN فقط ولا يُطبع أبداً.
  - الصلاحيات المطلوبة: Contents (كتابة) + Pull requests (كتابة).
  - السكربت آمن لإعادة التشغيل: إن وُجدت الرقعة يُحدَّث محتواها، وإن وُجد PR مفتوح يُطبع رابطه.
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

COMMIT_MSG = "إضافة رقعة ثابت SYMBOL المركزي لـ index.html (تُحذف بعد التطبيق)"
PR_TITLE = "الباقة الثانية: مخرجات JSON وتحليلات استقرار للاختبار التاريخي + ثابت SYMBOL مركزي"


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
        with urllib.request.urlopen(req, data=data, timeout=30) as r:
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


def main():
    here = pathlib.Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description="دفع الرقعة وإنشاء PR للباقة الثانية")
    ap.add_argument("--patch", default=str(here / "patches" / "index-central-SYMBOL.patch"))
    ap.add_argument("--pr-body", default=str(here / "PR_BODY.md"))
    ap.add_argument("--repo", default="wael-elgalad/Gold-signal")
    args = ap.parse_args()

    token = os.environ.get("GH_TOKEN", "").strip()
    if not token:
        fail("متغير البيئة GH_TOKEN غير مضبوط.",
             "الاستخدام:  GH_TOKEN=ghp_xxxx python3 push_pkg2.py  (توكن بصلاحيات Contents + Pull requests)")
    repo = urllib.parse.quote(args.repo, safe="")

    patch_path = pathlib.Path(args.patch)
    body_path = pathlib.Path(args.pr_body)
    if not patch_path.is_file():
        fail("ملف الرقعة غير موجود: " + str(patch_path))
    if not body_path.is_file():
        fail("ملف وصف الـ PR غير موجود: " + str(body_path))
    patch_b64 = base64.b64encode(patch_path.read_bytes()).decode("ascii")
    pr_body = body_path.read_text(encoding="utf-8")

    # 1) رفع الرقعة عبر contents API (create أو update عند وجودها)
    remote_path = "patches/index-central-SYMBOL.patch"
    status, resp = api("PUT", f"/repos/{repo}/contents/{remote_path}", token, {
        "message": COMMIT_MSG,
        "content": patch_b64,
        "branch": BRANCH,
    })
    if status in (200, 201):
        print("✅ رُفعت الرقعة: " + resp.get("content", {}).get("html_url", remote_path))
    elif status == 422 and "sha" in str(resp.get("message", "")).lower():
        s2, r2 = api("GET", f"/repos/{repo}/contents/{remote_path}?ref={BRANCH}", token)
        if s2 == 200 and r2.get("sha"):
            s3, r3 = api("PUT", f"/repos/{repo}/contents/{remote_path}", token, {
                "message": COMMIT_MSG + " (تحديث)",
                "content": patch_b64,
                "branch": BRANCH,
                "sha": r2["sha"],
            })
            if s3 in (200, 201):
                print("✅ حُدّثت الرقعة الموجودة: " + r3.get("content", {}).get("html_url", remote_path))
            else:
                fail(f"فشل تحديث الرقعة (HTTP {s3}): " + str(r3.get("message")))
        else:
            fail(f"تعذر جلب sha للرقعة الموجودة (HTTP {s2}): " + str(r2.get("message")))
    elif status in (401, 403):
        fail(f"رفض GitHub الطلب (HTTP {status}): " + str(resp.get("message")),
             "تأكد أن التوكن صالح وبصلاحيات Contents (كتابة) على هذا المستودع.")
    else:
        fail(f"فشل رفع الرقعة (HTTP {status}): " + str(resp.get("message")))

    # 2) إنشاء PR — أو طباعة رابط PR الموجود
    status, resp = api("POST", f"/repos/{repo}/pulls", token, {
        "title": PR_TITLE,
        "head": BRANCH,
        "base": BASE,
        "body": pr_body,
    })
    if status in (200, 201):
        print("✅ أُنشئ الـ PR: " + resp.get("html_url", ""))
    elif status == 422 and "already exists" in str(resp.get("message", "")).lower():
        s2, r2 = api("GET", f"/repos/{repo}/pulls?head={args.repo}:{BRANCH}&base={BASE}&state=open", token)
        if s2 == 200 and isinstance(r2, list) and r2:
            print("ℹ️ يوجد PR مفتوح بالفعل: " + r2[0].get("html_url", ""))
        else:
            print("ℹ️ يوجد PR مفتوح بالفعل (تعذر جلب رابطه).")
    elif status in (401, 403):
        fail(f"رفض GitHub إنشاء الـ PR (HTTP {status}): " + str(resp.get("message")),
             "تأكد أن التوكن يمنح صلاحية Pull requests (كتابة).")
    else:
        fail(f"فشل إنشاء الـ PR (HTTP {status}): " + str(resp.get("message")))

    print("🎉 اكتملت خطوتا الدفع — الباقة الثانية مكتملة على الفرع " + BRANCH + ".")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
# تجربة جدية: هل يضيف تعلم الآلة قيمة فوق بوابة القواعد؟
# نموذج: انحدار لوجستي متوسط التنظيم على خصائص حالة السوق، تقييم walk-forward متجدد
# مقارنات: الكل بلا تصفية | تصفية p>=حد | تحجيم بحسب p | إحصاء حالة بانكماش بايزي
import json, math
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

D = json.load(open("/home/z/my-project/scripts/dataset_year.json"))
D.sort(key=lambda x: x["entry_time"])
y = np.array([1 if x["r"] > 0 else 0 for x in D])
r = np.array([x["r"] for x in D])

SETUPS = sorted({x["setup"] for x in D})
REGIMES = sorted({x["regime"] for x in D})
STYLES = sorted({x["style"] for x in D})
GRADES = sorted({x["grade"] for x in D})

def feat(x):
    num = [x["hour"], x["score"], x["sl_atr"], x["rsi"], x["h1_adx"], x["h4_rsi"],
           x["h4_adx"], x.get("d1_adx") or 0.0, x["atr_pct"], x["bbw_pct"],
           x["ema21_dist"], x["long"]]
    oh = [1.0 if x["setup"] == s else 0.0 for s in SETUPS] \
       + [1.0 if x["regime"] == g else 0.0 for g in REGIMES] \
       + [1.0 if x["style"] == s else 0.0 for s in STYLES] \
       + [1.0 if x["grade"] == g else 0.0 for g in GRADES]
    return num + oh

X = np.array([feat(x) for x in D])

def metrics(mask, rr, label):
    n = int(mask.sum())
    if n == 0:
        print(f"{label:<38} لا صفقات"); return None
    sel = rr[mask]
    wins = (sel > 0).sum()
    gw = sel[sel > 0].sum(); gl = -sel[sel < 0].sum()
    pf = gw / gl if gl > 0 else float("inf")
    eq = np.cumsum(sel); dd = (np.maximum.accumulate(eq) - eq)
    print(f"{label:<38} n={n:>2} ربح={100*wins/n:5.1f}% ΣR={sel.sum():+6.2f} "
          f"متوسطR={sel.mean():+5.3f} PF={pf:4.2f} تراجعR={dd.max():.2f}")
    return sel.sum()

print(f"عينة: {len(D)} صفقة | رابحة {int(y.sum())} | معدل {100*y.mean():.1f}%")
print("─" * 100)
metrics(np.ones_like(y, bool), r, "الخط الأساسي (كل الصفقات)")

# ── walk-forward متجدد: تدرّب على الماضي وتنبأ بالحاضر ──
MIN_TRAIN = 25
ps = np.full(len(D), np.nan)
auc_pairs = []
for k in range(MIN_TRAIN, len(D)):
    sc = StandardScaler().fit(X[:k])
    clf = LogisticRegression(C=0.3, max_iter=2000, class_weight="balanced")
    clf.fit(sc.transform(X[:k]), y[:k])
    p = clf.predict_proba(sc.transform(X[k:k+1]))[0, 1]
    ps[k] = p
    auc_pairs.append((p, y[k]))

valid = ~np.isnan(ps)
print(f"تنبؤات walk-forward: {int(valid.sum())} (تدريب أولي {MIN_TRAIN} صفقة)")
pv, yv, rv = ps[valid], y[valid], r[valid]
# AUC يدوياً (عينة صغيرة)
pos = [p for p, yy in zip(pv, yv) if yy == 1]; neg = [p for p, yy in zip(pv, yv) if yy == 0]
if pos and neg:
    gt = sum(1 for a in pos for b in neg if a > b) + 0.5 * sum(1 for a in pos for b in neg if a == b)
    print(f"AUC خارج العينة: {gt / (len(pos)*len(neg)):.3f}")
for th in (0.45, 0.5, 0.55):
    metrics(pv >= th, rv, f"تصفية p>={th}")
# تحجيم بحسب الاحتمال: 0.5x..1.5x بدلالة p حول 0.6
mult = np.clip(pv / 0.6, 0.5, 1.5)
print(f"تحجيم بحسب p (0.5x–1.5x): ΣR مرجّح={float((rv*mult).sum()):+.2f} مقابل {rv.sum():+.2f} بلا تحجيم")

# ── إحصاء حالة السوق بانكماش بايزي (بديل قوي للعينات الصغيرة) ──
print("─" * 100)
print("إحصاء الحالة (النظام × الاتجاه) بانكماش بايزي نحو الوسط — أوزان (w-1)/(w+n0) بقوة n0=8:")
key = lambda x: f"{x['regime']}|{'شراء' if x['long'] else 'بيع'}"
buckets = {}
for x, yi, ri in zip(D, y, r):
    buckets.setdefault(key(x), []).append((yi, ri))
prior_mean = float(y.mean())
for b, lst in sorted(buckets.items(), key=lambda kv: -len(kv[1])):
    wins = sum(v[0] for v in lst); n = len(lst)
    shrunk = (wins + prior_mean * 8) / (n + 8)
    sr = sum(v[1] for v in lst)
    print(f"  {b:<24} n={n:>2} ربح={100*wins/n:5.1f}% منكمش={100*shrunk:5.1f}% ΣR={sr:+5.2f}")

json.dump({"n": len(D), "min_train": MIN_TRAIN, "auc": None},
          open("/home/z/my-project/scripts/ml_eval_summary.json", "w"))

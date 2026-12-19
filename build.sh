#!/bin/bash
# ============================================================
# TRADEMASTER PRO — build script
# Assembles the single-file app (trademaster-pro.html) from the
# modular sources in src/ and syntax-checks the inline JS.
# Usage:  bash build.sh     (run from the repo root)
# ============================================================
set -e
cd "$(dirname "$0")"
SRC=src
OUT=trademaster-pro.html
cat \
  "$SRC/01-head.html" \
  "$SRC/02-body.html" \
  "$SRC/03-core.js" \
  "$SRC/04-data.js" \
  "$SRC/05-chart-core.js" \
  "$SRC/05-chart-render.js" \
  "$SRC/06-indicators.js" \
  "$SRC/07-smc.js" \
  "$SRC/08-signals.js" \
  "$SRC/09-drawings.js" \
  "$SRC/10-script-engine.js" \
  "$SRC/10-script-ui.js" \
  "$SRC/11-backtest.js" \
  "$SRC/11-sigstats.js" \
  "$SRC/11-sigtest-ui.js" \
  "$SRC/11-tester-ui.js" \
  "$SRC/12-alerts.js" \
  "$SRC/12-push.js" \
  "$SRC/12-siglog-ui.js" \
  "$SRC/13-sidebar.js" \
  "$SRC/13-panels.js" \
  "$SRC/13-tabs.js" \
  "$SRC/14-ai.js" \
  "$SRC/15-app.js" \
  "$SRC/16-enhance.js" \
  "$SRC/99-tail.html" > "$OUT"
echo "OK bytes: $(wc -c < "$OUT")"
# extract inline JS and syntax-check it with node
sed -n '/\/\*JS-START\*\//,/\/\*JS-END\*\//p' "$OUT" | sed '1d;$d' > /tmp/tm-app.js
node --check /tmp/tm-app.js && echo "SYNTAX OK ($(wc -l < /tmp/tm-app.js) lines of JS)"

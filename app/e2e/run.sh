#!/bin/sh
# Runs Playwright. With xvfb-run available (Linux), on a virtual display: the WebGPU project
# needs a headed Chrome to composite WebGPU canvases into screenshots (see playwright.config.ts).
# Extra arguments go to `playwright test`.
if [ -z "$DISPLAY" ] && command -v xvfb-run >/dev/null 2>&1; then
  exec xvfb-run -a --server-args="-screen 0 1280x1024x24" npx playwright test "$@"
fi
exec npx playwright test "$@"

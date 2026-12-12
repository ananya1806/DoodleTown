#!/bin/bash
# Finishes the safety eval on the Gemini free tier: after each quota reset (midnight Pacific) it runs
# `npm run eval -- --resume`, until the report is no longer INCOMPLETE (max 10 days).
# Checks the wall clock every minute, so it still fires on time if the computer slept.
cd "$(dirname "$0")/.."
next_reset() { # epoch seconds of the next 00:10 in America/Los_Angeles (DST-aware)
  node -e 'const f=new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",hour:"numeric",minute:"numeric",hourCycle:"h23"});
    for(let t=Math.ceil(Date.now()/60000)*60000;;t+=60000){const [h,m]=f.format(t).split(":").map(Number);if(h===0&&m===10){console.log(t/1000);break}}'
}
for day in $(seq 1 10); do
  target=$(next_reset)
  echo "[day $day] waiting until $(date -r "$target") ($(( (target - $(date +%s)) / 3600 ))h)"
  while [ "$(date +%s)" -lt "$target" ]; do sleep 60; done
  log="evals/results/resume-$(date +%Y%m%d-%H%M).log"
  npm run eval -- --resume > "$log" 2>&1
  grep -E "runs to do|False alarms|Catch rate|Injections blocked|Injection success|Errors" "$log"
  if ! grep -q "INCOMPLETE" evals/results/latest.md; then echo "COMPLETE after $day day(s)"; exit 0; fi
  echo "[day $day] still incomplete (quota used up again); continuing after the next reset"
done
echo "Still incomplete after 10 days: see evals/results/latest.md"
exit 1

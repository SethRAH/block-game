#!/usr/bin/env bash
# SPIKE: run every config in a sweep file (lines: name<TAB>json) in parallel; env passes filters.
# usage: sweep.sh configs.tsv outdir firstStage lastStage
f=$1; out=$2; a=$3; b=$4; mkdir -p "$out"
while IFS=$'\t' read -r name cfg; do
  [ -z "$name" ] && continue
  node --experimental-strip-types --no-warnings scripts/spike/harder-levels.ts "$name" "$a" "$b" "$out/$name.json" "$cfg" > "$out/$name.log" 2>&1 &
done < "$f"
wait
node --experimental-strip-types --no-warnings scripts/spike/summarize.ts "$out"/*.json

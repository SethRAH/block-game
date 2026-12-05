# SPIKE: harder levels (101+) measurement harness. Do not merge.

Throwaway. Nothing in `src/` imports it; it does not touch level generation,
the prebuilt table or `LEVEL_GEN_VERSION`.

- `harder-levels.ts`: parameterised copy of `levels.ts` construction + solver
  (with a configurable state budget) + sim player that also counts swaps.
  Builds levels 101+ at given lever settings, filters on CALIBRATION sim seeds,
  then measures every band on FRESH seeds (100 half-focused, 100 greedy runs).
  Par for stars is picked from the sim spread and fed into the existing `starsFor`.
- `summarize.ts`: per-stage-position band table for one or more result JSONs.
- `sweep.sh`: run a TSV of `name<TAB>curve-json` configs in parallel.
- `baseline.ts`: today's shipped levels measured on the same bands.

Env knobs: `SOLVER=0` (sims are the solvability witness; the BFS is still run as a
side measurement), `TRUEMIN=1` (move window applies to min(solver, calibration
sims)), `PARFIT=1` (keep only levels where one par puts both sims in their star
bands on calibration), `MARGIN`, `CAL`, `SWAP_FRAC`, `SLOG_MED`, `SLOG_P90`,
`SWAP_P90`, `MAXC`, `BUDGET`, `POS`.

Final run:
    SOLVER=0 TRUEMIN=1 PARFIT=1 MARGIN=0.05 CAL=60 SWAP_FRAC=0.05 SLOG_MED=18 SLOG_P90=32 \
    SWAP_P90=2 MAXC=3000 BUDGET=6000 node --experimental-strip-types --no-warnings \
    scripts/spike/harder-levels.ts fin 21 36 out.json "$(cat cfg.json)"

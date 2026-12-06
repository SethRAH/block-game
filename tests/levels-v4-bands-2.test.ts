import { bandSuite } from './v4-band-suite.ts';

// Shard 1 of the v4 band tests (split so vitest runs them in parallel).
bandSuite(1);

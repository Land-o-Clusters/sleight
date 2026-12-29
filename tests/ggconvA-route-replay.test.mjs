// Direct runs exercise all four harnesses. The tier runner gives each its
// own worker slot, using the same assertions and child-process boundaries.
import { registerRouteReplays } from './helpers/ggconvA-route-replays.mjs';

registerRouteReplays();

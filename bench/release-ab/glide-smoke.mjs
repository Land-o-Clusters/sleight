#!/usr/bin/env node
// E5: one Glide attempt on every engine-path release slot. Live runs start in sleight-arch's shell.
import { main } from './v200/queue.mjs';
process.exitCode = await main(process.argv.slice(2), true);

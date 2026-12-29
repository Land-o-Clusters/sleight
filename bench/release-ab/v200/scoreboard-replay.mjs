// Reproduce the GX1 historical comparison using ordered E5 banks and the engine B rounds.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { measureTranscript, scoreboard } from './scoreboard.mjs';

const engineGroups = { 'race-safari': 'safari-haiku', 'race-firefox': 'firefox-haiku',
  'as3-safari': 'as3-safari', 'as3-firefox': 'as3-firefox' };
const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const key = row => JSON.stringify([row.kind, row.task]);
const metrics = (file, task) => existsSync(file) ? measureTranscript(read(file), { expectsPaymentClick: task === 'handoff' }) : undefined;
const median = values => {
  values.sort((a, b) => a - b);
  return values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2 : null;
};

function roundMeanMetrics(rows) {
  const rounds = rows.map(row => row.scoreboardMetrics).filter(Boolean);
  if (!rounds.length) return undefined;
  return Object.fromEntries(Object.keys(rounds[0]).map(field => [field, field === 'toolMs'
    ? rounds.flatMap(row => row.toolMs)
    : rounds.reduce((n, row) => n + row[field], 0) / rounds.length]));
}

function historicalScoreboard(engineBank, glideBanks) {
  const glide = new Map(), engine = new Map();
  for (const bank of glideBanks) for (const row of json(join(bank, 'summary.json')).rows) {
    if (row.skipped || row.excluded || typeof row.passed !== 'boolean') continue;
    glide.set(key(row), { ...row, round: 1, side: 'G', scoreboardMetrics: metrics(join(bank, row.id, 'transcript.jsonl'), row.task) });
  }
  for (const entry of readdirSync(engineBank, { withFileTypes: true })) {
    const { name } = entry;

    const match = /^(race-safari|race-firefox|as3-safari|as3-firefox)-B-r\d+(?:-(?:ab|ba))?$/.exec(name);
    if (!match || !entry.isDirectory() || !existsSync(join(engineBank, name, 'results.json'))) continue;
    for (const result of json(join(engineBank, name, 'results.json'))) {
      const task = result.task.name;
      const row = { kind: engineGroups[match[1]], task, round: 1, side: 'E',
        passed: result.outcome?.ok === true, seconds: result.agentSeconds, turns: result.run?.result?.num_turns,
        scoreboardMetrics: metrics(join(engineBank, name, task, 'events.jsonl'), task) };
      const rounds = engine.get(key(row)) ?? [];
      rounds.push(row);
      engine.set(key(row), rounds);
    }
  }
  const engineSlots = [...engine.values()].map(rounds => {
    const passed = rounds.filter(row => row.passed);
    return { ...rounds[0], passed: passed.length > 0,
      seconds: median(passed.map(row => row.seconds).filter(Number.isFinite)),
      turns: median(passed.map(row => row.turns).filter(Number.isFinite)), scoreboardMetrics: roundMeanMetrics(rounds) };
  });
  const rows = [...glide.values(), ...engineSlots];
  if (!glide.size || !engineSlots.length) throw Error('Both recorded cohorts are required');
  return scoreboard(rows, rows);
}

const [engineBank, ...glideBanks] = process.argv.slice(2);
if (!engineBank || !glideBanks.length)
  throw Error('Usage: node bench/release-ab/v200/scoreboard-replay.mjs ENGINE_BANK E5_BANK [LATER_E5_BANK ...]');
process.stdout.write(JSON.stringify(historicalScoreboard(engineBank, glideBanks), null, 2) + '\n');

// Test-only batch entry for the stage dump host (TN1). One host process runs many `--stage-dump` cases. Each case gets
// its own stdin (a fresh pipe on fd 0) and calls the production stageDump or perchDump, whose state is local.
// The two host globals those paths touch are cleared before each case. The entry mirrors the production flag checks
// verbatim, and building it asserts that they are unchanged. With SLEIGHT_TEST_BATCH=0, or on a source without the
// anchors, the unchanged host runs one process per case.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { batchChild, batchEnabled } from '../helpers/batch-child.mjs';
import { buildStageDumpHost } from './stage-dump-host.mjs';

const anchor = 'if arguments.first == "--stage-dump" {\n';
const flagCheck = 'guard flags.allSatisfy({ ["--reduce-motion", "--through-ring", "--legacy-perch"].contains($0) }), Set(flags).count == flags.count else { exit(64) }';
const legacy = 'perchDump(reduced: flags.contains("--reduce-motion"), seed: 1, callChecks: true); exit(0)';
const stage = 'stageDump(reduced: flags.contains("--reduce-motion"), throughRing: flags.contains("--through-ring")); exit(0)';
const ringReset = 'var ringOrbitCache: [[Double]: [RingValue]] = [:]';
const personReset = 'private var personSpentByWindow: [Int: Double] = [:]';

function entry(resets) {
  return String.raw`// TN1 test-only batch entry (tests/fixtures/stage-dump-batch.mjs). Never part of a shipped host.
if arguments == ["--test-stage-batch"] {
    let control = FileHandle(fileDescriptor: dup(0), closeOnDealloc: true)
    var pending = Data()
    func nextCase() -> Data? {
        while true {
            if let end = pending.firstIndex(of: 10) {
                let line = Data(pending.prefix(upTo: end)); pending.removeSubrange(...end); return line
            }
            let chunk = control.availableData
            if chunk.isEmpty { return nil }
            pending.append(chunk)
        }
    }
    while let line = nextCase() {
        guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let args = object["args"] as? [String], let input = object["input"] as? String,
              args.first == "--stage-dump" else { exit(64) }
        // A pipe, as a fresh process gets: reads return at most a pipe buffer, which the dump's 128 KiB guard expects.
        var ends: [Int32] = [0, 0]
        guard pipe(&ends) == 0, dup2(ends[0], 0) == 0 else { exit(74) }
        close(ends[0])
        let writeEnd = ends[1], bytes = Data(input.utf8)
        Thread {
            bytes.withUnsafeBytes { raw in
                var offset = 0
                while offset < raw.count {
                    let written = write(writeEnd, raw.baseAddress! + offset, raw.count - offset)
                    if written <= 0 { break }
                    offset += written
                }
            }
            close(writeEnd)
        }.start()
        ${resets}
        let flags = Array(args.dropFirst())
        ${flagCheck}
        if flags.contains("--legacy-perch") {
            guard !flags.contains("--through-ring") else { exit(64) }
            perchDump(reduced: flags.contains("--reduce-motion"), seed: 1, callChecks: true)
        } else {
            stageDump(reduced: flags.contains("--reduce-motion"), throughRing: flags.contains("--through-ring"))
        }
        fflush(stdout)
        FileHandle.standardOutput.write(Data("\u{1E}SLEIGHT-CASE-END\n".utf8))
        FileHandle.standardError.write(Data("\u{1E}SLEIGHT-CASE-END\n".utf8))
    }
    exit(0)
}
`;
}

// Writes the patched entry and its stage sibling under folder/batch-source. Returns null when the anchors are missing.
export function batchStageSource(folder, source) {
  const text = readFileSync(source, 'utf8');
  const at = text.indexOf(anchor);
  if (at < 0 || text.indexOf(anchor, at + 1) >= 0) return null;
  const block = text.slice(at, text.indexOf('\n}\n', at));
  for (const line of [flagCheck, legacy, stage]) if (!block.includes(line)) return null;
  const sibling = join(dirname(source), 'character-stage.swift');
  const stageText = existsSync(sibling) ? readFileSync(sibling, 'utf8') : '';
  const resets = [
    (stageText.includes(ringReset) || text.includes(ringReset)) && 'ringOrbitCache.removeAll()',
    text.includes(personReset) && 'personSpentByWindow.removeAll()',
  ].filter(Boolean).join('; ');
  const directory = join(folder, 'batch-source');
  mkdirSync(directory, { recursive: true });
  const patched = join(directory, 'consent-host.swift');
  writeFileSync(patched, text.slice(0, at) + entry(resets) + text.slice(at), { mode: 0o600 });
  if (existsSync(sibling)) copyFileSync(sibling, join(directory, 'character-stage.swift'));
  return patched;
}

// spawnSync-shaped `--stage-dump` runs: run(args, input, { timeout, maxBuffer }).
export function stageDumpRunner(folder, source) {
  const batched = batchEnabled() ? batchStageSource(folder, source) : null;
  assert.ok(!batchEnabled() || batched || process.env.CHRET4_BASELINE_SOURCE, 'stage dump batch anchors moved');
  let binary;
  const host = () => binary ??= buildStageDumpHost(folder, batched ?? source);
  const child = batchChild(host, { batch: !!batched });
  return {
    host,
    get launches() { return child.launches; },
    close: () => child.close(),
    run(args, input, options) {
      if (!batched) return child.run(args, input, options);
      return child.run(['--test-stage-batch'], JSON.stringify({ args, input }) + '\n', options, { args, input });
    },
  };
}

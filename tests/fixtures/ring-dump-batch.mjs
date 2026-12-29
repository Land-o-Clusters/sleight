// Test-only batch entry for the ring plan dump (TN2, after TN1's stage-dump-batch.mjs). One host process runs many
// `--ring-plan-dump` cases. Each case gets its own stdin (a fresh pipe on fd 0) and runs the production
// `--ring-plan-dump` block itself, copied verbatim with `arguments` bound to the case's args and its final exit(0)
// replaced by the case end. Every refusal in the block still exits, which ends the process as it would a fresh one.
// The one host global the ring planner fills (ringOrbitCache) is cleared before each case. With SLEIGHT_TEST_BATCH=0
// the unchanged host runs one process per case.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { batchChild, batchEnabled } from '../helpers/batch-child.mjs';

const anchor = 'if arguments.first == "--ring-plan-dump" {\n';
const ending = '\n    exit(0)\n}\n';
const cache = 'var ringOrbitCache: [[Double]: [RingValue]] = [:]';

function entry(block) {
  return String.raw`// TN2 test-only batch entry (tests/fixtures/ring-dump-batch.mjs). Never part of a shipped host.
if arguments == ["--test-ring-batch"] {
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
              args.first == "--ring-plan-dump" else { exit(64) }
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
        ringOrbitCache.removeAll()
        do {
            let arguments = args
${block}
        }
        fflush(stdout)
        FileHandle.standardOutput.write(Data("\u{1E}SLEIGHT-CASE-END\n".utf8))
        FileHandle.standardError.write(Data("\u{1E}SLEIGHT-CASE-END\n".utf8))
    }
    exit(0)
}
`;
}

// Writes the patched host and its stage sibling under folder/ring-batch-source. Returns null when the production block
// no longer has the shape this entry copies: one top-level block whose only exit(0) is its last line.
export function batchRingSource(folder, source) {
  const text = readFileSync(source, 'utf8');
  const at = text.indexOf(anchor);
  if (at < 0 || text.indexOf(anchor, at + 1) >= 0) return null;
  const end = text.indexOf(ending, at);
  if (end < 0) return null;
  const block = text.slice(at, end + ending.length);
  if (block.indexOf('\n}\n') !== block.length - 3 || block.split('exit(0)').length !== 2) return null;
  const sibling = join(dirname(source), 'character-stage.swift');
  const stageText = existsSync(sibling) ? readFileSync(sibling, 'utf8') : '';
  if (!stageText.includes(cache) && !text.includes(cache)) return null;
  const directory = join(folder, 'ring-batch-source');
  mkdirSync(directory, { recursive: true });
  const patched = join(directory, 'consent-host.swift');
  const copied = block.slice(0, end - at) + '\n}';
  writeFileSync(patched, text.slice(0, at) + entry(copied) + text.slice(at), { mode: 0o600 });
  if (existsSync(sibling)) copyFileSync(sibling, join(directory, 'character-stage.swift'));
  return patched;
}

// source(folder): the file to compile. child(binary): spawnSync-shaped `--ring-plan-dump` runs,
// run(args, input, { timeout, maxBuffer, env }), one host process for all of them.
export function ringDumpBatch(source) {
  const batched = batchEnabled();
  return {
    source(folder) {
      if (!batched) return source;
      const patched = batchRingSource(folder, source);
      assert.ok(patched, 'ring dump batch anchors moved');
      return patched;
    },
    child(binary) {
      const child = batchChild(binary, { batch: batched });
      return {
        get launches() { return child.launches; },
        close: () => child.close(),
        run(args, input, options) {
          if (!batched) return child.run(args, input, options);
          return child.run(['--test-ring-batch'], JSON.stringify({ args, input }) + '\n', options, { args, input });
        },
      };
    },
  };
}

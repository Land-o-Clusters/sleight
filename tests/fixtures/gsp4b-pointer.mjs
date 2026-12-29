// Real native drag planner and AX adapter, with JSON inventory and a recording sink.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../../plugins/sleight/lib/mac-driver/build.mjs';

const fixture = String.raw`
final class DragRecordingSink: DriverPointerSink, DriverPointerPrepared {
    var posts = 0, prepares = 0
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        prepares += 1; return self
    }
    func send(_ index: Int) throws { posts += 1 }
    func release(_ index: Int) throws {}
}
@main struct DragFixture {
    static func main() throws {
        while let line = readLine() {
            let input = try DriverJSON.decode(Data(line.utf8))
            dragBroken = input["broken"] as? String ?? ""
            var inventory = input["fixture"] as! DriverObject
            inventory["apps"] = [["pid": 321, "processStart": "fake-start"]]
            let core = DriverCore(fixture: inventory)
            let nonce = String(repeating: "a", count: 64)
            func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
                try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
                    "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
                    nonce: nonce, previous: id - 1)
            }
            let binding: DriverObject = ["windowId": "42", "processStart": "fake-start"]
            _ = try core.readTree(binding, request: request(1, "getAXState", binding))
            if input["missingNumberedParent"] as? Bool == true, let map = core.maps["42"] {
                core.maps["42"] = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root,
                    elements: map.elements.filter { $0.key != 1 })
            }
            var params = binding; params["readId"] = 1; params["args"] = input["args"]!
            let tree = (inventory["trees"] as! DriverObject)["42"] as! DriverObject
            func hit(_ node: DriverObject, path: String, parent: DriverObject?, point: CGPoint) -> DriverNode? {
                let f = node["frame"] as! DriverObject
                guard CGRect(x: f["x"] as! Double, y: f["y"] as! Double,
                    width: f["width"] as! Double, height: f["height"] as! Double).contains(point) else { return nil }
                var current = node
                if input["unreadableParent"] as? Bool == true, path == "42/0" { current["AXRole"] = ["axError": -25204] }
                if let parent = parent, input["missingParent"] as? Bool != true { current["AXParent"] = parent }
                for (i, child) in (node["children"] as? [DriverObject] ?? []).enumerated() {
                    if let found = hit(child, path: path + "/" + String(i), parent: current, point: point) { return found }
                }
                return DriverNode(fake: current, path: path)
            }
            let sink = DragRecordingSink()
            var output: DriverObject
            do {
                let action = try request(2, "drag", params)
                action.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
                let context = try DriverPointer.context(request: action, core: core,
                    geometry: DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 800, height: 600),
                        pixelWidth: 800 * (input["scale"] as? Double ?? 2),
                        pixelHeight: 600 * (input["scale"] as? Double ?? 2)), checkPerson: {}, hitTest: { point in
                        return hit(tree, path: "42", parent: nil, point: point)
                    })
                output = ["ok": true, "result": try DriverPointer.perform(method: "drag",
                    args: params["args"] as! [Any], context: context, sink: sink)]
            } catch let error as DriverPointerFault { output = ["ok": false, "error": error.json] }
            output["posts"] = sink.posts; output["prepares"] = sink.prepares
            print(String(decoding: try JSONSerialization.data(withJSONObject: output), as: UTF8.self))
        }
    }
}
`;

export function compileDragFixture(baselinePointer) {
  const binaries = new Map();
  const prepare = (broken = '') => {
    if (!binaries.has(broken)) binaries.set(broken, buildDragFixture(baselinePointer, broken));
    return binaries.get(broken);
  };
  return Object.assign(input => prepare(input.broken || '')(input), { prepare });
}
function buildDragFixture(baselinePointer, broken) {
  const dir = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gsp4b-')));
  const source = join(dir, 'DragFixture.swift'), binary = join(dir, 'drag-fixture');
  let body = macDriverSource();
  body = body.slice(0, body.lastIndexOf('\ndriverMain()'));
  if (baselinePointer) {
    const pointer = readFileSync(new URL('../../plugins/sleight/lib/mac-driver/native/DriverPointer.swift', import.meta.url), 'utf8');
    assert.ok(body.includes(pointer), 'exact current pointer source');
    body = body.replace(pointer, baselinePointer);
  }
  // Healthy runs compile production code unchanged, with only its main replaced.
  // The recording sink is the sole sink passed to perform; no host is launched.
  writeFileSync(source, body + '\nvar dragBroken = ""\n' + fixture);
  const result = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-parse-as-library',
    '-module-cache-path', join(dir, 'cache'), source, '-o', binary],
  { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return input => {
    const reply = spawnSync(binary, [], { input: JSON.stringify(input) + '\n', encoding: 'utf8',
      timeout: 5000, killSignal: 'SIGKILL' });
    assert.equal(reply.status, 0, reply.stderr || String(reply.error));
    return JSON.parse(reply.stdout);
  };
}

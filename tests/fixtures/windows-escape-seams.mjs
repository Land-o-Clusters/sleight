import { runInNewContext } from 'node:vm';
import { body, native } from './windows-review-seams.mjs';

// Execute the production reply and disposition bodies, with scalar C# syntax
// removed. No replacement stop decision, hook, HWND or input API runs here.
export function escapeReply(sources = {}) {
  const driver = sources['Driver.cs'] ?? native('Driver.cs');
  const inventory = sources['DriverInventory.cs'] ?? native('DriverInventory.cs');
  const map = (...pairs) => Object.defineProperties(Object.fromEntries(
    Array.from({ length: pairs.length / 2 }, (_, i) => pairs.slice(i * 2, i * 2 + 2))), {
    Remove: { value(key) { delete this[key]; } },
    ContainsKey: { value(key) { return Object.hasOwn(this, key); } },
  });
  class DriverFault extends Error {
    constructor(code, message = code) { super(message); this.Code = code; this.Message = message; }
  }
  let duringEncode;
  const context = { Json: { Map: map, Object: value => value }, DriverFault, DriverInput: { InputAttempted: false, Typed: 0 },
    DriverActionPlan: { Methods: { Contains: name => ['click', 'doubleClick', 'rightClick', 'setValue', 'typeText',
      'pressKey', 'paste', 'scroll', 'selectText', 'performSecondaryAction', 'drag'].includes(name) } },
    DriverOperationCounters: { Attach() {} }, DriverLifecycleRing: { Enabled: false },
    Encode(value) { if (duringEncode) { const action = duringEncode; duringEncode = undefined; action(); } return JSON.stringify(value); },
    InvalidOperationException: Error, ArgumentException: Error };
  function compile(source, signature, args) {
    const js = body(source, signature)
      .replace(/error as DriverFault/g, '(error instanceof DriverFault ? error : null)')
      .replace(/\b(?:var|bool|string|int) (\w+)\s*=/g, 'let $1 =')
      .replace(/Volatile.Read\(ref progress\.(\w+)\)/g, 'progress.$1')
      .replace(/\((?:string|int|bool)\)/g, '')
      .replace(/foreach \(string key in new\[\] \{([^}]+)\}\)/g, 'for (const key of [$1])')
      .replace(/new\[\] \{([^}]+)\}/g, '[$1]')
      .replace(/new DriverFault\(([^\n]+?)\) \{ Disposition = fields \}/g,
        'Object.assign(new DriverFault($1), { Disposition: fields })')
      .replace(/catch \(InvalidOperationException\) \{ \}\s*catch \(ArgumentException\) \{ \}\s*catch \(DriverFault e\) \{ if \(e.Code != "OUTPUT_LIMIT"\) throw; \}/,
        'catch (e) { if (e.Code && e.Code !== "OUTPUT_LIMIT") throw e; }');
    return runInNewContext(`(${args.join(',')}) => { ${js} }`, context);
  }
  context.DriverSession = {};
  context.DriverSession.Refusal = compile(inventory, 'internal static DriverFault Refusal(', ['code', 'reason', 'person = false', 'progress = null']);
  context.DriverSession.WireFault = compile(inventory, 'internal static DriverFault WireFault(', ['fault']);
  context.ErrorValue = compile(driver, 'internal static Dictionary<string, object> ErrorValue(', ['error']);
  const responseLine = compile(driver, 'internal static string ResponseLine(', ['response', 'job = null']);
  return {
    reply({ method = 'typeText', escaped = false, typed = 7, attempted = 1, code = 'PERSON_TOOK_OVER', turn = true, escapeOnEncode = false,
      result = { typed }, retirement = false, cleaned = false } = {}) {
      context.DriverInput.Typed = typed;
      context.DriverInput.InputAttempted = attempted !== 0;
      const fault = code == null ? null : context.DriverSession.Refusal(code, 'person-active', true);
      const response = map('protocol', 'sleight.windows-driver/1', 'nonce', 'a'.repeat(64), 'id', 1,
        'ok', fault == null);
      if (retirement) {
        // Driver.Entry's retirement envelope, including the cleanup and clipboard
        // warnings. These fields must survive ResponseLine byte for byte.
        response.ok = false;
        response.error = map('code', 'DEADLINE_EXCEEDED', 'message',
          'Driver deadline exceeded. Input may have landed; read again before repeating. Cleanup completed: ' +
          (cleaned ? 'True' : 'False') + '. Clipboard recovery after termination is unproved.', 'unhealthy', true);
      } else if (fault) response.error = context.ErrorValue(fault);
      else response.result = result;
      const job = { Request: { Method: method }, Turn: turn ? { Escaped: escaped } : null,
        Progress: { Units: typed, Attempted: attempted }, Counters: null };
      if (escapeOnEncode) duringEncode = () => { job.Turn.Escaped = true; };
      return JSON.parse(responseLine(response, job));
    },
  };
}

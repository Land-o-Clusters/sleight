#!/usr/bin/env python3
"""gcell1: extract the recorded multi-input cells for the cell-rule replay (tests/gcell1-cell-rule.test.mjs).

Reads Glide slot transcripts from the canary banks Fable's gstep1 study counted (gint33b, gint34, gabl1 A/B/C), finds
every js call with two or more input actions, and classifies its first refusal from the action ledger. For a cell
whose first refusal is relay-outcome-read, ambiguous-basis or READ_FIRST_REQUIRED, it keeps: the full tree the model
had been shown before the call (the shown record), the action that ran just before the refusal (the pending outcome),
the refused action, and the next full tree the model read after the call (the recorded next tree). A cell whose shown
record or next tree was printed only as a diff is counted and skipped. Output: JSON on stdout, a census on stderr.

Usage: python3 -I scripts/gcell1-extract-cells.py <canary dir> > tests/fixtures/gcell1-recorded-cells.json
"""
import json, os, re, sys

BANKS = ['gint33b-glide-r1', 'gint33b-glide-r2', 'gint33b-glide-r3', 'gint34-glide-r1', 'gint34-glide-r2',
         'gint34-glide-r3'] + [f'gabl1-{arm}-r{n}' for arm in 'ABC' for n in (1, 2, 3)]
INPUT = re.compile(r'\bapp\.(click|setValue|typeText|pressKey|fill|choose|fillBatch|doubleClick|rightClick|selectText|scroll)\(')
LEDGER = re.compile(r'^(\d+) (\w+)\((.*?)\)(?: → \d+)? (refused|stopped|sent-verified|sent-unverified|sent|unknown|not done)\b ?([A-Z_]+)?', re.M)
GROUPS = {'relay-outcome-read', 'ambiguous-basis', 'READ_FIRST_REQUIRED'}
# One input statement of the cell's code: await app.<method>(<args>); verbs count as one action, as the ledger does.
INPUT_STATEMENT = re.compile(r'await app\.((?:click|setValue|typeText|pressKey|fill|choose|fillBatch|doubleClick|rightClick|selectText|scroll)\((?:[^()]|\([^()]*\))*\))')
FINDER_HOME_LABEL = re.compile(r'(?m)^(\t+\d+ text )[^\n]+(?=\n\t+\d+ image Description: home$)')
TREES = {}


def tree_id(text):
    if text.startswith('Window: ') and ', App: Finder.' in text.split('\n', 1)[0]:
        text = FINDER_HOME_LABEL.sub(r'\g<1>Fixture User', text)
    for key, value in TREES.items():
        if value == text:
            return key
    key = f't{len(TREES)}'
    TREES[key] = text
    return key


def result_text(content):
    if isinstance(content, str):
        return content
    return '\n'.join(x.get('text', '') for x in content if isinstance(x, dict))


def full_tree(text):
    """The last complete tree printed in a result, or None when the result printed only a diff or nothing."""
    if 'lines changed since the last full tree' in text or 'no change since the last full tree' in text:
        return None
    start = text.rfind('\nWindow: ') + 1 if '\nWindow: ' in text else (0 if text.startswith('Window: ') else -1)
    if start < 0:
        return None
    lines = text[start:].split('\n')
    if len(lines) < 3 or not re.match(r'^0 (standard window|floating window|system window|dialog window|window|sheet|dialog)\b', lines[1]):
        return None
    out = [lines[0]]
    for line in lines[1:]:
        if re.match(r'^\t*\d+ ', line) or line.startswith('The focused UI element is '):
            out.append(line)
        else:
            break
    # Rows must be numbered 0..n with no gaps (a full tree, not a projection).
    numbers = [int(re.match(r'^\t*(\d+) ', l).group(1)) for l in out[1:] if re.match(r'^\t*\d+ ', l)]
    if numbers != list(range(len(numbers))):
        return None
    return '\n'.join(out)


def applied_diff(basis, text):
    """The tree a diff display shows: the shown tree with its '-' lines removed and its '+' lines (current numbers)
    inserted. None when the result has no diff or the diff does not apply cleanly."""
    marker = 'lines changed since the last full tree you saw for this window'
    if marker not in text or basis is None:
        return None
    header_at = text.rfind('\nWindow: ', 0, text.index(marker))
    header = text[header_at + 1:].split('\n', 1)[0] if header_at >= 0 else basis.split('\n', 1)[0]
    body = text[text.index(marker):].split('\n')[1:]
    removed, added = [], []
    for line in body:
        if line.startswith('- ') and not line.startswith('- The focused UI element is '):
            removed.append(line[2:])
        elif line.startswith('+ ') and re.match(r'^\t*\d+ ', line[2:]):
            m = re.match(r'^(\t*)(\d+) (.*)$', line[2:])
            added.append((int(m.group(2)), m.group(1) + m.group(3)))
        elif not line.startswith(('- ', '+ ')):
            break
    rows = [re.sub(r'^(\t*)\d+ ', r'\1', l) for l in basis.split('\n')[1:] if re.match(r'^\t*\d+ ', l)]
    for old in removed:
        if old not in rows:
            return None
        rows.remove(old)
    for number, line in sorted(added):
        if number > len(rows):
            return None
        rows.insert(number, line)
    out = [header] + [re.sub(r'^(\t*)', lambda m, n=n: m.group(1) + f'{n} ', l, count=1) for n, l in enumerate(rows)]
    focus = next((l[2:] for l in body if l.startswith('+ The focused UI element is ')), None)
    if focus:
        out.append(focus)
    return '\n'.join(out)


def refusal_class(text, index):
    """The first refusal's class: a step for TARGET_CHANGED / STALE_READ, else the code."""
    m = re.search(rf'action {index} \w+: ([A-Z_]+)(?: step=([a-z-]+))?([^\n]*)', text)
    if not m:
        return None, None
    code, step, rest = m.group(1), m.group(2), m.group(3)
    step = step or (re.search(r'step=([a-z-]+)', rest) or [None, None])[1]
    return code, step


def calls_of(path):
    rows = [json.loads(l) for l in open(path)]
    calls, results = [], {}
    for i, o in enumerate(rows):
        if o.get('type') == 'assistant':
            for c in o['message'].get('content', []):
                if c.get('type') == 'tool_use' and c['name'].endswith('__js'):
                    calls.append({'id': c['id'], 'line': i + 1, 'code': c['input'].get('code', '')})
        elif o.get('type') == 'user':
            for c in o['message'].get('content', []):
                if isinstance(c, dict) and c.get('type') == 'tool_result':
                    results[c['tool_use_id']] = result_text(c.get('content'))
    for call in calls:
        call['result'] = results.get(call['id'], '')
    return calls


def main(root):
    census = {'cells': 0, 'multi': 0, 'errors': 0, 'group': 0, 'noBasis': 0, 'noNext': 0, 'noLedger': 0}
    by_code = {}
    cells = []
    for bank in BANKS:
        bank_dir = os.path.join(root, bank)
        if not os.path.isdir(bank_dir):
            continue
        for slot in sorted(os.listdir(bank_dir)):
            path = os.path.join(bank_dir, slot, 'transcript.jsonl')
            if not slot.endswith('-G-r1') or not os.path.exists(path):
                continue
            calls = calls_of(path)
            for k, call in enumerate(calls):
                census['cells'] += 1
                inputs = INPUT.findall(call['code'])
                if len(inputs) < 2:
                    continue
                census['multi'] += 1
                ledger = LEDGER.findall(call['result'])
                refused = next((row for row in ledger if row[3] in ('refused', 'stopped', 'not done')), None)
                if not refused and not re.search(r'not done \(|refused|ERROR', call['result']):
                    continue
                census['errors'] += 1
                if not refused:
                    census['noLedger'] += 1
                    continue
                code, step = refusal_class(call['result'], refused[0])
                key = step if code in ('TARGET_CHANGED', 'STALE_READ') and step else code
                by_code[key] = by_code.get(key, 0) + 1
                if key not in GROUPS:
                    continue
                census['group'] += 1
                index = int(refused[0])
                prior = next((row for row in ledger if int(row[0]) == index - 1), None)
                basis = next((full_tree(c['result']) for c in reversed(calls[:k]) if full_tree(c['result'])), None)
                # The basis must be the last tree shown: a later diff display means the shown record is not that tree.
                last_display = next((c['result'] for c in reversed(calls[:k]) if 'Window: ' in c['result']), None)
                if basis is None or last_display is None or full_tree(last_display) != basis:
                    census['noBasis'] += 1
                    continue
                # The recorded next tree is the state at the stop: the call's own display (full, or a diff against
                # the shown tree), else the model's next full read.
                nxt = full_tree(call['result']) or applied_diff(basis, call['result']) or \
                    next((full_tree(c['result']) for c in calls[k + 1:k + 3] if full_tree(c['result'])), None)
                if nxt is None:
                    census['noNext'] += 1
                    continue
                # The ledger numbers only some rows, so find the refused statement by its method and arguments.
                statements = INPUT_STATEMENT.findall(call['code'])
                norm = lambda value: re.sub(r'[\s"\']', '', value)
                want = norm(f'{refused[1]}({refused[2]}' + (')' if refused[2] else ''))
                at = next((i for i, row in enumerate(statements) if norm(row).startswith(want)), None)
                if at is None:
                    census['noLedger'] += 1
                    continue
                index = at + 1
                cells.append({'source': f'{bank}/{slot} L{call["line"]}', 'class': key,
                              'prior': statements[index - 2] if index > 1 else None,
                              'priorDelivery': prior[3] if prior else None,
                              'refused': statements[index - 1], 'shown': tree_id(basis), 'next': tree_id(nxt)})
    census['byCode'] = by_code
    census['kept'] = len(cells)
    print(json.dumps(census, indent=1), file=sys.stderr)
    json.dump({'census': census, 'trees': TREES, 'cells': cells}, sys.stdout, indent=1, ensure_ascii=False)


if __name__ == '__main__':
    main(sys.argv[1])

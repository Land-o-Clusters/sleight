import { isLineTerminator } from '../lib/code-line-terminators.mjs';

// Preserve operators inside quotes as data and join quoted/escaped word parts.
// Substitutions execute even within double quotes, so check their bodies too.
export function lexShell(source, { platform, expansionOnly = false, extractHeredocs = true,
  stopAtParen = false, depth = 0, lookup = () => '', extendedRedirects = false } = {}) {
  const tokens = [], substitutions = [];
  const pending = [], heredocs = [];
  // This lexer only certifies a subset of shell grammar. Arithmetic, test and
  // let contexts cannot certify a heredoc. The caller scans their full source.
  let uncertain = depth > 12, unsafeLines = false;
  extractHeredocs &&= !uncertain;
  // expands: an unquoted character the shell may rewrite before the program sees the word (brace, glob, tilde, $).
  let text = '', active = false, quote = '', quoted = false, expands = false, awaitingHeredoc, parens = 0, i = 0;
  const flush = () => {
    if (active) {
      tokens.push(expands ? { text, expands } : { text });
      if (!expansionOnly && !awaitingHeredoc && text === 'let') { uncertain = true; extractHeredocs = false; }
      if (awaitingHeredoc) {
        pending.push(Object.assign(awaitingHeredoc, { delimiter: text, quoted }));
        awaitingHeredoc = undefined;
      }
    }
    text = ''; active = false; quoted = false; expands = false;
  };
  for (; i < source.length && depth <= 12; i++) {
    const c = source[i];
    // These bytes are not shell separators. Refuse structural ambiguity instead
    // of splitting an argument and accidentally certifying a headless flag.
    if (!quote && c !== '\n' && isLineTerminator(c)) unsafeLines = true;
    if (!expansionOnly && !quote && ['((', '[[', '$[', '$(('].some(start => source.startsWith(start, i))) {
      uncertain = true; extractHeredocs = false;
    }
    if (c === '\\' && quote !== "'" && platform !== 'win32') {
      const next = source[++i] ?? '';
      if (next !== '\n') {
        quoted = true;
        text += quote === '"' && !'$`"\\'.includes(next) ? '\\' + next : next;
        active = true;
      }
    } else if (quote !== "'" && (c === '`' || c === '$' && source[i + 1] === '(' ||
      !expansionOnly && !quote && '<>'.includes(c) && source[i + 1] === '(')) {
      const backtick = c === '`', process = '<>'.includes(c), start = i + (backtick ? 1 : 2);
      let j = start, parsed;
      if (backtick) {
        for (; j < source.length; j++) { if (source[j] === '\\') j++; else if (source[j] === '`') break; }
      } else {
        parsed = lexShell(source.slice(start), { platform, extractHeredocs, stopAtParen: true, depth: depth + 1, lookup, extendedRedirects });
        j += parsed.end;
        uncertain ||= parsed.uncertain;
      }
      if (j >= source.length) uncertain = true;
      if (awaitingHeredoc) uncertain = true; // Delimiter expansion is not certified.
      const body = source.slice(start, j);
      substitutions.push({ body, process, parsed: extendedRedirects ? parsed : undefined });
      // Resolving a literal availability lookup is only useful as a command
      // word. An echo argument containing that lookup remains ordinary data.
      text += !process && lookup(body, depth) || '$substitution'; active = true; expands = true; i = j;
    } else if (quote) {
      if (c === quote) quote = ''; else text += c;
    } else if (!expansionOnly && (c === "'" || c === '"')) { quote = c; quoted = true; active = true; }
    else if (!expansionOnly && c === '#' && !active) {
      const end = source.indexOf('\n', i);
      unsafeLines ||= /[\r\u2028\u2029]/.test(source.slice(i, end < 0 ? source.length : end));
      i = end < 0 ? source.length : end - 1;
    } else if (c === '\n' || ';&|()'.includes(c) || '{}'.includes(c) && !active && /^[\s;]?$/.test(source[i + 1] ?? '')) {
      flush();
      if (c === ')' && stopAtParen && parens === 0) break;
      if (c === '(') parens++;
      if (c === ')') parens--;
      const pair = c + source[i + 1];
      tokens.push({ op: ['&&', '||', '|&'].includes(pair) ? (i++, pair) : c === '\n' ? ';' : c, newline: c === '\n' });
      if (c === '\n' && pending.length) {
        let cursor = i + 1;
        for (const doc of pending.splice(0)) {
          const start = cursor;
          let bodyEnd = cursor;
          doc.matched = false;
          while (cursor < source.length) {
            const end = source.indexOf('\n', cursor), next = end < 0 ? source.length : end;
            const line = source.slice(cursor, next);
            const terminator = doc.redirect === '<<-' ? line.replace(/^\t+/, '') : line;
            if (terminator === doc.delimiter) { doc.matched = true; bodyEnd = cursor; cursor = end < 0 ? next : next + 1; break; }
            cursor = end < 0 ? next : next + 1;
            bodyEnd = cursor;
          }
          doc.body = source.slice(start, bodyEnd);
          heredocs.push(doc);
          // Bash joins backslash-newline before testing unquoted delimiters.
          // Leave that grammar and unsupported delimiter forms to whole scans.
          if (!doc.matched || !doc.quoted && doc.body.includes('\\\n')) uncertain = true;
        }
        i = cursor - 1;
      }
    } else if (!expansionOnly && '<>'.includes(c)) {
      // A redirection's operand is data, not the command being launched.
      const fd = !quoted && /^\d+$/.test(text) ? text : undefined;
      if (fd !== undefined) { text = ''; active = false; }
      flush();
      let op = c;
      if (source[i + 1] === c) op += source[++i];
      if (op === '<<' && ['-', '<'].includes(source[i + 1])) op += source[++i];
      else if (extendedRedirects && op === '>>' && source[i + 1] === '&') op += source[++i];
      else if (source[i + 1] === '&' || extendedRedirects && (c === '>' && source[i + 1] === '|' || c === '<' && source[i + 1] === '>')) op += source[++i];
      if (extendedRedirects && op.startsWith('>') && !op.endsWith('|') && ['!', '|'].includes(source[i + 1])) op += source[++i];
      const token = { redirect: op, fd };
      tokens.push(token);
      if (op === '<<' && source[i + 1] === '~') uncertain = true;
      if (extractHeredocs && /^<<-?$/.test(op)) { token.body = ''; awaitingHeredoc = token; }
    } else if (c === ' ' || c === '\t') flush();
    else { text += c; active = true; expands ||= '{}*?[]~$'.includes(c); }
  }
  flush();
  if (quote || awaitingHeredoc || pending.length) uncertain = true;
  return { tokens, substitutions, heredocs, uncertain, unsafeLines, end: i };
}

export function shellSegments(tokens) {
  const commands = [];
  let words = [], redirects = [], redirect, expanding = new Set();
  for (const token of [...tokens, { op: ';' }]) {
    if (token.op) {
      if (token.newline && !words.length && !redirects.length && ['|', '|&'].includes(commands.at(-1)?.after)) continue;
      commands.push({ words, redirects, after: token.op, expanding });
      words = []; redirects = []; redirect = undefined; expanding = new Set();
    } else if (token.redirect) { redirect = { ...token }; redirects.push(redirect); }
    else if (redirect) { redirect.target = token.text; redirect = undefined; }
    else { words.push(token.text); if (token.expands) expanding.add(token.text); }
  }
  return commands;
}

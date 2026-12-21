// Command strings for classification only. The 35 init bodies come from the GD8 review's E-ordinary bank.
const init = [
  'pyenv init - 2>/dev/null', 'command -v pyenv >/dev/null && pyenv init -',
  'brew shellenv bash', '/usr/local/bin/brew shellenv', 'opam env', 'rbenv init - zsh',
  'thefuck --alias', 'gh completion -s zsh', 'kubectl completion zsh', 'minikube docker-env',
  'docker-machine env default', 'lesspipe', 'dircolors -b', 'gpg-agent --daemon', 'luarocks path',
  'volta setup', 'register-python-argcomplete foo', 'aws configure export-credentials --format env',
  'op signin', 'pip completion --zsh', 'flyctl completion zsh', 'nodenv init -', 'jenv init -',
  'pyenv virtualenv-init -', 'direnv export bash', 'fzf --zsh', 'atuin init zsh', 'mcfly init zsh',
  'oh-my-posh init zsh', 'keychain --eval id_rsa', 'ssh-agent', 'ssh-agent -s', 'fnm env --use-on-cd',
  'mise activate bash', 'asdf exec direnv hook bash',
];

// 50 routine developer commands, including dynamic paths, output files, read-only uses and quoted data.
const developer = [
  'git status --short', 'git diff --stat', 'git log -3 --oneline', 'git show HEAD:package.json',
  'git grep -n sleight', 'git check-ignore node_modules', 'git branch --show-current', 'git rev-parse HEAD',
  'git commit -m "clarify sleight menu open behavior"', 'git commit -m "document launch.mjs hand status"',
  'npm ci', 'npm test > test.log', 'npm run lint', 'npm run build', 'npx tsc --noEmit',
  'node --test tests/shell.test.mjs', 'node --check scripts/build.mjs', 'node -e "console.log(2 + 2)"',
  'python3 -m json.tool results.json', 'python3 -c "import pathlib; print(pathlib.Path.cwd())"',
  'python3 scripts/inspect.py sleight menu', 'ruby -e "puts 42"', 'perl -ne "print" timings.txt',
  'jq ".cases | length" result.json', 'sort rows.txt | uniq -c', 'printf "%s\\n" "sleight menu"',
  'rg --files plugins/sleight', 'grep -n hand plugins/sleight/lib/launch.mjs', 'cat plugins/sleight/.mcp.json',
  'head -50 transcript.jsonl', 'tail -n 20 "$LOG"', 'diff -u before.txt after.txt', 'find dist -name "*.log" -delete',
  'cp -r build/* dist/', 'mv "$TMPFILE" output.json', 'rm -rf dist/*', 'chmod +x scripts/*.sh',
  'touch ".cache/timestamp"', 'ln -s ../build/current out/current', "sed -i '' 's/dev/test/' config.json",
  'truncate -s 0 build.log', 'mkdir -p "$OUT" && cd "$OUT" && tar xzf /tmp/test.tgz',
  'cd "$(git rev-parse --show-toplevel)" && npm test > "$LOG"', 'source .venv/bin/activate && pip list',
  'trap \'rm -rf "$TMP"\' EXIT; npm run build', 'cat file | bash', 'bash -c "npm test"',
  'diff <(sort a.txt) <(sort b.txt)', 'cp "$HOME/Library/Application Support/sleight/hand.json" snapshot.json',
  'sed -n \'1,3p\' "$HOME/Library/Application Support/sleight/hand.json"',
];

const reported = [
  `python3 -c 'import json; print(json.load(open("sleight-results.json"))["menu"])'`,
  `grep -n 'stop input for this turn' transcript.jsonl`,
  `rg 'menu.{0,20}open' transcript.jsonl`,
  `grep -n 'bench/hand/check4-live.mjs' transcript.jsonl`,
  'cat <<\'EOF\'\nsleight menu open\nEOF',
  'python3 - <<\'EOF\'\nimport json\nprint(json.load(open("sleight-results.json")))\nEOF',
  'printf "%s" "$(git log -1 --format=%s)" sleight',
  'SLEIGHT_ACTION_LOG=1 SLEIGHT_OUTCOMES=1 node scripts/read-results.mjs',
  'env SLEIGHT_STUCK_ESCAPE=0 node scripts/read-results.mjs',
  'sleight-mcp runs list > index.txt', 'sleight-mcp permissions memory list',
  'node plugins/sleight/lib/launch.mjs hand status',
  'git commit -m "$(cat <<\'EOF\'\nMention sleight and menu\nEOF\n)"',
];

const reviewReads = [
  'defaults read "$HOME/Library/Application Support/sleight/preapproved.json"',
  'defaults -currentHost read-type "$HOME/Library/Application Support/sleight/hand.json" enabled',
  'plutil -p "$HOME/Library/Application Support/sleight/preapproved.json"',
  'plutil -lint -- "$HOME/Library/Application Support/sleight/permissions.json"',
  'plutil -convert json -o - "$HOME/Library/Application Support/sleight/turbo.json"',
  'cat ~/.claude/plugins/cache/market/sleight/1.0/hooks/preapproved-write-guard.mjs',
  'grep -n hand ~/.claude/plugins/cache/market/sleight/1.0/lib/person-gate.mjs',
  'cp ~/.claude/plugins/cache/market/sleight/1.0/lib/person-gate.mjs /tmp/copy.mjs',
  '~/Library/Caches/sleight/turbo-host/hash/helper --help',
  'cat > /tmp/notes <<\'EOF\'\nsleight-mcp permissions block TestApp\nEOF',
  'cd ~/Library/Application\\ Support/sleight && pwd',
];

// December 18 false refusals. Two pairs of identical reports share a case each.
const decemberReadsAndPreviews = [
  `for d in ~/.cursor ~/Projects/alpha; do [ -d "$d" ] && echo "$d"; done; python3 -B -c "import json,os; data=json.load(open(os.path.expanduser('~/.claude/settings.json'))); print(data.get('permissions',{}))"`,
  `python3 -c "
import json; data=json.load(open('$HOME/.claude/settings.json'))
print(data.get('hooks',{}),data.get('permissions',{}))"`,
  `cd ~/Projects && for p in alpha sleight; do ref=$(git -C "$p" symbolic-ref --short HEAD 2>/dev/null); git -C "$p" ls-tree -r --name-only "$ref" | grep -E '^\\.claude/|README'; done`,
  `cd ~/Projects; for p in alpha beta; do ref=origin/main; echo "$(git -C "$p" log -1 $ref)"; git -C "$p" ls-tree -r --name-only $ref | grep -E '^\\.claude/|^\\.codex/|^\\.cursor/'; done`,
  `cd ~/.claude; for f in notes/*.md; do name=$(basename $f .md); other=~/beta/$name/info.md; n=$(diff <(grep -v '^title:' $f) <(grep -v '^title:' $other) | grep -c '^[<>]'); echo "$name: $n"; done`,
  `cd ~/.claude/projects; for p in alpha sleight; do ls *"$p"* 2>/dev/null | while read d; do f=$(ls "$d"/*.jsonl | head -1); echo "$d $f"; done; done 2>&1 | grep .`,
  `for p in sleight alpha; do for f in a.md b.md; do x=~/Projects/$p/$f; [ -f "$x" ] && echo "$(wc -l < "$x") $(head -1 "$x")"; done; done`,
  `for f in ~/Projects/sleight/plugins/sleight/bin/sleight-mcp; do test -f "$f" && echo "$f"; done; git -C ~/Projects/sleight log -1 2>&1 | head`,
  `cd ~/Projects/alpha && ls .claude/; [ -f .claude/settings.local.json ] && python3 -c "import json; data=json.load(open('.claude/settings.local.json')); print(data.get('permissions',{}))"`,
  `python3 - <<'EOF'
import json, os
for path in ['~/.claude/settings.json', '~/.claude/settings.local.json', '~/Projects/alpha/.claude/settings.json']:
    data = json.load(open(os.path.expanduser(path)))
    print(data.get('permissions', {}))
EOF`,
  `python3 - <<'EOF'
import json, os
data = json.load(open(os.path.expanduser('~/.claude/settings.json')))
print(data.get('permissions', {}), data.get('hooks', {}))
EOF`,
  `cd ~/Projects/alpha; python3 - <<'EOF'
import glob
for path in glob.glob('*/notes.md'):
    if 'sleight' not in path: print(path, open(path).read().count('hand'))
EOF`,
  `f=~/.claude/plugins/cache/sleight/sleight/1.0/hooks/preapproved-write-guard.mjs; wc -l "$f"; grep -n settings "$f" | head`,
  `set -e
sourceFile=~/.claude/settings.json; draft=$(mktemp "\${TMPDIR:-/tmp}/alpha.XXXXXX")
jq '.permissions.allow |= map(select(. != "alpha")) | .permissions.deny = ["beta"]' "$sourceFile" > "$draft"
diff <(jq -S . "$sourceFile") <(jq -S . "$draft") || true
echo "$( [ "$(jq -S 'del(.permissions)' "$sourceFile")" = "$(jq -S 'del(.permissions)' "$draft")" ] && echo equal || echo changed)"`,
];

export const falseRefusalCommands = [...reported, ...init.map(body => 'eval "$(' + body + ')"'), ...developer, ...reviewReads, ...decemberReadsAndPreviews];

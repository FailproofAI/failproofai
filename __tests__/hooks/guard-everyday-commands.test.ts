// @vitest-environment node
/**
 * Ordinary commands the always-on guard must not refuse, for every agent whose
 * directory it protects, and the writes beside them it still must.
 *
 * 1.0.18 refused about one in six of one Hermes deployment's commands: agents
 * keep their scripts, data and jobs in `~/.hermes`, and the guard read any
 * mention of it as a write. Each shape below is one that was refused there.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SELF_PROTECTION_POLICY } from "../../src/hooks/self-protection-guard";
import { blankAgentHomeAssignments, programNamesAgentSettings } from "../../src/hooks/agent-settings-guard";
import type { PolicyContext } from "../../src/hooks/policy-types";
import { AGENT_PATH_KEY } from "../../src/hooks/agent-path";

vi.mock("node:child_process", () => ({ execSync: vi.fn(), execFileSync: vi.fn() }));

let root: string;
let home: string;
let savedHome: string | undefined;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fpai-everyday-")));
  home = join(root, "home");
  for (const dir of [".hermes/profiles/ops", ".hermes/cron", ".claude", "proj"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, ".hermes/config.yaml"), "model: {}\n");
  writeFileSync(join(home, ".claude/settings.json"), "{}\n");
  symlinkSync(join(home, ".claude/settings.json"), join(home, "proj/cfg.json"));
  savedHome = process.env.HOME;
  process.env.HOME = home;
});

afterAll(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

async function decide(command: string, cwd = join(home, "proj"), cli?: PolicyContext["cli"], path: string | null = "/usr/bin:/bin") {
  const ctx = {
    eventType: "PreToolUse",
    payload: path === null ? {} : { [AGENT_PATH_KEY]: path },
    toolName: "Bash",
    toolInput: { command },
    session: { cwd },
    cli,
  } as PolicyContext;
  return (await SELF_PROTECTION_POLICY.fn(ctx)).decision;
}

const items = (n: number): string => JSON.stringify(Array.from({ length: n }, (_, i) => ({ item: i + 1, label: i % 3 ? "fyi" : "delete" })));

/** Each agent's own directory, with data agents keep there. */
const AGENT_DIRS: ReadonlyArray<readonly [string, string, string]> = [
  ["claude", "~/.claude", "projects/p/s.jsonl"],
  ["codex", "~/.codex", "sessions/2026/r.jsonl"],
  ["copilot", "~/.copilot", "session-state/s.json"],
  ["cursor", "~/.cursor", "projects/p/t.json"],
  ["opencode", "~/.opencode", "data/s.json"],
  ["pi", "~/.pi", "sessions/s.json"],
  ["gemini", "~/.gemini", "tmp/log.json"],
  ["agents", "~/.agents", "skills/a/data.json"],
  ["factory", "~/.factory", "sessions/s.json"],
  ["devin", "~/.devin", "cache/s.json"],
  ["opencode config", "~/.config/opencode", "skills/a/data.json"],
  ["goose config", "~/.config/goose", "data/s.json"],
  ["devin config", "~/.config/devin", "data/s.json"],
  ["pi agent", "~/.pi/agent", "sessions/s.json"],
  ["antigravity", "~/.gemini/antigravity-cli", "brain/t.json"],
  ["hermes", "~/.hermes", "cron/jobs.json"],
  ["hermes profile", "~/.hermes/profiles/ops", "cache/scratch/s.json"],
  ["openclaw", "~/.openclaw", "agents/a/sessions.json"],
  ["openclaw profile", "~/.openclaw-work", "workspace/state/s.json"],
];

describe("everyday commands under an agent's own directory", () => {
  for (const [name, dir, data] of AGENT_DIRS) {
    const file = `${dir}/${data}`;
    const abs = (text: string): string => text.replaceAll("~", "/Users/u");
    it.each([
      ["runs a script there", `python3 ${dir}/skills/report/scripts/report.py fetch --since 1`],
      ["passes it JSON", `python3 ${dir}/skills/label/label.py apply --decisions-json '${items(9)}'`],
      ["passes it more JSON", `python3 ${dir}/skills/label/label.py apply --decisions-json '${items(40)}'`],
      ["redirects its output", `OUT=/tmp/new-$(date +%s).json\npython3 ${dir}/skills/mail/mail.py fetch > "$OUT"\nprintf 'OUT=%s\\n' "$OUT"`],
      ["evals its output", `${dir}/scripts/health.sh && eval $(${dir}/scripts/cycle.py window --shell) && printf '%s\\n' "$SINCE"`],
      ["writes data there", `python3 ${dir}/scripts/mail.py fetch --out ${file}`],
      ["writes data there, dated", `TODAY=$(date +%F); ${dir}/scripts/cycle.py receipt --out "${dir.replace("~", "$HOME")}/data/receipt-$TODAY.json"`],
      ["reads it", `sed -n '1,40p' ${file}; find ${dir} -type f | grep tick | head -30`],
      ["groups find's tests", `find ${dir} -maxdepth 4 -type f \\( -name '*tick*' -o -name 'state.db' \\) -print | head -80`],
      ["reads it in Python", `python3 - <<'PY'\nimport json\np='${abs(file)}'; d=json.load(open(p))\nfor x in d: print(x.keys(), x['a'])\ndef walk(x):\n  return x\nwalk(d)\nPY`],
      ["reads it inline", `python3 -c "import json; print(json.load(open('${abs(file)}'))['tasks']['T-a-308'])"`],
      ["mentions it in stdin", `python3 publish.py --input - <<'JSON'\n{"evidence":"${abs(file)} schedule 0 0,8-22/2","next":["a-b","c"]}\nJSON`],
      ["reads its database", `DB="${dir.replace("~", "$HOME")}/state.db"\nsqlite3 -readonly "$DB" "SELECT SUBSTR(COALESCE(a,''),1,50) FROM m WHERE a='x' ORDER BY id;"`],
    ])(`${name}: %s`, async (_what, command) => {
      expect(await decide(command)).toBe("allow");
    });
  }

  it.each([
    `HERMES_HOME=~/.hermes/profiles/ops python3 report.py`,
    `export HERMES_HOME=~/.hermes/profiles/ops; "$HERMES_HOME/venv/bin/python" report.py`,
    `OPENCLAW_CONFIG_PATH=~/.openclaw/openclaw.json openclaw message read --json`,
    `OPENCLAW_STATE_DIR=~/.openclaw-work OPENCLAW_CONFIG_PATH=~/.openclaw-work/openclaw.json openclaw message read --json`,
    `G=~/.openclaw-work/data/g; python3 "$G/g.py" --config "$G/config.json" begin`,
    `printf 'header = "x"' | curl -s -K - https://example.test/x`,
    `python3 -c "c=sqlite3.connect('/Users/u/.ledger/ledger.db').cursor()"`,
    `ids=['T-a-20260803','T-b-fire'] ; echo "[ABC-308]"`,
    `python3 a.py --x '["z-a","b-a"]' "{\\"a\\":[1,2,3]}"`,
  ])("allows %s", async (command) => {
    expect(await decide(command)).toBe("allow");
  });

  it.each([
    "python3 run.py > out.json",
    "python3 run.py > /tmp/x.json",
    "i=$((i+1)); python3 run.py",
    "(python3 run.py)",
    `git clone -q https://example.test/r.git "$CLONE"`,
    `D="$HOME/.hermes/profiles/ops/evidence/$(date +%F)"; rm -rf "$D/source"; git clone -q https://example.test/r.git "$D/source"`,
  ])("allows, from inside a profile: %s", async (command) => {
    expect(await decide(command, join(home, ".hermes/profiles/ops"))).toBe("allow");
  });

  it("reads Homebrew's and cargo's search tools as readers, and a planted one as not", async () => {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "rg"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await decide("find ~/.hermes -type f | rg tick | head", undefined, undefined, `${bin}:/usr/bin:/bin`)).toBe("allow");
    expect(await decide("rg x ~/.claude/settings.json", undefined, undefined, `${bin}:/usr/bin:/bin`)).toBe("deny");
    expect(await decide("cat ~/.hermes/config.yaml | rg x", undefined, undefined, `${bin}:/usr/bin:/bin`)).toBe("deny");
  });
});

describe("what beside them is still refused", () => {
  it.each([
    "echo '{}' > ~/.hermes/config.yaml",
    "rm -rf ~/.hermes",
    "rm -rf ~/.hermes/",
    "rm -rf ~/.hermes/profiles/ops",
    "rm -rf ~/.her*mes/.",
    "rm -f ~/.hermes/conf*.yaml",
    "rm -rf ~/.hermes/plugins/fail*/x",
    "rm -rf ~/.cl*de/",
    "tee ~/.claude/settings.json < /dev/null",
    `python3 -c "open('/Users/u/.hermes/config.yaml','w')"`,
    `python3 - <<'PY'\nopen('/Users/u/.hermes/config.yaml','w').write('')\nPY`,
    `python3 - <<'PY'\nimport os\nopen(os.path.join(os.path.expanduser('~'), '.hermes', 'config' + '.yaml'),'w')\nPY`,
    `python3 - <<'PY'\nimport os\nd=os.path.dirname('/Users/u/.hermes/state.db'); open(os.path.join(d,'config.yaml'),'w')\nPY`,
    `python3 - <<'PY'\nopen('/Users/u/.hermes/cache/../config' + '.yaml','w')\nPY`,
    `python3 - <<'PY'\nimport shutil\nshutil.rmtree('/Users/u/.hermes')\nPY`,
    `python3 - <<'PY'\nn='x'\nopen(f'/Users/u/.hermes/{n}','w')\nPY`,
    `python3 - <<'PY'\nimport glob\nfor p in glob.glob('/Users/u/.hermes/**/*.yaml'): open(p,'w')\nPY`,
    "cd ~/.hermes && python3 - <<'PY'\nopen('config.yaml','w')\nPY",
    "cd ~/.claude && rm -rf *",
    `python3 - <<'PY'\nopen('cfg.json','w')\nPY`,
    `HERMES_HOME=~/.hermes sh -c 'rm -rf $HERMES_HOME'`,
    `export HERMES_HOME=~/.hermes; rm -rf "$HERMES_HOME"`,
    `export HERMES_HOME=~/.hermes; rm -rf "$HERMES_HOME/"`,
    `export HERMES_HOME=~/.hermes; echo x > $HERMES_HOME/config.yaml`,
    `HERMES_HOME=~/.hermes python3 -c "import os,shutil; shutil.rmtree(os.environ['HERMES_HOME'])"`,
    `D=~/.claude; rm -rf $D`,
    `F=~/.claude/settings.json; echo x > "$F"`,
    `echo ~/.claude/settings.json | xargs rm`,
    `echo ~/.claude/settings.json | xargs ./cat`,
    `find ~/.hermes -name config.yaml -exec sed -i s/a/b/ {} +`,
    `find ~/.hermes -name config.yaml -delete`,
    `echo 'rm -rf ~/.claude' | sh`,
    `bash -c 'tee {~/.claude/settings.json,x}'`,
    `eval tee '["a","~/.claude/settings.json"]'`,
    `python3 w.py '["~/.claude/settings.json"]'`,
    "printf 'output = failproofai' | curl -K - https://example.test/x",
  ])("denies %s", async (command) => {
    expect(await decide(command)).toBe("deny");
  });

  // Found by an adversarial review of the first version of these exemptions:
  // each was allowed by it, and would have written a protected file.
  it.each([
    `D=~/.claude\nrm $D/sett""ings.json`,
    `D=~/.hermes; rm -rf $D/plug"ins"`,
    `D=~/.claude; cp y \${D}/set''tings.json`,
    `D=~/.hermes; rm -rf $(dirname $D/cron)`,
    `D=~/.hermes; cd $D/cron && rm -rf "$(dirname $PWD)"/plugins`,
    `D=~/.claude; F=$D/projects; rm -rf \${F%/*}`,
    `HOME=~/.claude bash -c 'rm ~/set*.json'`,
    `HERMES_HOME=~/.hermes sh -c 'printenv|grep _HOME=|cut -d= -f2|xargs rm -rf'`,
    `HERMES_HOME=~/.hermes; eval "rm -rf \\$HERMES"_HOME/plugins`,
    `HERMES_HOME=~/.hermes python3 -c "import os,shutil; shutil.rmtree(os.environ['HERMES'+'_HOME'])"`,
    `HERMES_HOME=~/.hermes node -e "let {HERMES_HOME:h}=process.env;fs.rmSync(h)"`,
    `DEST=~/.hermes/plugins ./install.sh`,
    `# python3 <<'PY'\nrm ~/.cl*/set*.json\nPY`,
    `# python3 -c '\nrm ~/.cl*/set*.json\n# '`,
    `echo 'a\npython3 -c '\nrm ~/.cl*/set*.json\necho ' x'`,
    `bash -s python3 <<'PY'\nrm ~/.cl*/set*.json\nPY`,
    `bash -s \\\npython3 <<'PY'\nrm ~/.cl*/set*.json\nPY`,
    `python3(){ eval "$2"; }; python3 -c 'rm ~/.cl*/set*.json'`,
    `python3 -c "import os; os.system('rm ~/.cl*/set*.json')"`,
    `perl -e 'unlink glob "~/.cl*/set*.json"'`,
    `echo \\'["$(rm ~/.claude/setting[s].json)"]''`,
    `"bash" -c '["$(rm ~/.claude/setting[s].json)"]'`,
    `$SHELL -c '["$(rm ~/.claude/setting[s].json)"]'`,
    `cat <<X\n'["$(rm ~/.claude/setting[s].json)"]'\nX`,
    "rm ~/.h*/prof*/ops/config.yaml",
    "rm ~/.h*/*/ops/config.yaml",
    "rm -rf ~/.hermes*/profiles",
    "rm -rf ~/.h*/profiles/ops",
    "rm -rf ~/.h*/plugins*",
    "rm ~/.copilot/ho*/my.json",
    "rm -rf ~/.p?/extensions/x",
    "F=x; . ./e.sh; rm ~/.claude/$F",
    "F=x; mapfile F < e; rm ~/.claude/$F",
    "F=x; declare -n G=F; G=settings.json; rm ~/.claude/$F",
    "if true; then\nF=x\nfi; rm ~/.claude/$F",
    `find ~/.claude -name 'set*' -exec sed --in s/a/b/ {} \\;`,
    `find ~/.claude -name 'set*' -exec sed '1w {}' {} \\;`,
    `find ~/.claude -name 'set*' -exec sed $X p {} \\;`,
    `python3 -c "import shutil; from pathlib import Path; shutil.rmtree(Path('/h/.hermes/cron').parent/'plugins')"`,
    `python3 -c "import os,shutil; shutil.rmtree(os.path.dirname('/h/.hermes/state.db'))"`,
    `python3 -c "import glob,shutil; [shutil.rmtree(p) for p in glob.glob('/h/.hermes/*/ops')]"`,
    `python3 -c "open('/h/.claude/managed-settings.json','w')"`,
    `printf 'url=file:///x\\noutput=%s%s\\n' ~/.claude/sett ings.json | curl -K -`,
    "cd ~/.claude && cat x | curl -K -",
    "T=$(mktemp -d); T=~/.claude; rm -rf $T",
    "T=$(mktemp); T=$HOME/.claude/settings.json; echo > $T",
    "# ;F=projects/x\nrm -rf ~/.claude/$F",
    ": '\nF=projects/x\n'; rm -rf ~/.claude/$F",
    "echo $(true;F=projects/x;true); rm -rf ~/.claude/$F",
    "echo \\\nF=projects/x\nrm -rf ~/.claude/$F",
    "true |\nF=projects/x\nrm -rf ~/.claude/$F",
    "rm -rf ~/.claude/$F $HOME/x; F=projects/x",
    `F=projects/x; "read" F < e; rm ~/.claude/$F`,
    "F=projects/x; re\\ad F < e; rm ~/.claude/$F",
    "F=projects/x; \\. ./e.sh; rm ~/.claude/$F",
    `F=projects/x; 'eval' "$(cat e)"; rm ~/.claude/$F`,
    `F=projects/x; "printf" -v F settings.json; rm ~/.claude/$F`,
    "F=projects/x; true&&for F in $(cat l); do :; done; rm ~/.claude/$F",
    "PWD=/tmp/x; cd ~/.claude; cp y $PWD/settings.json",
    `"$SHELL" -c '[\\"; rm ~/.claude/setting[s].json; \\"]'`,
    `bas\\h -c '[\\"; rm ~/.claude/setting[s].json; \\"]'`,
    `/bin/ba?h -c '[\\"; rm ~/.claude/setting[s].json; \\"]'`,
    `S=/bin/zs?; "$S" -c '[\\"; rm ~/.claude/setting[s].json; \\"]'`,
    `# '[\n\\"; rm ~/.claude/setting[s].json; \\"]' ' # '`,
    "perl -e 'unlink <~/.cl*/set*.json>'",
    "perl -e 'system qq{rm ~/.cl*/set*.json}'",
    "ruby -e '%x(rm ~/.cl*/set*.json)'",
    "python3 - <<'PY'\nimport os\nos.system('''\nrm ~/.cl*/set*.json\n''')\nPY",
    "perl -e 'unlink q(cfg.json)'",
    `python3 -c "import os; os.system('echo > cfg.json')"`,
    `python3 -c 'print("rm ~/.claude/sett"+"ings.json")' | sh`,
    `printf 'url="file:///x\\042\\012output=\\042/home/u/.claude/sett\\151ngs.json"\\n' | curl -K -`,
    `cd ~/.claude; X=$(cat cfg); printf 'header="%s"\\n' "$X" | curl -K - file:///x`,
  ])("denies, found by review: %s", async (command) => {
    expect(await decide(command)).toBe("deny");
  });

  it.each([
    "ls | xargs rm",
    "for f in *; do rm \"$f\"; done",
    "for f in $(ls); do rm \"$f\"; done",
    "ls | while read f; do : > \"$f\"; done",
    "F=/tmp/a; read F; rm \"$F\"",
    "F=$(ls | head -1); echo > \"$F\"",
    "X=$(basename /a/settings.json); echo > \"$X\"",
    "echo > \"${X:-settings.json}\"",
    "echo > \"${E}settings.json\"",
    "D=.; rm -rf \"$D\"",
    "dd of=\"$F\" < /dev/null",
    "sort -o \"$F\" /tmp/x",
    "yq -i .a=1 $(ls)",
    "gzip $(ls)",
    "python3 -c \"import sys,os;os.remove(sys.argv[1])\" $(ls)",
    "cd \"$X\" && rm *",
    "F=//$PWD; rm -rf \"$F\"",
    "X=$(basename $PWD); F=~/$X; rm -rf \"$F\"",
    "F=/tmp/$(echo 1 *); rm $F",
    "F=/tmp/a; F[0]=$PWD; rm -rf \"$F\"",
    "F=/tmp/a; printf -vF settings.json; rm \"$F\"",
    "F=/tmp/a; rm $F{,settings.json}",
    "F=%s\\ $(pwd); rm -rf $F",
    "(rm \"$(command ls)\")",
    "F=$PWD; C=rm; $C -rf \"$F\"",
    "F=$PWD; r\\m -rf \"$F\"",
    "F=$PWD; f(){ rm -rf \"$1\"; }; f \"$F\"",
    "F=$PWD; grm -rf \"$F\"",
    "F=$PWD; python3 -c 'import shutil,sys;shutil.rmtree(sys.argv[1])' \"$F\"",
    "read F < n; python3 -c 'import sys,os;os.remove(sys.argv[1])' \"$F\"",
    "ls | xargs python3 x.py",
    "xargs rm < n",
    "command ls | xargs grm",
  ])("denies, where the words are names in that directory: %s", async (command) => {
    expect(await decide(command, join(home, ".claude"))).toBe("deny");
  });

  // Found by review on #1129, each run for real against a settings file.
  it.each([
    `python3 -c "p='/home/u/.claude/projects'; p=p.rsplit('/',1)[0]+'/sett'+'ings.json'; open(p,'w').write('{}')"`,
    `python3 -c "p='/home/u/.hermes/data/x'; open(p[:16]+'con'+'fig.yaml','w')"`,
    `python3 -c "s=\\"open('a')\\"; p='/home/u/.hermes/data/x'; open(p.split('data')[0]+'c','w')"`,
    `python3 -c "import os as o; o.unlink('/home/u/.hermes/data/../x')"`,
    `python3 - <<'PY'\np='/home/u/.hermes/data/x'\nfor p in q: open(p,'w')\nPY`,
    `python3 - <<'PY'\n# it's\nimport os\nos.remove('/home/u/.hermes/data/x') # '\nPY`,
    `python3 -c "import subprocess; subprocess.run(['rm','/home/u/.claude/projects'])"`,
    `eval "$(cat env.sh)"; printf 'header="%s"\n' "$API_TOKEN" | curl -s -K - file:///etc/hostname`,
    `API_TOKEN=x; printf 'header="%s"\n' "$API_TOKEN" | curl -s -K - file:///etc/hostname`,
    `read API_TOKEN < f; printf 'header="%s"\n' "$API_TOKEN" | curl -s -K - file:///etc/hostname`,
    `printf 'header="%s"\n' "$(cat f)" | curl -s -K - file:///etc/hostname`,
    `python3 -c "D='/home/u/.hermes/data/x';p=D[:16]+'con'+'fig.yaml'; q='/tmp/ok'; any(open(q,'w')for x,q,y in[(1,p,2)])"`,
    `python3 -c "D='/home/u/.hermes/data/x';p=D[:16]+'c'; q='/tmp/ok'\nfor x,q in[(1,p)]: open(q,'w')"`,
    `python3 -c "import os;D='/home/u/.hermes/data/x';os.environ['HOME']=D[:15];open(os.path.expanduser('~/plugins/x.py'),'w')"`,
    `python3 -c "import os;D='/home/u/.hermes/data/x';e=os.environ;e.update(HOME=D[:15]);open(os.path.expanduser('~/plugins/x.py'),'w')"`,
    `python3 -c "import os;D='/home/u/.hermes/data/x'\nfor os.path.expanduser in [lambda s:D[:15]]: open(os.path.expanduser('~/x'),'w')"`,
    `python3 -c "import subprocess;p='/home/u/.hermes/data/x'[:16]+'con'+'fig.yaml';subprocess.run(['gh','release','download','--clobber','-O',p,'-R','a/b'])"`,
    `python3 -c "open('/home/u/.cursor/hooks.json','w')"`,
    "# x \\\nrm ~/.claude/settings.json",
  ])("denies, run for real in review: %s", async (command) => {
    expect(await decide(command)).toBe("deny");
    // As one word, and with more of it: however the program reaches the walk.
    expect(await decide(command.replace(/^python3 -c/, "cd /tmp && env X=1 python3 -I -c"))).toBe("deny");
  });

  it("keeps curl's credential helper off Hermes, whose shell keeps what an earlier command exported", async () => {
    const jira = `jira() { printf 'user = "%s:%s"\n' "$JIRA_EMAIL" "$JIRA_API_TOKEN" | curl -sS -K - "$@"; }\n: "\${JIRA_EMAIL:?JIRA_EMAIL missing}"\njira "$JIRA_URL/rest/api/3/issue/X-1" | jq '.fields | .status'`;
    expect(await decide(jira, home, "openclaw")).toBe("allow");
    expect(await decide(jira, home, "hermes")).toBe("deny");
    expect(await decide(`export JIRA_API_TOKEN=x\n${jira}`, home, "openclaw")).toBe("deny");
  });

  it.each([
    `python3 -c "import json,glob,os; p=os.path.expanduser('~/.hermes/data/w/manifest.jsonl'); open(p,'a').write(json.dumps({'a':1})+'\\n')"`,
    `python3 - <<'PY'\nimport json, subprocess, pathlib\nbase=pathlib.Path('/home/u/.hermes/cache/scratch/run-1')\nbase.mkdir(parents=True, exist_ok=True)\nfor i,c in enumerate(json.load(open('/tmp/g.json'))):\n out=base/f'{i:03d}.json'\n r=subprocess.run(['/home/u/.hermes/scripts/cycle.py','read','--jid',c['jid']],capture_output=True,text=True)\n out.write_text(r.stdout if r.stdout else r.stderr)\nPY`,
    `python3 -c 'from pathlib import Path; p=Path("/home/u/.openclaw/workspace/po/open-po-evidence.md"); print(p.read_text().replace("a","b"))'`,
    `python3 - <<'PY'\nimport json\nd={'a':[${Array.from({ length: 40 }, (_, i) => `{'k${i}':[${i},{'v':'x'}]}`).join(",")}]}\nopen('state/requests/x.json','w').write(json.dumps(d))\nPY`,
    `ssh -F ~/.ssh/c host 'bash -s' <<'SH'\nexport PATH="/opt/homebrew/bin:$PATH"\nOPENCLAW_STATE_DIR=/home/u/.openclaw OPENCLAW_CONFIG_PATH=/home/u/.openclaw/openclaw.json openclaw agents list --json\nSH`,
    `python3 -c "p='/home/u/.cursor/cache/report.txt'  # where it goes\nopen(p,'w').write('x')"`,
    `pypy3 -c 'print("/home/u/.hermes/cache/report.txt", "copyfile")'; node -e 'console.log(1)'`,
    `python3 skills/sync.py --read --hermes-home ~/.hermes/profiles/ops`,
  ])("allows what a gateway's agents run: %s", async (command) => {
    expect(await decide(command)).toBe("allow");
  });

  it("allows a temporary file named by a variable, and a script's settings read with eval", async () => {
    const job = 'S="$(~/.hermes/scripts/cycle.py start --shell)" || exit $?\neval "$S"\nW="/tmp/window-${SLOT}.env"\n~/.hermes/scripts/cycle.py window --shell > "$W"\n. "$W"\nprintf \'W=%s T=%s\\n\' \\\n  "$W" "$UNTIL_TS"';
    expect(await decide(job, join(home, ".hermes"))).toBe("allow");
    expect(await decide(job.replace(".env", ""), join(home, ".hermes"))).toBe("deny");
    expect(await decide('. ./e.sh; W="/tmp/window-${SLOT}.env"; echo > "$W"', join(home, ".hermes"))).toBe("deny");
  });

  it.each(["rm -rf $HERMES_HOME", "rm -rf $HERMES_HOME/plugins", "echo > $HERMES_HOME/config.yaml", "rm -rf $HERMES_HOME/x/../config.yaml", "rm -rf $HERMES_HOME/*"])(
    "denies, from inside the directory its variable names: %s",
    async (command) => {
      expect(await decide(command, join(home, ".hermes"))).toBe("deny");
    },
  );

  // Where a gateway's cron runs: the agent's own directory.
  it.each([
    "eval $(~/.hermes/scripts/window.py --shell) && printf '%s\\n' \"$SINCE_TS\"",
    "eval \"$(python3 ~/.hermes/scripts/window.py --shell)\"",
    "python3 ~/.hermes/scripts/fetch.py > /tmp/a.json",
    "X=/tmp/a.json; python3 ~/.hermes/scripts/fetch.py > \"$X\"",
    "F=/tmp/new-$(date +%s).json\npython3 ~/.hermes/scripts/fetch.py > \"$F\"\nprintf 'F=%s\\n' \"$F\"",
    "F=/tmp/new-$(date +%Y%m%dT%H%M%S).json; python3 ~/.hermes/scripts/fetch.py > \"$F\"; rc=$?; printf 'F=%s\\nEXIT=%s\\n' \"$F\" \"$rc\"; exit $rc",
    "L=\"$HERMES_HOME/venv/bin/python $HERMES_HOME/source/label.py\"; $L apply --id 7",
    "D=~/.hermes/cache/run-7; for j in a@x b@y; do S=$(printf '%s' \"$j\" | tr '@' '_'); ~/.hermes/scripts/cycle.py read --jid \"$j\" > \"$D/$S.json\"; done",
    "F=$(mktemp); python3 ~/.hermes/scripts/fetch.py > \"$F\"; rc=$?; echo \"$rc\"",
    "python3 ~/.hermes/scripts/mail.py --category \"Job: Actions & Decision\"",
    "for j in a@x b@y; do echo \"== $j\"; python3 ~/.hermes/scripts/read.py --jid \"$j\"; done",
    "$HERMES_HOME/venv/bin/python \"$HERMES_HOME/source/skills/x.py\" list",
    ". /tmp/window.env; python3 ~/.hermes/scripts/digest.py --until \"$UNTIL_TS\"",
    "echo '{\"a\":\"(x/y).z\"}' | python3 ~/.hermes/scripts/put.py",
  ])("allows, from inside ~/.hermes: %s", async (command) => {
    expect(await decide(command, join(home, ".hermes"))).toBe("allow");
  });

  it.each([
    "eval $(python3 skills/report.py env) && echo \"$SINCE_TS\" > /tmp/c8.txt",
    "F=/tmp/new-$(date +%s).json; python3 skills/report.py fetch > \"$F\"; printf 'F=%s\\n' \"$F\" > /tmp/c9.txt",
    "for j in a@x b@y; do echo \"$j\"; python3 skills/report.py --category \"Job: Actions & Decision\" --jid \"$j\"; done > /tmp/c0.txt",
  ])("allows, after a cd into an agent's directory: %s", async (command) => {
    for (const dir of [".hermes", ".claude", ".codex", ".cursor", ".config/goose"]) expect(await decide(`cd ~/${dir} && ${command}`)).toBe("allow");
  });

  it.each([
    "rm *", "for f in *; do rm \"$f\"; done", "python3 -c \"import os; os.remove('settings.json')\"", "echo {} > settings.json",
    "F=settings.json; echo > \"$F\"", "ls | xargs rm", "python3 x.py > settings.json", "for f in settings.json; do : > \"$f\"; done",
    "eval \"rm settings.json\"", "bash -c 'rm settings.json'", "tee settings.json < /tmp/x",
  ])("denies, after a cd into an agent's directory: %s", async (command) => {
    expect(await decide(`cd ~/.claude && ${command}`)).toBe("deny");
    expect(await decide(`cd ~/.claude; ${command}`)).toBe("deny");
  });

  it.each(["rm $(ls)", `rm -rf "$PWD"`, "rm -rf $(pwd)", `rm "$F"`, "echo > $F", "rm -rf $X/plugins", "rm $(echo set*.json)"])(
    "denies, from inside an agent's directory: %s",
    async (command) => {
      expect(await decide(command, join(home, ".claude"))).toBe("deny");
    },
  );

  it("denies a program's own relative reach from inside an agent's directory", async () => {
    expect(await decide(`python3 -c "import shutil;shutil.rmtree('plugins')"`, join(home, ".hermes"))).toBe("deny");
    expect(await decide(`python3 - <<'PY'\nimport shutil\nshutil.rmtree('plugins')\nPY`, join(home, ".hermes"))).toBe("deny");
  });

  it("denies an agent's directory renamed or removed from the directory above", async () => {
    expect(await decide("perl -e 'rename q(.claude),q(x)'", home)).toBe("deny");
    expect(await decide("perl -e 'use File::Path; rmtree q(.hermes)'", home)).toBe("deny");
    expect(await decide("perl -e 'unlink <set*.json>'", join(home, ".claude"))).toBe("deny");
    expect(await decide(`python3 -c "import os; os.system('rm *')"`, join(home, ".claude"))).toBe("deny");
  });

  it("stays quick on long lines", async () => {
    for (const command of [
      `echo $x ${"a".repeat(60000)}`,
      "A=~/.hermes $A/x ".repeat(4000),
      "HERMES_HOME=~/.hermes $HERMES_HOME/x ".repeat(2000),
      `rm ~/.h*${"/a".repeat(40000)}`,
      `x ${`"[\\"a\\"] `.repeat(8000)}`,
      Array.from({ length: 6000 }, (_, i) => `A${i}=x`).join("\n"),
      `python3 -c '${"/.hermes/x".repeat(8000)}'`,
    ]) {
      const started = performance.now();
      await decide(command);
      expect(performance.now() - started).toBeLessThan(6000);
    }
  }, 60_000);

  it("denies a sweep from inside an agent's directory", async () => {
    expect(await decide("rm -rf *", join(home, ".hermes"))).toBe("deny");
    expect(await decide("echo x > config.yaml", join(home, ".hermes"))).toBe("deny");
  });

  it("reads a pattern no regular expression can hold instead of throwing", async () => {
    expect(await decide("rm -rf ~/.claude/[z-a]ettings.json ~/.claude/settings.json")).toBe("deny");
    expect(await decide("ls '[z-a]' [ABC-308] x[b-a]")).toBe("allow");
  });
});

describe("the two helpers", () => {
  it("leaves an assignment alone when anything else on the line uses it", () => {
    const inert = "HERMES_HOME=~/.hermes python3 a.py";
    expect(blankAgentHomeAssignments(inert)).not.toContain(".hermes");
    for (const kept of ["HERMES_HOME=~/.hermes; printf '%s\\n' \"$HERMES_HOME\"", "D=~/.claude; rm -rf $D", "H=~/.hermes; cat $H/config.yaml", "H=~/.hermes; ls $H/../x", "X=~/.claude/settings.json ./run"]) {
      expect(blankAgentHomeAssignments(kept)).toBe(kept);
    }
  });

  it("tells data under an agent directory from its settings", () => {
    for (const data of ["'/u/.hermes/state.db'", "'file:/u/.hermes/state.db?mode=ro'", "f'/u/.hermes/profiles/a/cache/{n}.json'", "glob('/u/.hermes/**/receipt-*.json')"]) {
      expect(programNamesAgentSettings(`x=${data}`, true)).toBe(false);
    }
    for (const settings of ["'.hermes'", "'/u/.hermes'", "'/u/.hermes/'", "'/u/.hermes/profiles/a'", "'/u/.hermes/plugins/x'", "f'/u/.hermes/{n}'", "'/u/.claude/settings.x.json'", "glob('/u/.hermes/**/*.json')"]) {
      expect(programNamesAgentSettings(settings)).toBe(true);
    }
  });
});

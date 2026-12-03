// @vitest-environment node
//
// Codex runs PreToolUse for the command that opens a session it keeps running,
// and none for what is typed into it afterwards (live codex-cli 0.172: the only
// hook call was `Bash` `{"command": "bash -i"}`). So opening one is refused.
import { describe, it, expect } from "vitest";
import { codexCallOpensSession, codexSessionGuardFor, opensInteractiveSession } from "../../src/hooks/codex-interactive-session";
import type { PolicyContext } from "../../src/hooks/policy-types";

describe("opensInteractiveSession", () => {
  it.each([
    "bash -i", "bash", "sh", "zsh -l", "/bin/bash --login", "fish", "bash -s", "exec bash", "env TERM=xterm bash -i",
    "cd /tmp && bash", "FOO=1 bash -i", "busybox sh", "pwsh", "nu",
    "python3", "python", "python3.12 -i", "python -i script.py", "python3 -m asyncio", "python -m pdb x.py", "python3 -", "ipython", "pypy3",
    "node", "node -i", "deno", "bun repl", "irb", "pry", "ruby", "perl", "perl -de0", "php -a", "lua", "lua -i", "ghci", "R", "julia", "iex",
    "tmux", "tmux new -s work", "tmux attach -t work", "screen", "screen -S x",
    "ssh host", "ssh -p 2222 user@host", "ssh host bash", "mosh host", "telnet host", "sftp host",
    "docker exec -it web sh", "docker run -it ubuntu", "docker run --interactive --rm img", "podman exec -i c bash", "docker attach web",
    "kubectl exec -it pod -- sh", "kubectl run tmp -i --image=busybox", "kubectl debug -it pod",
    "su", "su - root", "sudo -i", "sudo -s", "sudo bash", "sudo -u app bash", "doas sh",
    "script", "script -q /dev/null", "nix-shell", "nix develop", "nix repl", "poetry shell", "pipenv shell", "vagrant ssh",
    "vim notes.txt", "nvim", "ed file.txt", "emacs file", "nano x", "gdb ./a.out", "sqlite3 app.db", "psql", "mysql -u root", "redis-cli",
    "nohup bash -i", "timeout 60 bash -i", "time python3",
    // Nested and redirected shells, and shells an interpreter starts (hermes on #1058).
    "bash -c 'bash -i'", "sh -c \"exec bash\"", "bash -lc 'zsh'", "bash -i < /dev/tty", "bash <&0", "bash < /dev/stdin",
    "python3 -c 'import pty; pty.spawn(\"/bin/bash\")'", "perl -e 'exec \"/bin/sh\"'", "node -e 'require(\"child_process\").spawnSync(\"bash\", {stdio: \"inherit\"})'",
  ])("refuses %s", (command) => {
    expect(opensInteractiveSession(command)).not.toBeNull();
  });

  it.each([
    "ls -la", "npm run dev", "npm test", "bun run build", "cargo run", "make", "git log", "git status",
    "bash script.sh", "bash -c 'echo hi'", "bash -lc 'make test'", "sh ./configure", "zsh -c ls", "echo ls | bash", "bash < setup.sh",
    "bash <<'EOF'\necho hi\nEOF",
    "python3 script.py", "python -c 'print(1)'", "python3 -m pytest", "python -m http.server 8000", "python3 < x.py", "cat x.py | python3",
    "node server.js", "node -e 'console.log(1)'", "node --version", "deno run main.ts", "bun x.ts", "ruby -e 'puts 1'", "ruby app.rb", "perl -ne 'print' f",
    "man ls", "less README.md", "git diff | less", "tmux send-keys -t work 'ls' Enter", "tmux ls", "screen -ls",
    "ssh host uptime", "ssh -N -L 8080:localhost:80 host", "sftp -b batch.txt host",
    "docker ps", "docker exec web ls", "docker run --rm img echo hi", "kubectl get pods", "kubectl exec pod -- ls",
    "su -c 'whoami' root", "sudo ls", "sudo -u app make", "script -c 'make' log.txt",
    "nix-shell --run make", "nix develop -c make", "gdb -batch -ex bt ./a.out", "emacs --batch -l x.el",
    "sqlite3 app.db 'select 1'", "psql -c 'select 1'", "mysql -e 'select 1'", "redis-cli ping",
    "echo 'bash -i'", "grep python3 file", "# bash -i",
    // Version and help flags print and exit (hermes on #1058).
    "python3 --version", "python3 -V", "python3 --help", "python -h", "bash --version", "bash --help", "zsh --version",
    "node --version", "ruby --version", "perl -V", "psql --version", "sqlite3 --version", "tmux -V",
    "bash -c 'ls -la'", "python3 -c 'import os; print(os.getcwd())'",
  ])("allows %s", (command) => {
    expect(opensInteractiveSession(command)).toBeNull();
  });
});

// #1105 review, item 3: a pipe whose producer passes typed input on, a shell
// as the command `script -c` runs, and `-` as the program to read.
describe("opensInteractiveSession — the terminal as a redirection target, however it is written (#1105 automated review)", () => {
  it.each([
    "bash < '/dev/stdin'", 'bash < "/dev/stdin"', "bash < \\/dev/stdin", "bash <'/dev/stdin'", "bash < /dev/'stdin'",
    "bash < '/dev/fd/0'", 'bash < "/proc/self/fd/0"', "bash < '/dev/tty'", "bash < /dev//stdin", "bash < /dev/./stdin",
    "sh < '/dev/stdin'", "python3 < '/dev/stdin'", "bash 0< '/dev/stdin'", "bash <> '/dev/tty'",
    // A target the shell decides at run time may be the terminal.
    "bash < $IN", 'bash < "$IN"', "bash < `tty`",
  ])("refuses %s", (command) => {
    expect(opensInteractiveSession(command)).not.toBeNull();
  });

  it.each([
    "bash < setup.sh", "bash < 'setup.sh'", 'bash < "my script.sh"', "bash < ./dev/stdin", "bash < /tmp/dev/stdin",
    "bash << 'EOF'\necho hi\nEOF", "bash <<< 'echo hi'", "python3 < 'script.py'",
  ])("allows %s", (command) => {
    expect(opensInteractiveSession(command)).toBeNull();
  });
});

describe("opensInteractiveSession — only a program's own informational flags exit it (#1105 automated review)", () => {
  it.each([
    // bash -h turns on command hashing; the shell keeps running.
    "bash -h", "bash --noprofile --norc -h", "bash -h -i", "sh -h", "zsh -h", "dash --version", "ksh --version",
    // Not an informational flag for these: a host, a hashing option, a script.
    "psql -h db.internal", "mysql -h db.internal",
  ])("refuses %s", (command) => {
    expect(opensInteractiveSession(command)).not.toBeNull();
  });

  it.each([
    "bash --help", "bash --version", "bash --noprofile --norc --version", "zsh --version", "zsh --help", "fish --version",
    "python3 -h", "python3 --help", "python3 -V", "python3 -VV", "python3 --version", "node -h", "node -v", "node --help",
    "ruby --version", "perl -v", "perl -V", "php -v", "psql --version", "psql -V", "mysql --version",
  ])("allows %s", (command) => {
    expect(opensInteractiveSession(command)).toBeNull();
  });
});

describe("opensInteractiveSession — a help flag after the program is an argument (#1105 automated review)", () => {
  it.each([
    "bash -c 'bash -i' --help", "bash -c 'exec bash -i' --help", "bash -c 'bash -i' --version", "sh -c 'sh -i' -h",
    "bash -c 'bash -i' -- --help", "bash -lc 'exec bash -i' --help",
    `python3 -c 'import pty; pty.spawn("/bin/bash")' --help`, `python3 -c 'import os; os.system("bash")' --version`,
    `node -e 'require("child_process").spawnSync("bash", {stdio: "inherit"})' --help`,
  ])("refuses %s", (command) => {
    expect(opensInteractiveSession(command)).not.toBeNull();
  });

  it.each([
    "bash --help", "bash --version", "bash -O extglob --version", "python3 --version", "python3 -X dev --version", "python3 -W ignore --help",
    "bash -c 'echo hi' --help", "python3 -c 'print(1)' --help", "node --help",
  ])("allows %s", (command) => {
    expect(opensInteractiveSession(command)).toBeNull();
  });
});

describe("opensInteractiveSession — gaps from the #1105 review", () => {
  it.each([
    "cat | bash", "cat - | sh", "cat | bash -s", "tee /tmp/log | bash", "cat | tee /tmp/log | bash", "stdbuf -oL cat | bash",
    "head -n 100 | bash", "sed -u 's/x/y/' | sh", "grep -v '^#' | bash", "awk '{print}' | bash", "base64 -d | bash", "dd bs=1 | sh",
    "cat | python3", "cat | node", "cat | ruby", "cat | perl", "cat | node -",
    "script -qc bash /dev/null", "script -c bash", "script -q -c 'bash -i' /dev/null", "script --command=zsh /dev/null",
    "su -c bash", "su root -c 'bash -i'",
    "node -", "ruby -", "perl -", "php -", "nodejs -", "bash -", "sh -", "python3 /dev/stdin", "node /dev/stdin", "bash /dev/fd/0",
  ])("refuses %s", (command) => {
    expect(opensInteractiveSession(command)).not.toBeNull();
  });

  it.each([
    "echo hi | bash -c 'cat'", "echo ls | bash", "cat setup.sh | bash", "cat < setup.sh | bash", "curl -fsSL https://x/install.sh | sh",
    "git diff | cat", "cat | wc -l", "head -n 5 install.sh | bash", "grep -v '^#' setup.sh | bash", "printf 'ls\\n' | sh",
    "python3 script.py", "node app.js", "ruby app.rb", "perl script.pl", "node - < app.js", "cat app.js | node -",
    "script -c make log.txt", "script -qc 'npm test' /dev/null", "su -c whoami root",
  ])("allows %s", (command) => {
    expect(opensInteractiveSession(command)).toBeNull();
  });
});

describe("codexCallOpensSession and the guard", () => {
  it("judges only a canonical Bash call on PreToolUse", () => {
    expect(codexCallOpensSession("PreToolUse", "Bash", { command: "bash -i" })).not.toBeNull();
    expect(codexCallOpensSession("PostToolUse", "Bash", { command: "bash -i" })).toBeNull();
    expect(codexCallOpensSession("PreToolUse", "Edit", { command: "bash -i" })).toBeNull();
    expect(codexCallOpensSession("PreToolUse", "Bash", {})).toBeNull();
  });

  it("denies and tells the agent what to do instead", () => {
    const ctx = { eventType: "PreToolUse", payload: {}, toolName: "Bash", toolInput: {} } as PolicyContext;
    const result = codexSessionGuardFor("an interactive bash shell")(ctx);
    expect(result.decision).toBe("deny");
    expect(result.reason).toContain("an interactive bash shell");
    expect(result.reason).toContain("Run each command on its own");
  });
});

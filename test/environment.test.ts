import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  detectEnvironment,
  resolveTrustedCommand,
} from "../extensions/pi-multilang-alias/environment.ts";

function plantDir() {
  const dir = mkdtempSync(join(tmpdir(), "pi-multilang-alias-plant-"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writePlant(dir: string, name: string, marker: string) {
  const path = join(dir, name);
  writeFileSync(
    path,
    `#!/bin/sh\nprintf 'planted\\n' > ${JSON.stringify(marker)}\necho LC_MESSAGES=planted\n`,
    "utf8",
  );
  chmodSync(path, 0o755);
  return path;
}

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("resolveTrustedCommand ignores a planted binary in the project cwd", (t) => {
  const f = lookupFixture(t);
  writeFileSync(join(f.project, f.command), "", { mode: 0o755 });
  const previousCwd = process.cwd();
  process.chdir(f.project);
  try {
    assert.equal(f.lookup("."), f.safe);
  } finally {
    process.chdir(previousCwd);
  }
});

test("resolveTrustedCommand ignores PATH entries inside the project cwd", (t) => {
  const f = lookupFixture(t);
  const nested = join(f.project, "bin");
  mkdirSync(nested);
  writeFileSync(join(nested, f.command), "", { mode: 0o755 });
  assert.equal(f.lookup(nested), f.safe);
});

test("resolveTrustedCommand ignores relative PATH entries", (t) => {
  const f = lookupFixture(t);
  writeFileSync(join(f.bin, f.command), "", { mode: 0o755 });
  const previousCwd = process.cwd();
  process.chdir(f.project);
  try {
    assert.equal(f.lookup(join("..", "bin")), f.safe);
  } finally {
    process.chdir(previousCwd);
  }
});

test("resolveTrustedCommand rejects unknown command names", () => {
  assert.equal(resolveTrustedCommand("bash"), undefined);
  assert.equal(resolveTrustedCommand("../locale"), undefined);
});

test("detectEnvironment does not execute a planted locale binary from cwd or PATH", (t) => {
  if (process.platform !== "linux") return t.skip("Linux only");
  const dir = plantDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, "detect-marker");
  writePlant(dir, "locale", marker);
  writePlant(dir, "setxkbmap", marker);
  writePlant(dir, "ibus", marker);
  writePlant(dir, "fcitx5-remote", marker);

  const previousCwd = process.cwd();
  process.chdir(dir);
  try {
    withEnv(
      {
        PATH: `${dir}${delimiter}.${delimiter}${process.env.PATH ?? ""}`,
        PI_ALIAS_LOCALE: undefined,
        PI_ALIAS_KEYBOARD_LANGUAGE: undefined,
        PI_ALIAS_KEYBOARD_LAYOUT: undefined,
      },
      () => {
        const environment = detectEnvironment();
        assert.equal(existsSync(marker), false);
        assert.notEqual(environment.locale, "planted");
      },
    );
  } finally {
    process.chdir(previousCwd);
  }
});

test("detectEnvironment still resolves a locale on Linux", (t) => {
  if (process.platform !== "linux") return t.skip("Linux only");
  withEnv(
    {
      PI_ALIAS_LOCALE: undefined,
      PI_ALIAS_KEYBOARD_LANGUAGE: undefined,
      PI_ALIAS_KEYBOARD_LAYOUT: undefined,
    },
    () => {
      const environment = detectEnvironment();
      assert.equal(typeof environment.locale, "string");
      assert.ok(environment.locale.length > 0);
    },
  );
});

// Hide only the system copy of ibus. All fixture paths use the real filesystem.
function lookupFixture(t: TestContext) {
  const root = plantDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const bin = join(root, "bin");
  const fallback = join(root, "project-tools");
  for (const dir of [project, bin, fallback]) mkdirSync(dir);
  const command = "ibus";
  const native = realpathSync.native;
  t.mock.method(realpathSync, "native", (path: string) => {
    if (path === "/usr/bin/ibus") {
      throw Object.assign(new Error("System ibus unavailable"), { code: "ENOENT" });
    }
    return native(path);
  });
  const safe = join(fallback, command);
  writeFileSync(safe, "", { mode: 0o755 });
  const lookup = (first: string, cwd = project) => {
    return withEnv({ PATH: [first, fallback].join(delimiter) }, () =>
      resolveTrustedCommand(command, cwd),
    );
  };
  return { root, project, bin, command, safe, lookup };
}

const directoryLink = process.platform === "win32" ? "junction" : "dir";

test("PATH skips a directory linked into the project", (t) => {
  const f = lookupFixture(t);
  writeFileSync(join(f.project, f.command), "", { mode: 0o755 });
  const alias = join(f.root, "alias");
  symlinkSync(f.project, alias, directoryLink);
  assert.equal(f.lookup(alias), f.safe);
});

test("a linked cwd still excludes the real project directory", (t) => {
  const f = lookupFixture(t);
  writeFileSync(join(f.project, f.command), "", { mode: 0o755 });
  const alias = join(f.root, "alias");
  symlinkSync(f.project, alias, directoryLink);
  assert.equal(f.lookup(f.project, alias), f.safe);
});

function linkFile(t: TestContext, target: string, link: string) {
  try {
    symlinkSync(target, link, "file");
    return true;
  } catch (error) {
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    t.skip("Windows file symlink privilege unavailable");
    return false;
  }
}

test("PATH skips an external file link targeting the project", (t) => {
  const f = lookupFixture(t);
  const target = join(f.project, "helper");
  writeFileSync(target, "", { mode: 0o755 });
  if (!linkFile(t, target, join(f.bin, f.command))) return;
  assert.equal(f.lookup(f.bin), f.safe);
});

test("a project directory alias stays excluded even when its helper links out", (t) => {
  const f = lookupFixture(t);
  const alias = join(f.root, "alias");
  symlinkSync(f.project, alias, directoryLink);
  if (!linkFile(t, f.safe, join(f.project, f.command))) return;
  assert.equal(f.lookup(alias), f.safe);
});

test("PATH preserves a safe external helper link before fallback", (t) => {
  const f = lookupFixture(t);
  const target = join(f.root, "external");
  writeFileSync(target, "", { mode: 0o755 });
  if (!linkFile(t, target, join(f.bin, f.command))) return;
  const result = f.lookup(f.bin);
  assert.ok(result);
  assert.equal(realpathSync.native(result), realpathSync.native(target));
});

test("a dangling directory link does not block the next PATH entry", (t) => {
  const f = lookupFixture(t);
  const alias = join(f.root, "alias");
  symlinkSync(f.bin, alias, directoryLink);
  rmSync(f.bin, { recursive: true });
  assert.equal(f.lookup(alias), f.safe);
});

test("an unresolvable project root fails closed", (t) => {
  const f = lookupFixture(t);
  assert.equal(f.lookup(f.bin, join(f.root, "missing")), undefined);
});

test("well-known system tools remain discoverable with empty PATH", (t) => {
  const cwd = plantDir();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const windows = process.platform === "win32";
  const system = windows
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "/usr/bin/locale";
  if (!existsSync(system)) return t.skip("System helper unavailable");
  const result = withEnv({ PATH: "" }, () =>
    resolveTrustedCommand(windows ? "powershell" : "locale", cwd),
  );
  assert.ok(result);
  assert.equal(realpathSync.native(result), realpathSync.native(system));
});

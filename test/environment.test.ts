import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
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

test("resolveTrustedCommand ignores a planted binary in the project cwd", () => {
  if (process.platform === "win32") return;
  const dir = plantDir();
  const marker = join(dir, "cwd-marker");
  writePlant(dir, "locale", marker);
  const previousCwd = process.cwd();
  process.chdir(dir);
  try {
    const resolved = resolveTrustedCommand("locale", dir);
    assert.notEqual(resolved, join(dir, "locale"));
    if (resolved) assert.equal(resolved.startsWith(dir), false);
  } finally {
    process.chdir(previousCwd);
  }
});

test("resolveTrustedCommand ignores PATH entries inside the project cwd", () => {
  if (process.platform === "win32") return;
  const dir = plantDir();
  writePlant(dir, "locale", join(dir, "path-marker"));
  const resolved = withEnv(
    { PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` },
    () => resolveTrustedCommand("locale", dir),
  );
  assert.notEqual(resolved, join(dir, "locale"));
  if (resolved) assert.equal(resolved.startsWith(dir), false);
});

test("resolveTrustedCommand ignores relative PATH entries", () => {
  if (process.platform === "win32") return;
  const dir = plantDir();
  writePlant(dir, "locale", join(dir, "relative-marker"));
  const previousCwd = process.cwd();
  process.chdir(dir);
  try {
    const resolved = withEnv({ PATH: `.${delimiter}${dir}` }, () =>
      resolveTrustedCommand("ibus", dir),
    );
    assert.equal(resolved, undefined);
  } finally {
    process.chdir(previousCwd);
  }
});

test("resolveTrustedCommand rejects unknown command names", () => {
  assert.equal(resolveTrustedCommand("bash"), undefined);
  assert.equal(resolveTrustedCommand("../locale"), undefined);
});

test("detectEnvironment does not execute a planted locale binary from cwd or PATH", () => {
  if (process.platform !== "linux") return;
  const dir = plantDir();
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

test("detectEnvironment still resolves a locale on Linux", () => {
  if (process.platform !== "linux") return;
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

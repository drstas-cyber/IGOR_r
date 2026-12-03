import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// --quarantine-file for --kind=marker-merged. Tested through the real
// executable, like generate.test.mjs's CLI tests: the CLI reads
// process.argv directly. GITHUB_OUTPUT is deliberately unset so the CLI
// prints {subject, html} to stdout instead of appending to a file.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(HERE, 'buildNotificationEmailCli.mjs');
const REAL_QUARANTINE_PATH = path.join(HERE, 'topic-quarantine.json');

function runMarkerMerged(extraArgs) {
  return spawnSync(process.execPath, [
    CLI_PATH,
    '--kind=marker-merged',
    '--marker-file=src/data/generated-articles/.rejected/x.json',
    '--pr-url=https://github.com/drstas-cyber/IGOR_r/pull/0',
    ...extraArgs,
  ], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: undefined } });
}

function writeTempQuarantine(records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quarantine-cli-test-'));
  const file = path.join(dir, 'topic-quarantine.json');
  fs.writeFileSync(file, JSON.stringify(records));
  return { dir, file };
}

const FIXTURE_TOPIC = 'Fixture topic only in a temp quarantine file';
const FIXTURE_RECORD = {
  topic: FIXTURE_TOPIC,
  status: 'quarantined',
  rejection_reason: 'identity_incomplete',
  rejection_count: 3,
  last_rejected_at: '2026-01-01T00:00:00.000Z',
  next_eligible_retry_at: '2026-01-08T00:00:00.000Z',
};

describe('buildNotificationEmailCli --kind=marker-merged --quarantine-file', () => {
  test('a custom --quarantine-file is read: its record fills the email', () => {
    const { dir, file } = writeTempQuarantine([FIXTURE_RECORD]);
    try {
      const result = runMarkerMerged([`--topic=${FIXTURE_TOPIC}`, `--quarantine-file=${file}`]);
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /"subject": "⛔ Отклонение записано: Fixture topic only in a temp quarantine file"/);
      assert.match(result.stdout, /Попытка №:<\/strong> 3/);
      assert.match(result.stdout, /2026-01-08T00:00:00\.000Z/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a custom --quarantine-file without the topic still fails closed (no email), naming that file', () => {
    const { dir, file } = writeTempQuarantine([]);
    try {
      const result = runMarkerMerged([`--topic=${FIXTURE_TOPIC}`, `--quarantine-file=${file}`]);
      assert.equal(result.status, 0, 'never fatal');
      assert.doesNotMatch(result.stdout, /"subject"/);
      assert.ok(result.stderr.includes(`no quarantine record in ${file}`), result.stderr);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('without --quarantine-file the real topic-quarantine.json is used', () => {
    const result = runMarkerMerged([`--topic=${FIXTURE_TOPIC}`]);
    assert.equal(result.status, 0, 'never fatal');
    assert.doesNotMatch(result.stdout, /"subject"/);
    assert.ok(result.stderr.includes(`no quarantine record in ${REAL_QUARANTINE_PATH}`), result.stderr);
  });

  test('an empty --quarantine-file= falls back to the real file', () => {
    const result = runMarkerMerged([`--topic=${FIXTURE_TOPIC}`, '--quarantine-file=']);
    assert.ok(result.stderr.includes(`no quarantine record in ${REAL_QUARANTINE_PATH}`), result.stderr);
  });
});

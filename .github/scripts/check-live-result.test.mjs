import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const confirmed = {
    ReleaseTag: 'v1.2.3-dev.1',
    CommitSha: 'a'.repeat(40),
    SyntheticToken: 'ABCDEF123456',
    UtcTimestamp: '2026-01-02T03:04:05.1234567+00:00',
    Outcome: 'ConfirmedCreated'
};

function check(t, input, safe, passed) {
    const directory = mkdtempSync(join(tmpdir(), 'release-evidence-'));
    t.after(() => rmSync(directory, { recursive: true }));
    const manifest = join(directory, 'result.json');
    const output = join(directory, 'output');
    writeFileSync(output, '');
    if (input !== undefined) {
        writeFileSync(manifest, '\uFEFF' + (typeof input === 'string' ? input : JSON.stringify(input)));
    }
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('check-live-result.mjs', import.meta.url))], {
        encoding: 'utf8',
        env: {
            GITHUB_OUTPUT: output,
            GITHUB_REF_NAME: confirmed.ReleaseTag,
            GITHUB_SHA: confirmed.CommitSha,
            PATRON_REGISTRATION_LIVE_MANIFEST: manifest
        }
    });
    assert.equal(result.status, passed ? 0 : 1);
    assert.doesNotMatch(result.stdout + result.stderr, /private-field|ABCDEF123456/);
    const outputs = readFileSync(output, 'utf8');
    assert.equal(outputs.includes('confirmed=true'), passed);
    assert.equal(outputs.includes('safe=true'), safe);
    assert.equal(existsSync(manifest + '.public.json'), safe);
    if (safe) {
        assert.deepEqual(JSON.parse(readFileSync(manifest + '.public.json')), input);
    }
}

test('only a matching confirmed create can qualify', t => check(t, confirmed, true, true));

test('preserve safe investigation evidence without qualifying unsuccessful creates', t => {
    for (const Outcome of ['NotAttempted', 'Rejected', 'Ambiguous']) {
        check(t, { ...confirmed, Outcome }, true, false);
    }
});

test('fail closed without uploading missing, corrupt, stale or unexpected evidence', t => {
    check(t, undefined, false, false);
    check(t, '{"private-field":', false, false);
    for (const change of [{ CommitSha: 'b'.repeat(40) }, { ReleaseTag: 'v1.2.3' }, { extra: 'private-field' }, { Outcome: 'Unknown' }]) {
        check(t, { ...confirmed, ...change }, false, false);
    }
});

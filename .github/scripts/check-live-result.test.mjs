import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const confirmed = {
    ReleaseTag: 'v1.2.3-dev.1',
    CommitSha: 'a'.repeat(40),
    SyntheticToken: 'ABCDEF123456',
    UtcTimestamp: '2026-01-02T03:04:05.1234567+00:00',
    Outcome: 'ConfirmedCreated'
};

test('live preparation must allocate a fresh directory before the smoke step', t => {
    const workflow = readFileSync(new URL('../workflows/release-validation.yml', import.meta.url), 'utf8').replaceAll('\r', '');
    const steps = workflow.split(/^ +- /m);
    const prepare = steps.findIndex(step => step.includes('PATRON_REGISTRATION_LIVE_MANIFEST='));
    const smoke = steps.findIndex(step => step.includes('id: smoke'));
    assert.ok(prepare >= 0 && smoke > prepare);
    assert.doesNotMatch(steps[prepare], /^ +continue-on-error: (?!false$)/m);
    assert.doesNotMatch(steps[smoke], /^ +if: (?!success\(\)$)/m);

    // PowerShell can resolve bash to the WSL launcher. Use Git for Windows' Bash and mktemp together.
    let path = process.env.PATH;
    if (process.platform === 'win32') {
        const shell = execFileSync('git', ['var', 'GIT_SHELL_PATH'], { encoding: 'utf8' }).trim();
        path = dirname(shell) + delimiter + path;
    }

    // Run only the preparation block. Stub restore and stand in for the success-only smoke step with a marker.
    const script = steps[prepare].split(/\n +run: \|\n/)[1];
    assert.ok(script);
    for (const available of [true, false]) {
        const directory = mkdtempSync(join(tmpdir(), 'live preparation-'));
        t.after(() => rmSync(directory, { recursive: true }));
        const output = join(directory, 'env');
        writeFileSync(output, '');
        const result = spawnSync('bash', ['-c', `dotnet() { test "$1" = restore; }\n${script}\n: > smoke-started`], {
            cwd: directory,
            env: { PATH: path, GITHUB_ENV: output, RUNNER_TEMP: available ? directory : join(directory, 'missing') }
        });
        assert.ifError(result.error);
        assert.equal(result.signal, null);
        assert.equal(result.status === 0, available, result.stderr.toString());
        assert.equal(existsSync(join(directory, 'smoke-started')), available);
        const exported = readFileSync(output, 'utf8').trim();
        if (available) {
            const [, manifest] = exported.match(/^PATRON_REGISTRATION_LIVE_MANIFEST=(.+)$/);
            assert.equal(basename(manifest), 'result.json');
            assert.equal(dirname(dirname(manifest)), directory);
            assert.ok(statSync(dirname(manifest)).isDirectory());
        } else {
            assert.equal(exported, '');
        }
    }
});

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

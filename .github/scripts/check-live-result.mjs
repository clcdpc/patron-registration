import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

// Never echo the input or raw parser errors. Only the five public fields may leave this runner.
const { PATRON_REGISTRATION_LIVE_MANIFEST, GITHUB_REF_NAME, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
try {
    const result = JSON.parse(readFileSync(PATRON_REGISTRATION_LIVE_MANIFEST, 'utf8').replace(/^\uFEFF/, ''));
    const { ReleaseTag, CommitSha, SyntheticToken, UtcTimestamp, Outcome } = result;
    if (Object.keys(result).length !== 5 || ReleaseTag !== GITHUB_REF_NAME || CommitSha !== GITHUB_SHA ||
        typeof SyntheticToken !== 'string' || !/^[A-F0-9]{12}$/.test(SyntheticToken) ||
        typeof UtcTimestamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,7})?(\+00:00|Z)$/.test(UtcTimestamp) ||
        !['NotAttempted', 'ConfirmedCreated', 'Rejected', 'Ambiguous'].includes(Outcome)) {
        throw new Error();
    }
    writeFileSync(`${PATRON_REGISTRATION_LIVE_MANIFEST}.public.json`,
        JSON.stringify({ ReleaseTag, CommitSha, SyntheticToken, UtcTimestamp, Outcome }), { flag: 'wx' });
    appendFileSync(GITHUB_OUTPUT, 'safe=true\n');
    if (Outcome !== 'ConfirmedCreated') {
        throw new Error();
    }
    appendFileSync(GITHUB_OUTPUT, 'confirmed=true\n');
} catch {
    console.error('Missing, invalid or unconfirmed DEVELOPMENT evidence. Investigate before recovery. Never retry a possible create.');
    process.exitCode = 1;
}

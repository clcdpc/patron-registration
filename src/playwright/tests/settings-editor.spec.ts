import { expect, test, type Dialog, type Locator, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
const fixturePath = path.join(__dirname, 'fixtures', 'settings-editor.html');
const siteCssPath = path.join(repositoryRoot, 'src', 'Clc.PatronRegistration.Web', 'wwwroot', 'css', 'site.css');
const settingsCssPath = path.join(repositoryRoot, 'src', 'Clc.PatronRegistration.Web', 'wwwroot', 'css', 'settings.css');
const settingsScriptPath = path.join(repositoryRoot, 'src', 'Clc.PatronRegistration.Web', 'wwwroot', 'js', 'settings.js');

const fixtureUrl = 'http://fixture.test/settings';
const markup = readFileSync(fixturePath, 'utf8');

async function unexpectedDialog(dialog: Dialog) {
    expect.soft(dialog.type(), 'Unexpected native dialog').toBe('none');
    await dialog.dismiss();
}

async function expectUnsavedWarning(page: Page, count = 1) {
    page.off('dialog', unexpectedDialog);
    const warning = page.waitForEvent('dialog', { timeout: 5000 });
    const navigation = page.evaluate(() => { location.href = '/leave'; });
    const dialog = await warning;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    await navigation;
    page.on('dialog', unexpectedDialog);
    await expect(page).toHaveURL(fixtureUrl);
    await expect(dirtyRows(page)).toHaveCount(count);
}

const rowFor = (page: Page, key: string) => page.locator(`[data-setting-key="${key}"]`);
const dirtyRows = (page: Page) => page.locator('.setting-row[data-dirty="true"]');
const changeButton = (row: ReturnType<typeof rowFor>) => row.getByRole('button', { name: /^Change\b/ });
const revertButton = (row: ReturnType<typeof rowFor>) => row.locator('.setting-revert');
const applyButton = (row: ReturnType<typeof rowFor>) => row.getByRole('button', { name: /^Apply(?: changes)?/ });
const cancelButton = (row: ReturnType<typeof rowFor>) => row.getByRole('button', { name: /^Cancel editing|^Cancel$/ });

async function discardChanges(page: Page, count: number) {
    await page.getByRole('button', { name: 'Discard unsaved changes' }).click();
    const dialog = page.locator('#unsaved-changes-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-guard-discard]')).toHaveText(`Discard ${count} browser ${count === 1 ? 'change' : 'changes'}`);
    await dialog.locator('[data-guard-discard]').click();
    await expect(dialog).toBeHidden();
}

test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    page.on('dialog', unexpectedDialog);
    await page.route('**/*', route => route.fulfill({ status: 204 }));
    await page.route('**/site.css?*', route => route.fulfill({ path: siteCssPath }));
    await page.route('**/settings.css?*', route => route.fulfill({ path: settingsCssPath }));
    await page.route('**/settings-context.css?*', route => route.fulfill({ path: path.join(path.dirname(settingsCssPath), 'settings-context.css') }));
    await page.route('**/settings.js?*', route => route.fulfill({ path: settingsScriptPath }));
    await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body: markup }));
    await page.goto(fixtureUrl);
});

test('loaded rows use one readable value surface and explicit actions', async ({ page }) => {
    await expect(dirtyRows(page)).toHaveCount(0);
    await expect(page.locator('.settings-actions')).toBeHidden();
    await expect(page.locator('.setting-comparison, .setting-baseline-column, .setting-effective-value, .setting-scope-panel, .html-preview, .plain-text-preview')).toHaveCount(0);
    await expect(page.locator('.setting-row .setting-change')).toHaveCount(30);
    await expect(page.locator('.setting-row .setting-value-surface:visible')).toHaveCount(30);
    await expect(rowFor(page, 'drivers_license_button_text').locator('.setting-scope-status')).toHaveText('Inherited from Main Library');
    await expect(revertButton(rowFor(page, 'drivers_license_button_text'))).toBeHidden();
    await expect(revertButton(rowFor(page, 'custom_heading'))).toBeVisible();
    await expect(revertButton(rowFor(page, 'no_inherited_value'))).toHaveText('Remove customization…');
    await expect(rowFor(page, 'show_dl_ips').locator('[data-idle-text]')).toHaveText('10., 192.168.');
});

test('HTML and template drawer summaries show safe compact raw source', async ({ page }) => {
    const footer = rowFor(page, 'custom_form_footer_html');
    const template = rowFor(page, 'welcome_email_template_html');
    const inherited = rowFor(page, 'registration_form_header');
    const draftRemove = rowFor(page, 'shared_draft_remove_override_html');
    const long = rowFor(page, 'long_hostile_html');

    await expect(footer.locator('.summary-value')).toHaveText('<p>Draft line one</p> <p>Draft line two</p>');
    await expect(template.locator('.summary-value')).toHaveText('<p>Hello, {{NameFirst}}.</p>');
    await expect(inherited.locator('.summary-value')).toHaveText('<p>Inherited HTML content.</p>');
    await expect(inherited.locator('.setting-status')).toHaveText('Inherited from Main Library');
    await expect(draftRemove.locator('.summary-value')).toHaveText('<p>Inherited draft HTML.</p>');
    await expect(draftRemove.locator('.setting-status')).toHaveText('Shared draft — use inherited value');
    await expect(footer.locator('.summary-value')).not.toHaveText('HTML configured');
    await expect(template.locator('.summary-value')).not.toHaveText('Email template configured');
    await expect(inherited.locator('.summary-value')).not.toHaveText('HTML configured');
    await expect(draftRemove.locator('.summary-value')).not.toHaveText('HTML configured');
    await expect(long.locator('.summary-value')).toContainText('<p>Bring a photo ID');
    await expect(long.locator('.summary-value')).toContainText('…');
    expect(await long.locator('.summary-value').evaluate((element) => element.textContent.length)).toBeLessThanOrEqual(161);
    await expect(long.locator('.setting-name')).toBeVisible();
    await expect(long.locator('.setting-status')).toBeVisible();
    await expect(long.locator('img')).toHaveCount(0);
});

for (const customized of [false, true]) {
    test(`multiline registration header preserves ${customized ? 'customized and edited' : 'inherited'} source through review and save`, async ({ page }) => {
        const key = 'registration_form_header';
        if (customized) {
            const body = markup.replace(/(data-setting-key="registration_form_header"[^>]*data-baseline-mode=)"inherit" data-baseline-value=""/,
                '$1"customize" data-baseline-value="&lt;p&gt;Local&#xD;&#xA;content.&lt;/p&gt;"');
            await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body }));
            await page.reload();
        }
        const row = rowFor(page, key);
        const source = row.getByRole('textbox', { name: 'Source for Registration form introduction' });
        const preview = row.locator('[data-idle-html]');
        const loaded = customized ? '<p>Local\ncontent.</p>' : '<p>Inherited HTML\ncontent.</p>';
        await changeButton(row).click();
        await expect(source).toBeFocused();
        await expect(source).toHaveValue(loaded);
        await applyButton(row).click();
        await expect(dirtyRows(page)).toHaveCount(customized ? 0 : 1);
        const value = customized ? '<pre>One\n  Two</pre>\n<p onclick="test()">Next</p>' : loaded;
        await changeButton(row).click();
        await expect(source).toHaveValue(loaded);
        if (customized) await source.fill(value);
        await applyButton(row).click();
        await expect(preview).toHaveAttribute('sandbox', '');
        await expect(preview).toHaveAttribute('srcdoc', value.replace(' onclick="test()"', ''));
        const review = (customized ? '' : 'Customize here: ') + value.replace(/\s+/g, ' ');
        await expectSingleUpsert(page, 'setting-7', key, value.replaceAll('\n', '\r\n'), review);
    });
}

test('idle customized HTML is rendered and Change swaps the same region to source', async ({ page }) => {
    const row = rowFor(page, 'custom_form_footer_html');
    const idle = row.locator('[data-idle-surface]');
    const editor = row.locator('[data-editor-surface]');
    const frame = row.locator('[data-idle-html]');
    const source = row.locator('#footer-value');

    await expect(row.locator('.setting-value-surface:visible')).toHaveCount(1);
    await expect(idle).toBeVisible();
    await expect(frame).toBeVisible();
    await expect.poll(async () => frame.evaluate((element) => element.srcdoc.replace(/\r\n/g, '\n'))).toBe('<p>Draft line one</p>\n<p>Draft line two</p>');
    await expect(source).toBeHidden();
    await expect(row.locator('.setting-html-value-preview')).toHaveCount(1);

    await changeButton(row).click();
    await expect(row.locator('.setting-value-surface:visible')).toHaveCount(1);
    await expect(idle).toBeHidden();
    await expect(editor).toBeVisible();
    await expect(source).toBeVisible();
    await expect(source).toBeFocused();
    await expect(source).toHaveValue('<p>Draft line one</p>\n<p>Draft line two</p>');
    await expect(row.locator('[data-editor-surface] .setting-html-value-preview')).toHaveCount(0);
});

test('dirty HTML summaries show proposed raw source and discard restores the loaded baseline', async ({ page }) => {
    const custom = rowFor(page, 'welcome_email_template_html');
    await changeButton(custom).click();
    await custom.locator('#welcome-html-value').fill('<p>Updated registration message with <strong>new details</strong>.</p>');
    await expect(custom).toHaveAttribute('data-dirty', 'false');
    await expect(custom.locator('.summary-value')).toHaveText('<p>Hello, {{NameFirst}}.</p>');
    await applyButton(custom).click();
    await expect(custom.locator('.summary-value')).toHaveText('Unsaved: <p>Updated registration message with <strong>new details</strong>.</p>');
    await discardChanges(page, 1);
    await expect(custom.locator('.summary-value')).toHaveText('<p>Hello, {{NameFirst}}.</p>');

    const draft = rowFor(page, 'custom_form_footer_html');
    await changeButton(draft).click();
    await draft.locator('#footer-value').fill('<p>Updated shared-draft footer</p>');
    await expect(draft).toHaveAttribute('data-dirty', 'false');
    await applyButton(draft).click();
    await expect(draft.locator('.summary-value')).toHaveText('Unsaved: <p>Updated shared-draft footer</p>');
    await discardChanges(page, 1);
    await expect(draft.locator('.summary-value')).toHaveText('<p>Draft line one</p> <p>Draft line two</p>');
});

test('plain long text uses a readable surface then the same textarea while editing', async ({ page }) => {
    const row = rowFor(page, 'registration_text');
    await expect(row.locator('[data-idle-text]')).toContainText('Line one');
    await expect(row.locator('textarea.setting-value')).toBeHidden();
    await changeButton(row).click();
    await expect(row.locator('[data-idle-surface]')).toBeHidden();
    await expect(row.locator('[data-editor-surface]')).toBeVisible();
    await expect(row.locator('textarea.setting-value')).toBeFocused();
    await expect(row.locator('.setting-value-surface:visible')).toHaveCount(1);
});

test('date and reset duration values stay friendly in idle and revert previews', async ({ page }) => {
    const date = rowFor(page, 'expiration_date');
    const reset = rowFor(page, 'reset_seconds');
    const dialog = page.locator('#revert-confirm');

    await expect(date.locator('[data-idle-text]')).toHaveText('December 31, 2026');
    await date.getByRole('button', { name: 'Revert to inherited value…' }).click();
    await expect(dialog.locator('[data-revert-friendly]')).toHaveText('December 31, 2027');
    await dialog.getByRole('button', { name: 'Keep current value' }).click();

    await expect(reset.locator('[data-idle-text]')).toHaveText('30 seconds');
    await reset.getByRole('button', { name: 'Revert to inherited value…' }).click();
    await expect(dialog.locator('[data-revert-friendly]')).toHaveText('60 seconds');
    await dialog.getByRole('button', { name: 'Keep current value' }).click();
});

test('inherited Change stays temporary until Apply, then creates an Upsert', async ({ page }) => {
    const row = rowFor(page, 'drivers_license_button_text');
    const value = row.locator('#button-value');
    await expect(row.locator('[data-idle-text]')).toHaveText('Scan ID');
    await expect(row.locator('.setting-scope-status')).toHaveText('Inherited from Main Library');
    await expect(revertButton(row)).toBeHidden();

    await changeButton(row).click();
    await expect(value).toBeFocused();
    await expect(value).toHaveValue('Scan ID');
    await expect(row).toHaveAttribute('data-dirty', 'false');
    await expect(row.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(revertButton(row)).toBeHidden();
    await applyButton(row).click();
    await expect(row).toHaveAttribute('data-dirty', 'true');
    await expect(row.locator('.operation')).toHaveValue('Upsert');
    await expect(revertButton(row)).toBeVisible();
});

test('customized Revert previews the inherited value and Keep current value does nothing', async ({ page }) => {
    const row = rowFor(page, 'custom_heading');
    const revert = revertButton(row);
    const dialog = page.locator('#revert-confirm');
    await expect(row.locator('[data-idle-text]')).toHaveText('Welcome');
    await expect(row).toHaveAttribute('data-dirty', 'false');

    await revert.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName('Revert to Main Library value?');
    await expect(dialog.locator('[data-revert-explanation]')).toContainText('Main Library');
    await expect(dialog.locator('[data-revert-friendly]')).toBeVisible();
    await expect(dialog.locator('[data-revert-friendly]')).toHaveText('Inherited heading');
    await expect(dialog.getByRole('button', { name: 'Keep current value' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Use inherited value' })).toBeVisible();
    await expect(row.locator('[data-idle-text]')).toHaveText('Welcome');
    await expect(row).toHaveAttribute('data-dirty', 'false');

    await dialog.getByRole('button', { name: 'Keep current value' }).click();
    await expect(dialog).toBeHidden();
    await expect(row.locator('[data-idle-text]')).toHaveText('Welcome');
    await expect(row).toHaveAttribute('data-dirty', 'false');
    await expect(revert).toBeFocused();
});

test('Revert then Change preserves RemoveOverride on local Cancel and unchanged Apply becomes Upsert', async ({ page }) => {
    const row = rowFor(page, 'custom_heading');
    const revertDialog = page.locator('#revert-confirm');
    await revertButton(row).click();
    await revertDialog.getByRole('button', { name: 'Use inherited value' }).click();
    await expect(row.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(row).toHaveAttribute('data-dirty', 'true');

    await changeButton(row).click();
    await cancelButton(row).click();
    const editCancel = page.locator('#edit-cancel-dialog');
    await editCancel.getByRole('button', { name: 'Discard edits' }).click();
    await expect(row.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(row).toHaveAttribute('data-dirty', 'true');

    await changeButton(row).click();
    await applyButton(row).click();
    await expect(row.locator('.operation')).toHaveValue('Upsert');
    await expect(row.locator('.setting-value-binding')).toHaveValue('Inherited heading');
    await expect(row).toHaveAttribute('data-dirty', 'true');
});

test('affirming Revert creates only a browser RemoveOverride and review describes it', async ({ page }) => {
    const row = rowFor(page, 'custom_heading');
    const dialog = page.locator('#revert-confirm');
    await revertButton(row).click();
    await dialog.getByRole('button', { name: 'Use inherited value' }).click();

    await expect(dialog).toBeHidden();
    await expect(row).toHaveAttribute('data-dirty', 'true');
    await expect(row.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(row.locator('.operation')).toBeEnabled();
    await expect(row.locator('[data-idle-surface]')).toBeVisible();
    await expect(row.locator('[data-editor-surface]')).toBeHidden();
    await expect(row.locator('[data-idle-text]')).toHaveText('Inherited heading');
    await expect(changeButton(row)).toBeFocused();

    await page.getByRole('button', { name: 'Review 1 change' }).click();
    const review = page.locator('#save-confirm');
    await expect(review).toBeVisible();
    await expect(review.locator('tbody .review-pending-column')).toContainText('Use Inherited heading from Main Library');
    await review.getByRole('button', { name: 'Close' }).click();
});

test('HTML inherited revert target is rendered in the confirmation', async ({ page }) => {
    const row = rowFor(page, 'custom_form_footer_html');
    const dialog = page.locator('#revert-confirm');
    await revertButton(row).click();
    await expect(dialog).toBeVisible();
    const target = dialog.locator('[data-revert-html]');
    await expect(target).toBeVisible();
    await expect(target).toHaveJSProperty('srcdoc', '<p>Inherited footer</p>');
    await expect(dialog.locator('[data-revert-text]')).toBeHidden();
    await expect(dialog.locator('[data-revert-friendly]')).toBeHidden();
    await dialog.getByRole('button', { name: 'Keep current value' }).click();
    await expect(row).toHaveAttribute('data-dirty', 'false');
});

test('no inherited value confirms Remove customization and becomes Not configured', async ({ page }) => {
    const row = rowFor(page, 'no_inherited_value');
    const dialog = page.locator('#revert-confirm');
    await revertButton(row).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName('Remove customization?');
    await expect(dialog.locator('[data-revert-explanation]')).toContainText('No inherited value is configured');
    await expect(dialog.locator('[data-revert-none]')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Keep current value' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Remove customization' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove customization' }).click();
    await expect(row).toHaveAttribute('data-dirty', 'true');
    await expect(row.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(row.locator('[data-idle-text]')).toHaveText('Not configured');
});

test('sensitive revert confirmation never exposes the inherited secret', async ({ page }) => {
    const row = rowFor(page, 'api_password');
    const dialog = page.locator('#revert-confirm');
    await expect(page.locator('body')).not.toContainText('super-secret');
    await revertButton(row).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-revert-sensitive]')).toBeVisible();
    await expect(dialog).toContainText('inherited value is configured');
    await expect(dialog).not.toContainText('super-secret');
    await dialog.getByRole('button', { name: 'Keep current value' }).click();
    await expect(row).toHaveAttribute('data-dirty', 'false');

    await revertButton(row).click();
    await dialog.getByRole('button', { name: 'Use inherited value' }).click();
    await expect(row.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(row).toHaveAttribute('data-dirty', 'true');
    await page.getByRole('button', { name: 'Review 1 change' }).click();
    await expect(page.locator('#save-confirm')).not.toContainText('super-secret');
});

test('shared-draft Upsert and RemoveOverride rows use one surface and preserve discard behavior', async ({ page }) => {
    const upsert = rowFor(page, 'custom_form_footer_html');
    const remove = rowFor(page, 'shared_draft_remove_override');

    await expect(upsert.locator('[data-idle-surface]')).toBeVisible();
    await expect(upsert.locator('.setting-scope-status')).toHaveText('Shared draft');
    await changeButton(upsert).click();
    await expect(upsert).toHaveAttribute('data-dirty', 'false');
    await upsert.locator('#footer-value').fill('<p>Browser draft</p>');
    await expect(upsert).toHaveAttribute('data-dirty', 'false');
    await applyButton(upsert).click();
    await expect(upsert).toHaveAttribute('data-dirty', 'true');

    await expect(remove.locator('[data-idle-text]')).toHaveText('Inherited heading');
    await expect(remove.locator('.setting-scope-status')).toHaveText('Shared draft — use inherited value');
    await changeButton(remove).click();
    await expect(remove).toHaveAttribute('data-dirty', 'false');
    await expect(remove.locator('.operation')).toHaveValue('RemoveOverride');
    await expect(remove.locator('.setting-value-binding')).toBeDisabled();
    await applyButton(remove).click();
    await expect(remove).toHaveAttribute('data-dirty', 'true');
    await expect(remove.locator('.operation')).toHaveValue('Upsert');
    await expect(remove.locator('.setting-value-binding')).toHaveValue('Inherited heading');
    await expect(dirtyRows(page)).toHaveCount(2);

    await discardChanges(page, 2);
    await expect(dirtyRows(page)).toHaveCount(0);
    await expect(upsert.locator('[data-idle-surface]')).toBeVisible();
    await expect(upsert.locator('#footer-value')).toBeHidden();
    await expect(remove.locator('[data-idle-text]')).toHaveText('Inherited heading');
    await expect(remove.locator('.setting-scope-status')).toHaveText('Shared draft — use inherited value');
});

test('batch labels and required values swap controls in place', async ({ page }) => {
    const label = rowFor(page, 'label.NameFirst');
    const required = rowFor(page, 'require.EmailAddress');
    await expect(label.locator('[data-idle-text]')).toHaveText('First name');
    await expect(label.locator('.batch-settings')).toHaveCount(0);
    await changeButton(label).click();
    await expect(label.locator('[data-idle-surface]')).toBeHidden();
    await expect(label.locator('.batch-label-input input')).toBeFocused();
    await label.locator('.batch-label-input input').fill('Given name');
    await expect(label).toHaveAttribute('data-dirty', 'false');
    await applyButton(label).click();
    await expect(label).toHaveAttribute('data-dirty', 'true');

    await expect(required.locator('[data-idle-text]')).toHaveText('Optional');
    await changeButton(required).click();
    await expect(required.locator('[data-editor-surface]')).toBeVisible();
    await expect(required.getByRole('radio', { name: 'Required', exact: true })).toBeEnabled();
    await required.getByRole('radio', { name: 'Required', exact: true }).check();
    await expect(required).toHaveAttribute('data-dirty', 'false');
    await applyButton(required).click();
    await expect(required).toHaveAttribute('data-dirty', 'true');
    await expect(required.locator('.operation')).toHaveValue('Upsert');
    await page.locator('[data-review-pending]').click();
    await expect(page.locator('#save-confirm tbody .review-baseline-column')).toHaveText(['Legal first name', 'Required']);
    await expect(page.locator('#save-confirm tbody .review-pending-column')).toHaveText(['Given name', 'Customize here: Required']);
    await page.locator('#cancel-save').click();
    await discardChanges(page, 2);
});

test('image Change and Revert retain upload validation while previewing the inherited thumbnail', async ({ page }) => {
    await page.route('**/settings/assets/upload', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ assetId: 77, fileName: 'replacement.png', previewUrl: '/settings/assets/77' }) });
    });
    const row = rowFor(page, 'header_image_asset_id');
    await row.getByRole('button', { name: 'Change image' }).click();
    await row.locator('.image-file').setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: Buffer.from('png') });
    await expect(row.locator('.image-upload-status')).toHaveText('replacement.png is ready to save.');
    await expect(row).toHaveAttribute('data-dirty', 'false');
    await expect(revertButton(row)).toBeHidden();
    await applyButton(row).click();
    await expect(row).toHaveAttribute('data-dirty', 'true');
    await expect(revertButton(row)).toBeVisible();

    const dialog = page.locator('#revert-confirm');
    await expect(row.locator('.summary-value')).toHaveText('Unsaved: replacement.png');
    await expect(row.locator('.summary-value')).toHaveAttribute('title', 'Unsaved: replacement.png');
    await expect(row.locator('[data-idle-image-file]')).toHaveText('replacement.png');
    await revertButton(row).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName('Revert to Main Library image?');
    await expect(dialog.locator('[data-revert-image]')).toBeVisible();
    await expect(dialog.locator('[data-revert-image-file]')).toHaveText('library-header.png');
    await expect(dialog.getByRole('button', { name: 'Keep current image' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Use inherited image' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Use inherited image' }).click();
    await expect(row).toHaveAttribute('data-dirty', 'false');
    await expect(row.locator('[data-idle-image-file]')).toHaveText('library-header.png');
    await expect(row.locator('.summary-value')).toHaveAttribute('title', 'library-header.png');
});

for (const [asset, expected] of [
    ['present', 'Use inherited image from Main Library'],
    ['missing', 'Use inherited image from Main Library (image currently missing)'],
    ['unconfigured', 'No configured image']
]) {
    test(`Review and Save live describe the inherited image when ${asset}`, async ({ page }) => {
        const posts = await capturePosts(page);
        const row = rowFor(page, 'custom_header_image');
        await row.evaluate((row, asset) => {
            const configured = asset !== 'unconfigured';
            Object.assign(row.dataset, {
                hasInherited: String(configured),
                inheritedSummary: configured ? 'Uploaded image' : '',
                inheritedSource: configured ? 'Main Library' : '',
                inheritedValue: configured ? '10' : '',
                imageInheritedMissing: String(asset === 'missing'),
                imageInheritedFileName: asset === 'present' ? 'library-header.png' : '',
                imageInheritedPreviewUrl: asset === 'present' ? '/settings/assets/10' : ''
            });
        }, asset);
        await revertButton(row).click();
        await page.locator('[data-revert-affirm]').click();
        const summary = row.locator('.summary-value');
        const target = asset === 'missing' ? 'Inherited image missing' : asset === 'present' ? 'library-header.png' : 'Remove customization';
        await expect(summary).toHaveText('Unsaved: ' + target);
        await expect(summary).toHaveAttribute('title', 'Unsaved: ' + target);
        if (asset === 'present') {
            await expect(row.locator('[data-idle-image-file]')).toHaveText(target);
            await expect(row.locator('[data-idle-image-preview]')).toHaveAttribute('src', '/settings/assets/10');
        } else {
            await expect(row.locator('[data-idle-image-preview]')).toBeHidden();
            await expect(row.locator('[data-idle-image-message]')).toHaveText(asset === 'missing' ? 'Inherited image missing' : 'Not configured');
        }
        const proposed = page.locator('#save-confirm tbody .review-pending-column');
        await page.locator('[data-review-pending]').press('Enter');
        await expect(proposed).toHaveText(expected);
        await expect(page.locator('#cancel-save')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('[data-review-pending]')).toBeFocused();
        await page.locator(liveSave).press('Enter');
        await expect(proposed).toHaveText(expected);
        await expect(page.locator('#confirm-save')).toBeFocused();
        expect(posts).toEqual([]);
        await page.keyboard.press('Enter');
        await expect.poll(() => posts).toEqual([post('/settings/direct-save', {
            ...settingsFields, 'Changes.Index': 'setting-27', 'Changes[setting-27].Key': 'custom_header_image',
            'Changes[setting-27].Operation': 'RemoveOverride', 'Changes[setting-27].Value': ''
        })]);
        await discardChanges(page, 1);
        await expect(summary).toHaveText('custom-header.png');
        await expect(summary).toHaveAttribute('title', 'custom-header.png');
        await expect(row.locator('[data-idle-image-file]')).toHaveText('custom-header.png');
    });
}

test('page-level Discard restores idle rendered output after edits and a confirmed revert', async ({ page }) => {
    const html = rowFor(page, 'custom_form_footer_html');
    const custom = rowFor(page, 'custom_heading');
    await changeButton(html).click();
    await html.locator('#footer-value').fill('<p>Temporary HTML</p>');
    await applyButton(html).click();
    await custom.getByRole('button', { name: 'Revert to inherited value…' }).click();
    await page.locator('#revert-confirm').getByRole('button', { name: 'Use inherited value' }).click();
    await expect(dirtyRows(page)).toHaveCount(2);

    await discardChanges(page, 2);
    await expect(dirtyRows(page)).toHaveCount(0);
    await expect(html.locator('[data-idle-surface]')).toBeVisible();
    await expect(html.locator('[data-idle-html]')).toBeVisible();
    await expect(html.locator('#footer-value')).toBeHidden();
    await expect(custom.locator('[data-idle-text]')).toHaveText('Welcome');
    await expect(custom.locator('[data-editor-surface]')).toBeHidden();
    await expect(page.locator('.settings-actions')).toBeHidden();
});

async function failNextDiscard(row: Locator) {
    await row.evaluate((element: HTMLElement & { _discardPendingChange: () => void }) => {
        const restore = element._discardPendingChange;
        element._discardPendingChange = () => {
            element._discardPendingChange = restore;
            throw new Error('Restoration failed');
        };
    });
}

for (const partialFailure of [false, true]) {
    test(`page discard counts each modified setting once${partialFailure ? ' and reports a failed restoration' : ''}`, async ({ page }) => {
        const label = rowFor(page, 'label.NameFirst');
        const prefixes = rowFor(page, 'show_dl_ips');
        const status = page.locator('#settings-status[role=alert]');
        await applyLabel(page);
        await changeButton(label).click();
        await label.locator('.setting-value').fill('Unapplied edit');
        await changeButton(prefixes).click();
        await prefixes.locator('.ip-prefix-remove').first().click();
        await changeButton(rowFor(page, 'custom_heading')).click(); // Untouched editor.
        await expect(page.locator('.pending-changes-status')).toHaveText('1 change unsaved in this browser');
        if (partialFailure) {
            await failNextDiscard(label);
        }

        await discardChanges(page, 2);
        await expectVisibleFocus(status);
        await expect(prefixes.locator('[data-idle-text]')).toHaveText('10., 192.168.');
        await expect(prefixes.locator('.setting-value-binding')).toBeDisabled();
        if (partialFailure) {
            await expect(status).toHaveText('Discarded 1 browser change. 1 browser change could not be discarded (First name). Reload the page before continuing.');
            await expect(label.locator('.setting-value')).toHaveValue('Unapplied edit');
            await expect(label.locator('.setting-value-binding')).toHaveValue('Given name');
            await expectUnsavedWarning(page);
            await discardChanges(page, 1);
            await expectVisibleFocus(status);
            await expect(status).toHaveText('Discarded 1 browser change.');
        } else {
            await expect(status).toHaveText('Discarded 2 browser changes.');
        }
        await expect(label.locator('[data-idle-text]')).toHaveText('First name');
        await expect(label.locator('.setting-scope-status')).toHaveText('Shared draft');
        await expect(page.locator('.setting-row[data-editing=true], .setting-row[data-dirty=true]')).toHaveCount(0);
        await expect(page.locator('.setting-value-binding:enabled')).toHaveCount(0);
        await expect(page.locator('.settings-actions')).toBeHidden();
    });
}

test('review keeps semantic pending changes as the before/after comparison surface', async ({ page }) => {
    const customized = rowFor(page, 'custom_heading');
    const inherited = rowFor(page, 'drivers_license_button_text');
    await changeButton(customized).click();
    await customized.locator('#custom-heading-value').fill('Browser heading');
    await applyButton(customized).click();
    await changeButton(inherited).click();
    await expect(dirtyRows(page)).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Review 1 change' })).toBeVisible();
    await applyButton(inherited).click();
    await expect(dirtyRows(page)).toHaveCount(2);
    await page.getByRole('button', { name: 'Review 2 changes' }).click();
    const dialog = page.locator('#save-confirm');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('thead .review-baseline-column')).toHaveText('Live now');
    await expect(dialog.locator('thead .review-pending-column')).toHaveText('Proposed');
    await expect(dialog.locator('tbody .review-baseline-column')).toHaveCount(2);
    await expect(dialog.locator('tbody .review-baseline-column').nth(0)).toBeVisible();
    await expect(dialog.locator('tbody .review-baseline-column').nth(1)).toBeVisible();
    await expect(dialog.locator('tbody .review-pending-column')).toHaveCount(2);
    await expect(dialog.locator('tbody .review-pending-column').nth(0)).toBeVisible();
    await expect(dialog.locator('tbody .review-pending-column').nth(1)).toBeVisible();
    await expect(dialog.locator('tbody')).toContainText('Browser heading');
    await expect(dialog.locator('tbody')).toContainText('Customize here: Scan ID');
    await dialog.getByRole('button', { name: 'Close' }).click();
});

test('HTML review compares compact raw source instead of generic configured labels', async ({ page }) => {
    const row = rowFor(page, 'welcome_email_template_html');
    await changeButton(row).click();
    await row.locator('#welcome-html-value').fill('<p>New registration message</p>');
    await applyButton(row).click();
    await page.getByRole('button', { name: 'Review 1 change' }).click();

    const review = page.locator('#save-confirm');
    await expect(review.locator('tbody .review-baseline-column')).toHaveText('<p>Hello, {{NameFirst}}.</p>');
    await expect(review.locator('tbody .review-pending-column')).toHaveText('<p>New registration message</p>');
    await expect(review).not.toContainText('HTML configured');
    await expect(review).not.toContainText('Email template configured');
    await review.getByRole('button', { name: 'Close' }).click();
    await discardChanges(page, 1);

    const hostile = rowFor(page, 'long_hostile_html');
    const hostileSource = '<p>Review literal <img src=x onerror="alert(1)"><strong>markup</strong></p>';
    await changeButton(hostile).click();
    await hostile.locator('#long-hostile-html-value').fill(hostileSource);
    await applyButton(hostile).click();
    await page.getByRole('button', { name: 'Review 1 change' }).click();
    const hostileReview = page.locator('#save-confirm');
    await expect(hostileReview.locator('tbody .review-pending-column')).toHaveText(hostileSource);
    await expect(hostileReview.locator('tbody img')).toHaveCount(0);
    await expect(hostileReview.locator('thead .review-baseline-column')).toHaveText('Live now');
    await expect(hostileReview.locator('thead .review-pending-column')).toHaveText('Proposed');
    await expect(hostileReview.locator('tbody .review-baseline-column')).toBeVisible();
    await expect(hostileReview.locator('tbody .review-pending-column')).toBeVisible();
    await page.setViewportSize({ width: 420, height: 900 });
    const reviewDimensions = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: document.documentElement.clientWidth }));
    expect(reviewDimensions.body).toBeLessThanOrEqual(reviewDimensions.viewport + 1);
    await expect(hostileReview.locator('.review-table-wrap')).toBeVisible();
    await hostileReview.getByRole('button', { name: 'Close' }).click();
    await discardChanges(page, 1);
});

// Even a retry trace would record typed values and native POST bodies.
const sensitiveTest = test.extend({ trace: 'off' });

async function expectMasked(page: Page, ...markers: string[]) {
    const exposed = await page.evaluate(values => {
        const containsMarker = (text: string) => values.some(value => text.includes(value));
        return {
            text: containsMarker(document.body.innerText),
            attributes: Array.from(document.querySelectorAll('*')).some(element =>
                Array.from(element.attributes).some(attribute => containsMarker(attribute.value))),
            markup: containsMarker(document.documentElement.outerHTML),
            storage: containsMarker(JSON.stringify([localStorage, sessionStorage]))
        };
    }, markers);
    expect(exposed).toEqual({ text: false, attributes: false, markup: false, storage: false });
}

sensitiveTest('only applied replacements enter native saves and stay out of markup and storage', async ({ page }) => {
    const posts = await capturePosts(page);
    const applied = randomUUID();
    const temporary = randomUUID();
    const row = rowFor(page, 'api_password');
    const input = row.locator('input.setting-value');
    const review = page.locator('#save-confirm');
    const fields = {
        ...settingsFields, 'Changes.Index': 'setting-24', 'Changes[setting-24].Key': 'api_password',
        'Changes[setting-24].Operation': 'Upsert', 'Changes[setting-24].Value': applied
    };
    // Compare the complete requests without printing any field values on failure.
    const expected: ReturnType<typeof post>[] = [];
    const checkPost = async (path: string, data: Record<string, string>) => {
        expected.push(post(path, data));
        await expect.poll(() => isDeepStrictEqual(posts, expected)).toBe(true);
        await expectMasked(page, applied, temporary);
    };

    await changeButton(row).click();
    await expect(input).toHaveAttribute('type', 'password');
    await page.keyboard.insertText(applied);
    await expectMasked(page, applied);
    await expect(row.locator('.setting-value-binding')).toBeDisabled();
    await applyButton(row).click();
    await expectMasked(page, applied);
    expect(await input.inputValue() === '').toBe(true);
    await expect(row.locator('[data-idle-text]')).toHaveText('Configured');
    await expect(row.locator('.summary-value')).toHaveText('Unsaved: Replacement entered');
    await page.locator('[data-review-pending]').click();
    await expectMasked(page, applied);
    await expect(review.locator('tbody .review-pending-column')).toHaveText('Replacement entered');
    await page.keyboard.press('Escape');

    await changeButton(row).click();
    expect(await input.inputValue() === '').toBe(true);
    await page.keyboard.insertText(temporary);
    await expectMasked(page, applied, temporary);
    await page.locator(draftSave).click();
    await checkPost('/settings/drafts/changes', fields);
    await cancelButton(row).click();
    await expectMasked(page, applied, temporary);
    await page.locator('[data-edit-cancel-discard]').click();
    await expectMasked(page, applied, temporary);
    await page.locator(liveSave).click();
    await expectMasked(page, applied, temporary);
    await page.locator('#confirm-save').click();
    await checkPost('/settings/direct-save', fields);

    await revertButton(row).click();
    await expectMasked(page, applied, temporary);
    await page.locator('[data-revert-affirm]').click();
    await expectMasked(page, applied, temporary);
    await page.locator(draftSave).click();
    await checkPost('/settings/drafts/changes', {
        ...fields, 'Changes[setting-24].Operation': 'RemoveOverride', 'Changes[setting-24].Value': ''
    });

    await changeButton(row).click();
    await page.keyboard.insertText(temporary);
    await applyButton(row).click();
    await discardChanges(page, 1);
    await expectMasked(page, applied, temporary);
    await expect(row.locator('.setting-value-binding')).toBeDisabled();
    await applyLabel(page);
    await page.locator(draftSave).click();
    await checkPost('/settings/drafts/changes', labelFields);
});

sensitiveTest('sensitive shared-draft RemoveOverride follows the draft baseline without exposing secrets', async ({ page }) => {
    const first = randomUUID();
    const second = randomUUID();
    const noInherited = rowFor(page, 'shared_draft_secret_no_inherited');
    const inherited = rowFor(page, 'shared_draft_secret_inherited');
    await expect(noInherited.locator('[data-idle-text]')).toHaveText('Not configured');
    await expect(noInherited.locator('.setting-status')).toHaveText('Shared draft — use inherited value');
    await expect(inherited.locator('[data-idle-text]')).toHaveText('Configured');
    await expect(page.locator('body')).not.toContainText('super-secret');

    await changeButton(noInherited).click();
    await expect(noInherited.locator('[data-editor-surface]')).toBeVisible();
    await expect(noInherited.locator('input.setting-value')).toHaveValue('');
    await page.keyboard.insertText(first);
    await expect(noInherited).toHaveAttribute('data-dirty', 'false');
    await applyButton(noInherited).click();
    await expect(noInherited).toHaveAttribute('data-dirty', 'true');
    await page.getByRole('button', { name: 'Review 1 change' }).click();
    const review = page.locator('#save-confirm');
    await expectMasked(page, first);
    await expect(review.locator('tbody')).toContainText('Replacement entered');
    await review.getByRole('button', { name: 'Close' }).click();
    await discardChanges(page, 1);
    await expect(noInherited.locator('[data-idle-text]')).toHaveText('Not configured');

    await changeButton(inherited).click();
    await expect(inherited.locator('[data-editor-surface]')).toBeVisible();
    await expect(inherited.locator('input.setting-value')).toHaveValue('');
    await page.keyboard.insertText(second);
    await expect(inherited).toHaveAttribute('data-dirty', 'false');
    await cancelButton(inherited).click();
    const editCancel = page.locator('#edit-cancel-dialog');
    await expect(editCancel).toHaveAccessibleName('Discard edits?');
    await expect(editCancel).toContainText('The changes in this editor have not been applied.');
    await editCancel.getByRole('button', { name: 'Discard edits' }).click();
    await expectMasked(page, first, second);
    await expect(inherited.locator('[data-idle-text]')).toHaveText('Configured');
});

test('idle HTML previews are taller but bounded, scrollable, and keep the revert dialog compact', async ({ page }) => {
    const row = rowFor(page, 'long_hostile_html');
    const frame = row.locator('[data-idle-html]');
    const box = await frame.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(190);
    expect(box?.height).toBeLessThanOrEqual(290);
    expect(await frame.evaluate((element) => getComputedStyle(element).height)).not.toBe('144px');
    await expect.poll(async () => frame.contentFrame().locator('html').evaluate((html) => html.scrollHeight > html.clientHeight)).toBe(true);
    const dimensions = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: document.documentElement.clientWidth }));
    expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport + 1);

    await revertButton(row).click();
    const dialog = page.locator('#revert-confirm');
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox?.height).toBeLessThan(600);
    await dialog.getByRole('button', { name: 'Keep current value' }).click();
});

test('Escape on the revert dialog is the safe Keep current value action', async ({ page }) => {
    const row = rowFor(page, 'custom_heading');
    const revert = revertButton(row);
    await revert.click();
    await expect(page.locator('#revert-confirm')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#revert-confirm')).toBeHidden();
    await expect(row).toHaveAttribute('data-dirty', 'false');
    await expect(revert).toBeFocused();
});

test('Cancel uses an outcome-labeled confirmation and preserves an active edit on Escape', async ({ page }) => {
    const row = rowFor(page, 'custom_heading');
    await changeButton(row).click();
    await row.locator('#custom-heading-value').fill('Temporary heading');
    await expect(row).toHaveAttribute('data-dirty', 'false');
    await cancelButton(row).click();
    const dialog = page.locator('#edit-cancel-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName('Discard edits?');
    await expect(dialog).toContainText('The changes in this editor have not been applied.');
    await expect(dialog.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(row.locator('#custom-heading-value')).toHaveValue('Temporary heading');
    await expect(row.locator('#custom-heading-value')).toBeFocused();
    await cancelButton(row).click();
    await dialog.getByRole('button', { name: 'Discard edits' }).click();
    await expect(row.locator('[data-idle-text]')).toHaveText('Welcome');
    await expect(row).toHaveAttribute('data-dirty', 'false');
});

test('invalid native Apply keeps the editor open and leaves the applied value untouched', async ({ page }) => {
    const row = rowFor(page, 'custom_heading');
    const value = row.locator('#custom-heading-value');
    await value.evaluate((element) => { element.required = true; });
    await changeButton(row).click();
    await value.fill('');
    await applyButton(row).click();
    await expect(row.locator('[data-editor-surface]')).toBeVisible();
    await expect(row.locator('.setting-value-binding')).toHaveValue('Welcome');
    await expect(row).toHaveAttribute('data-dirty', 'false');
});

test('context guard allows an untouched editor and prompts for a modified buffer', async ({ page }) => {
    await page.evaluate(() => {
        const contextForm = document.querySelector('.settings-context') as HTMLFormElement | null;
        if (contextForm) contextForm.requestSubmit = () => {};
    });
    const row = rowFor(page, 'custom_heading');
    const scope = page.locator('#organization-scope');
    const dialog = page.locator('#unsaved-changes-dialog');
    await changeButton(row).click();
    await scope.selectOption('21');
    await expect(dialog).toBeHidden();

    await row.locator('#custom-heading-value').fill('Modified heading');
    await scope.selectOption('21');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('1 change');
    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(row.locator('[data-editor-surface]')).toBeVisible();
});

test('descriptive statuses fit their rows without covering values or clipping text', async ({ page }) => {
    const inherited = rowFor(page, 'drivers_license_button_text');
    const draft = rowFor(page, 'shared_draft_remove_override');
    const batch = rowFor(page, 'require.EmailAddress');
    const description = 'Inherited from West District Public Library — CommunityRegistrationForSchoolsAndFamilies form';
    await inherited.locator('.setting-status > span, .setting-scope-status').evaluateAll((nodes, text) => {
        for (const node of nodes) node.textContent = text;
    }, description);
    await expect(inherited.locator('.setting-status, .setting-scope-status')).toHaveText([description, description]);
    await expect(batch.locator('.setting-scope-status')).toContainText('Shared draft');
    for (const width of [1280, 760, 640, 360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        for (const row of [inherited, draft, batch]) {
            const problems = await row.evaluate(row => {
                const issues: string[] = [];
                const value = row.querySelector('.summary-value')?.getBoundingClientRect();
                const outside = (rect: DOMRect, bounds: DOMRect) =>
                    rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1;
                for (const status of row.querySelectorAll('.setting-status, .setting-scope-status')) {
                    const box = status.getBoundingClientRect();
                    if (box.left < 0 || box.right > document.documentElement.clientWidth) issues.push('outside viewport');
                    if (value && box.left < value.right && box.right > value.left && box.top < value.bottom && box.bottom > value.top) issues.push('value overlap');
                    const range = document.createRange();
                    range.selectNodeContents(status.firstElementChild || status);
                    const lines = [...range.getClientRects()];
                    if (!lines.length || lines.some(line => outside(line, box))) issues.push('text overflow');
                    for (let parent = status.parentElement; parent; parent = parent.parentElement) {
                        if (getComputedStyle(parent).overflowX === 'visible') continue;
                        if (outside(box, parent.getBoundingClientRect())) issues.push('clipped by ' + parent.className);
                    }
                }
                return issues;
            });
            expect.soft(problems, width + 'px ' + row).toEqual([]);
        }
    }
});

test('narrow settings layouts keep the single surface inside the viewport', async ({ page }) => {
    for (const width of [720, 420, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const dimensions = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: document.documentElement.clientWidth }));
        expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport + 1);
        await expect(rowFor(page, 'registration_text').locator('.setting-value-surface:visible')).toHaveCount(1);
        await expect(rowFor(page, 'label.NameFirst').locator('.setting-scope-actions')).toBeVisible();
    }
});

const scope = { __RequestVerificationToken: 'fixture', OrganizationId: '12', FormCode: 'registration', ExpectedDraftRevision: '3' };
const settingsFields = { ...scope, ExpectedVersion: '9', ExpectedDraftId: '7' };
const draftSave = '[data-submit-kind="draft"]';
const liveSave = '[data-review-title]';

function post(path: string, fields: Record<string, string>) {
    return { path, fields: Object.entries(fields).sort() };
}

async function capturePosts(page: Page) {
    const posts: ReturnType<typeof post>[] = [];
    const origin = new URL(page.url()).origin;
    await page.route('**/*', async route => {
        const request = route.request();
        if (request.method() === 'POST') {
            posts.push({ path: request.url().replace(origin, ''), fields: [...new URLSearchParams(request.postData()!)].sort() });
        }
        await route.fallback();
    });
    return posts;
}

async function expectSingleUpsert(page: Page, token: string, key: string, value: string, review: string, target = settingsFields) {
    const posts = await capturePosts(page);
    const fields = {
        ...target, 'Changes.Index': token, [`Changes[${token}].Key`]: key,
        [`Changes[${token}].Operation`]: 'Upsert', [`Changes[${token}].Value`]: value
    };
    await page.locator(draftSave).click();
    const draft = post('/settings/drafts/changes', fields);
    await expect.poll(() => posts).toEqual([draft]);
    await page.locator(liveSave).click();
    await expect(page.locator('#save-confirm tbody .review-pending-column')).toHaveText(review);
    await page.locator('#confirm-save').click();
    await expect.poll(() => posts).toEqual([draft, post('/settings/direct-save', fields)]);
}

async function applyLabel(page: Page) {
    const row = rowFor(page, 'label.NameFirst');
    await changeButton(row).click();
    await row.locator('.setting-value').fill('Given name');
    await applyButton(row).click();
}

const labelFields = {
    ...settingsFields, 'Changes.Index': 'setting-28', 'Changes[setting-28].Key': 'label.NameFirst',
    'Changes[setting-28].Operation': 'Upsert', 'Changes[setting-28].Value': 'Given name'
};

async function expectContext(page: Page, organizationId: string, formCode: string) {
    await expect(page.locator('#organization-scope')).toHaveValue(organizationId);
    await expect(page.locator('#form-code-scope')).toHaveValue(formCode);
    await expect(page.locator('#form-code-scope')).toBeEnabled();
    await expect(page.locator('#settings-form [name=OrganizationId]')).toHaveValue(organizationId);
    await expect(page.locator('#settings-form [name=FormCode]')).toHaveValue(formCode);
}

for (const [id, value, query] of [
    ['organization-scope', '21', 'organizationId=21'],
    ['form-code-scope', 'alternate', 'organizationId=12&formCode=alternate']
]) {
    test(`${id} stays on the save target after cancellation, partial discard and a no-content response`, async ({ page }) => {
        const selector = page.locator('#' + id);
        const guard = page.locator('#unsaved-changes-dialog');
        await applyLabel(page);
        await selector.selectOption(value);
        await guard.locator('[data-dialog-cancel]').click();
        await expect(selector).toBeFocused();
        await expectContext(page, '12', 'registration');

        const other = rowFor(page, 'custom_heading');
        await changeButton(other).click();
        await other.locator('#custom-heading-value').fill('Temporary');
        await failNextDiscard(rowFor(page, 'label.NameFirst'));
        await selector.selectOption(value);
        await guard.locator('[data-guard-discard]').click();
        await expect(page.locator('#settings-status')).toContainText('Discarded 1 browser change. 1 browser change could not be discarded');
        await expectContext(page, '12', 'registration');
        await expectUnsavedWarning(page);
        await expectSingleUpsert(page, 'setting-28', 'label.NameFirst', 'Given name', 'Given name');

        await selector.selectOption(value);
        const request = page.waitForRequest('http://fixture.test/context?' + query);
        await guard.locator('[data-guard-discard]').click();
        await request;
        await expect(dirtyRows(page)).toHaveCount(0);
        await expectContext(page, '12', 'registration');
    });
}

test('Back and Forward restore the loaded organization and form for both save actions', async ({ page }) => {
    const branch = 'http://fixture.test/context?organizationId=21';
    const alternate = branch + '&formCode=alternate';
    for (const [url, code] of [[branch, ''], [alternate, 'alternate']]) {
        const body = markup
            .replace('value="12" selected', 'value="12"').replace('value="21">Branch', 'value="21" selected>Branch')
            .replace('value="registration" selected', 'value="registration"').replace(`value="${code}">`, `value="${code}" selected>`)
            .replaceAll('name="OrganizationId" value="12"', 'name="OrganizationId" value="21"')
            .replaceAll('name="FormCode" value="registration"', `name="FormCode" value="${code}"`);
        await page.route(url, route => route.fulfill({ contentType: 'text/html', body }));
    }

    // Reproduce stale form restoration independently of each engine's cache policy.
    await page.addInitScript(() => window.addEventListener('pageshow', event => {
        if (!event.persisted && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type !== 'back_forward') return;
        const form = document.querySelector<HTMLSelectElement>('#form-code-scope');
        if (form) {
            document.querySelector<HTMLSelectElement>('#organization-scope')!.value = '12';
            form.value = 'registration';
            form.disabled = true;
        }
    }));
    await page.locator('#organization-scope').selectOption('21');
    await expect(page).toHaveURL(branch);
    await expectContext(page, '21', '');
    await page.locator('#form-code-scope').selectOption('alternate');
    await expect(page).toHaveURL(alternate);
    await expectContext(page, '21', 'alternate');

    for (const [direction, url, code] of [['back', branch, ''], ['forward', alternate, 'alternate']]) {
        if (direction === 'back') await page.goBack();
        else await page.goForward();
        await expect(page).toHaveURL(url);
        await expectContext(page, '21', code);
        await applyLabel(page);
        await expectSingleUpsert(page, 'setting-28', 'label.NameFirst', 'Given name', 'Given name', { ...settingsFields, OrganizationId: '21', FormCode: code });
        await discardChanges(page, 1);
    }
    await page.goBack();
    await expect(page).toHaveURL(branch);
    await page.goBack();
    await expect(page).toHaveURL(fixtureUrl);
    await expectContext(page, '12', 'registration');
});

test('sandboxed preview updates and Revert dismissal leave a single Back step', async ({ page }) => {
    const previous = 'http://fixture.test/previous';
    await page.route(previous, route => route.fulfill({ contentType: 'text/html', body: '<p>Previous page</p>' }));
    await page.goto(previous);
    const length = await page.evaluate(() => history.length);
    await page.goto(fixtureUrl);
    const html = rowFor(page, 'custom_form_footer_html');
    const frame = html.locator('iframe[data-idle-html][sandbox=""]');
    const preview = frame.contentFrame().locator('body');
    await expect(preview).toContainText('Draft line one');
    await changeButton(html).click();
    await applyButton(html).click();
    await expect(dirtyRows(page)).toHaveCount(0);
    await changeButton(html).click();
    await html.locator('textarea').fill('<p onclick="test()">Changed</p>');
    await applyButton(html).click();
    await expect(preview).toHaveText('Changed');
    await expect(frame).toHaveAttribute('srcdoc', '<p>Changed</p>');
    await discardChanges(page, 1);
    await expect(preview).toContainText('Draft line one');
    await revertButton(html).click();
    await expect(page.frameLocator('#revert-confirm iframe[sandbox=""]').locator('body')).toHaveText('Inherited footer');
    await page.keyboard.press('Escape');
    await expect(revertButton(html)).toBeFocused();
    await revertButton(rowFor(page, 'custom_heading')).click();
    await expect(page.locator('[data-revert-html]')).toBeHidden();
    await page.locator('[data-revert-keep]').click();
    expect(await page.evaluate(() => history.length)).toBe(length + 1);
    await page.goBack();
    await expect(page).toHaveURL(previous);
});

test('first draft click posts once, then live saves each require their own confirmation', async ({ page }) => {
    const posts = await capturePosts(page);
    await applyLabel(page);
    await page.locator(draftSave).click();
    const draft = post('/settings/drafts/changes', labelFields);
    await expect.poll(() => posts).toEqual([draft]);
    await expectUnsavedWarning(page);

    const dialog = page.locator('#save-confirm');
    await page.locator(liveSave).click();
    await expect(dialog.locator('tbody .review-baseline-column')).toHaveText('Legal first name');
    await expect(dialog.locator('tbody .review-pending-column')).toHaveText('Given name');
    await page.keyboard.press('Escape');
    await expect(page.locator(liveSave)).toBeFocused();
    await expectUnsavedWarning(page);
    await page.locator(liveSave).press('Enter');
    await expect(page.locator('#confirm-save')).toBeFocused();
    expect(posts).toEqual([draft]);
    await page.locator('#confirm-save').click();
    const live = post('/settings/direct-save', labelFields);
    await expect.poll(() => posts).toEqual([draft, live]);
    await expectUnsavedWarning(page);
    await page.locator(liveSave).click();
    await expect(dialog).toBeVisible();
    expect(posts).toEqual([draft, live]);
});

test('an aborted draft POST keeps both mutations and restores the unload warning', async ({ page }) => {
    await page.route('**/settings/drafts/changes', route => route.abort('aborted'));
    const posts = await capturePosts(page);
    await revertButton(rowFor(page, 'dl_format')).click();
    await page.locator('[data-revert-affirm]').click();
    await applyLabel(page);
    const failed = page.waitForEvent('requestfailed', request => request.method() === 'POST');
    await page.locator(draftSave).click();
    await failed;
    const fields = [
        ...Object.entries(labelFields), ['Changes.Index', 'setting-25'], ['Changes[setting-25].Key', 'dl_format'],
        ['Changes[setting-25].Operation', 'RemoveOverride'], ['Changes[setting-25].Value', '']
    ].sort();
    await expectUnsavedWarning(page, 2);
    expect(posts).toEqual([{ path: '/settings/drafts/changes', fields }]);
    await page.locator('[data-review-pending]').click();
    await expect(page.locator('#save-confirm tbody .review-pending-column')).toHaveText(['Use Magnetic stripe from Main Library', 'Given name']);
});

test('cancelled submissions grant no approval for a later live save', async ({ page }) => {
    const posts = await capturePosts(page);
    await applyLabel(page);
    await page.locator(liveSave).click();
    await page.evaluate(() => document.addEventListener('submit', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
    }, { capture: true, once: true }));
    await page.locator('#confirm-save').click();
    await expectUnsavedWarning(page);
    await page.locator(liveSave).click();
    await expect(page.locator('#confirm-save')).toBeVisible();
    expect(posts).toEqual([]);
    await page.locator('#confirm-save').click();
    await expect.poll(() => posts).toEqual([post('/settings/direct-save', labelFields)]);
});

test('a cancelled draft POST and a validation-blocked live save keep navigation guarded', async ({ page }) => {
    const posts = await capturePosts(page);
    await applyLabel(page);
    await page.evaluate(() => document.addEventListener('submit', event => event.preventDefault(), { once: true }));
    await page.locator(draftSave).click();
    await expectUnsavedWarning(page);
    await page.locator(liveSave).click();
    await page.locator('#settings-form').evaluate(form => {
        const input = document.createElement('input');
        input.required = true;
        form.append(input);
    });
    await page.locator('#confirm-save').press('Enter');
    const blocker = page.locator('#settings-form :required');
    await expect(blocker).toBeFocused();
    await expectUnsavedWarning(page);
    await blocker.fill('valid');
    await page.locator(liveSave).click();
    await expect(page.locator('#confirm-save')).toBeFocused();
    expect(posts).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => posts).toEqual([post('/settings/direct-save', labelFields)]);
});

const invalidEmail = { key: 'welcome_email_from_address', token: 'setting-15', value: 'staff..test@example.test', message: 'Enter a valid email address.' };
const invalidLabel = { key: 'label.NameFirst', token: 'setting-28', value: '<invalid>', message: 'Labels must be single-line plain text without markup or control characters.' };

for (const { save, rejected, query, retained, status, hidden } of [
    { save: draftSave, rejected: [invalidLabel], query: 'first name', retained: 'first name', status: 'unsaved' },
    { save: liveSave, rejected: [invalidEmail], query: 'reset seconds', retained: '', status: 'all' },
    { save: draftSave, rejected: [invalidEmail, invalidLabel], query: 'welcome email', retained: '', status: 'unsaved' },
    { save: liveSave, rejected: [invalidEmail, invalidLabel], query: 'welcome email', retained: '', status: 'unsaved' },
    { save: liveSave, rejected: [invalidLabel], query: 'reset seconds', retained: '', status: 'draft' },
    { save: draftSave, rejected: [], query: 'reset seconds', retained: 'reset seconds', status: 'draft', hidden: true },
    { save: liveSave, rejected: [], query: 'reset seconds', retained: 'reset seconds', status: 'draft', hidden: true },
    { save: draftSave, rejected: [invalidEmail, invalidLabel], query: 'welcome email', retained: '', status: 'unsaved', hidden: true },
    { save: liveSave, rejected: [invalidEmail, invalidLabel], query: 'welcome email', retained: '', status: 'unsaved', hidden: true }
]) {
    const destination = save === draftSave ? '/settings/drafts/changes' : '/settings/direct-save';
    test(`validation redirect from ${destination} with ${status} filter reveals ${rejected.length} rows${hidden ? ' and an alert summary' : ''}`, async ({ page }) => {
        const redirect = '/settings?organizationId=12&formCode=registration';
        let body = markup;
        const message = 'Validation message for First name — Invalid operation.';
        if (hidden) {
            body = body.replace('</nav>', `</nav><div id="settings-validation-summary" class="validation-summary" role="alert" tabindex="-1"><div>${message}</div></div>`);
        }
        for (const { key, token, message } of rejected) {
            const start = body.indexOf(`data-setting-key="${key}"`);
            const header = body.indexOf('<div class="setting-value-header">', start);
            const error = `<p id="${token}-error" class="setting-validation-error" role="alert">${message}</p>`;
            body = body.slice(0, header) + error + body.slice(header).replace('class="setting-change"', `class="setting-change" aria-describedby="${token}-error"`);
        }
        // Playwright routes do not intercept the follow-up GET in a redirect chain.
        const server = createServer((request, response) => {
            if (request.method === 'POST') return response.writeHead(302, { Location: redirect }).end();
            const html = request.url === redirect ? body : markup;
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html.replace('http://fixture.test/', '/'));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        page.on('close', () => server.close());
        await page.route(origin + '/settings', route => route.continue());
        await page.route(origin + destination, route => route.continue());
        await page.route(origin + redirect, route => route.continue());
        await page.goto(origin + '/settings');
        const posts = await capturePosts(page);
        const fields = Object.entries(settingsFields);
        if (hidden) {
            const extra = { 'Changes.Index': 'hidden', 'Changes[hidden].Key': 'alert.NameFirst', 'Changes[hidden].Operation': 'invalid' };
            fields.push(...Object.entries(extra));
            await page.locator('#settings-form').evaluate((form, extra) => {
                for (const [name, value] of Object.entries(extra)) {
                    form.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value }));
                }
            }, extra);
        }
        for (const { key, token, value } of rejected) {
            const row = rowFor(page, key);
            await changeButton(row).click();
            await row.locator('input.setting-value').fill(value);
            await applyButton(row).click();
            fields.push(['Changes.Index', token], [`Changes[${token}].Key`, key], [`Changes[${token}].Operation`, 'Upsert'], [`Changes[${token}].Value`, value]);
        }
        const filter = page.locator('#setting-status-filter');
        const search = page.locator('#setting-search');
        await filter.selectOption(status);
        await search.fill(query);
        if (rejected.length) {
            await page.locator(save).click();
            if (save === liveSave) await page.locator('#confirm-save').click();
        } else {
            // The hidden group has no editor or enabled save action.
            await page.locator('#settings-form').evaluate((form: HTMLFormElement, url) => {
                form.action = url;
                form.submit();
            }, destination);
        }
        await expect(page).toHaveURL(origin + redirect);
        await expect(filter).toHaveValue(status === 'draft' ? 'draft' : 'all');
        await expect(search).toHaveValue(retained);
        expect(posts).toEqual([{ path: destination, fields: fields.sort() }]);
        await expect(dirtyRows(page)).toHaveCount(0);
        if (hidden) {
            const summary = page.locator('#settings-validation-summary[role=alert]');
            await expect(summary).toHaveText(message);
            await expect(rowFor(page, 'alert.NameFirst')).toHaveCount(0);
            if (!rejected.length) {
                await expect(summary).toBeFocused();
                await expect(summary).toBeInViewport();
                return;
            }
        }
        for (const { key, message } of rejected) {
            const row = rowFor(page, key);
            await expect(row.locator('[role=alert]')).toBeVisible();
            await expect(changeButton(row)).toHaveAccessibleDescription(message);
        }
        const first = rowFor(page, rejected[0].key);
        await expect(first.locator('[role=alert]')).toBeInViewport();
        await expect(changeButton(first)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(first.locator('input.setting-value')).toBeFocused();
    });
}

async function expectVisibleFocus(control: Locator) {
    await expect(control).toBeFocused();
    await expect(control).toBeInViewport({ ratio: 1 });
    await expect.poll(() => control.evaluate(element => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        const x = (left + right) / 2;
        const uncovered = [top + 2, (top + bottom) / 2, bottom - 2].every(y => element.contains(document.elementFromPoint(x, y)));
        const bar = document.querySelector('.settings-actions')!;
        return uncovered && (bar.hasAttribute('hidden') || bottom + 12 <= bar.getBoundingClientRect().top);
    }), { message: `Focus must be clear of the pending bar and hit-testable on ${control}` }).toBe(true);
}

test('a pointer press just above the pending bar does not move the button before click', async ({ page }) => {
    await applyLabel(page);
    await expectVisibleFocus(changeButton(rowFor(page, 'label.NameFirst')));
    const row = rowFor(page, 'show_dl_ips');
    const change = changeButton(row);
    const point = await change.evaluate(async button => {
        // Let the preceding focus scroll finish before positioning the pointer target.
        await new Promise(requestAnimationFrame);
        const bar = document.querySelector('.settings-actions')!;
        window.scrollBy(0, button.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + 1);
        const { left, right, bottom } = button.getBoundingClientRect();
        return { x: (left + right) / 2, y: bottom - 2 };
    });
    const onTarget = () => change.evaluate(async (button, { x, y }) => {
        await new Promise(requestAnimationFrame);
        const rect = button.getBoundingClientRect();
        const gap = document.querySelector('.settings-actions')!.getBoundingClientRect().top - rect.bottom;
        return gap >= 0 && gap <= 2 && Math.abs(rect.bottom - 2 - y) < 1 && button.contains(document.elementFromPoint(x, y));
    }, point);
    await page.mouse.move(point.x, point.y);
    expect(await onTarget(), 'Stable Change button just above the bar').toBe(true);
    await page.mouse.down();
    expect(await onTarget(), 'Pressed Change button stays under the pointer').toBe(true);
    await page.mouse.up();
    await expectVisibleFocus(row.locator('.ip-prefix-input').first());
});

for (const [width, height] of [[1280, 900], [1280, 720], [640, 360]]) {
    test(`IP prefix removal keeps focus visible with a shared draft and pending changes at ${width}x${height}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await applyLabel(page);
        await expect(page.locator('.settings-actions small')).toBeVisible();
        const row = rowFor(page, 'show_dl_ips');
        const inputs = row.locator('.ip-prefix-input');
        const remove = row.locator('.ip-prefix-remove');
        const add = row.locator('.ip-prefix-add');
        const binding = row.locator('.setting-value-binding');
        // Start near the bottom of the usable viewport and Tab into the editor.
        const summary = row.locator('summary').first();
        await summary.focus();
        await summary.evaluate(element => {
            const bar = document.querySelector('.settings-actions')!;
            const bottom = Math.min(innerHeight, bar.getBoundingClientRect().top);
            window.scrollBy(0, element.getBoundingClientRect().bottom - bottom + 24);
        });
        await page.keyboard.press('Tab');
        await expectVisibleFocus(changeButton(row));
        await page.keyboard.press('Enter');
        await expectVisibleFocus(inputs.first());
        await page.keyboard.press('Tab');
        await expectVisibleFocus(remove.first());
        await page.keyboard.press('Enter');
        await expectVisibleFocus(inputs);
        await expect(inputs).toHaveValue('192.168.');
        await expect(binding).toBeDisabled();
        await page.keyboard.press('Shift+Tab');
        await expectVisibleFocus(cancelButton(row));
        await page.keyboard.press('Shift+Tab');
        await expectVisibleFocus(applyButton(row));
        await page.keyboard.press('Enter');
        await expectVisibleFocus(changeButton(row));
        await expect(binding).toHaveValue('192.168.');

        await page.keyboard.press('Enter');
        await expectVisibleFocus(inputs);
        await page.keyboard.press('Tab');
        await expectVisibleFocus(remove);
        await page.keyboard.press('Tab');
        await expectVisibleFocus(add);
        await add.click();
        await expectVisibleFocus(inputs.last());
        await inputs.last().fill('172.16.');
        await page.keyboard.press('Tab');
        await expectVisibleFocus(remove.last());
        await page.keyboard.press('Space');
        await expectVisibleFocus(inputs);
        await expect(inputs).toHaveValue('192.168.');
        await page.keyboard.press('Tab');
        await expectVisibleFocus(remove);
        await page.keyboard.press('Enter');
        await expectVisibleFocus(add);
        await page.keyboard.press('Shift+Tab');
        await expectVisibleFocus(cancelButton(row));
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await expectVisibleFocus(add);
        await cancelButton(row).click();
        await page.locator('[data-edit-cancel-discard]').click();
        await expectVisibleFocus(changeButton(row));
        await expect(row.locator('[data-idle-text]')).toHaveText('192.168.');
        await expect(binding).toHaveValue('192.168.');

        await changeButton(row).click();
        await remove.click();
        await expectVisibleFocus(add);
        await discardChanges(page, 2);
        await expect(page.locator('.settings-actions')).toBeHidden();
        await expectVisibleFocus(page.locator('#settings-status'));
        await expect(row.locator('[data-idle-text]')).toHaveText('10., 192.168.');
        await expect(binding).toBeDisabled();
        await expect(binding).toHaveValue('10.;192.168.');
    });
}

test('Enter stays in temporary editors, while explicit draft removal submits only the chosen key', async ({ page }) => {
    const posts = await capturePosts(page);
    const label = rowFor(page, 'label.NameFirst');
    const input = label.locator('input.setting-value');
    await changeButton(label).click();
    await input.press('Enter');
    await expect(input).toBeFocused();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await input.fill('Temporary');
    await input.press('Enter');
    const ip = rowFor(page, 'show_dl_ips');
    await changeButton(ip).click();
    await ip.locator('.ip-prefix-add').click();
    await ip.locator('.ip-prefix-input').last().press('Enter');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect(posts).toEqual([]);

    await applyButton(label).click();
    const remove = rowFor(page, 'require.EmailAddress').locator('[name="settingKey"]');
    await remove.press('Enter');
    await page.locator('#unsaved-changes-dialog [data-dialog-cancel]').click();
    await expect(remove).toBeFocused();
    expect(posts).toEqual([]);
    await remove.click();
    await page.locator('[data-guard-discard]').click();
    await expect.poll(() => posts).toEqual([post('/settings/drafts/7/changes/remove', { ...settingsFields, settingKey: 'require.EmailAddress' })]);
});

test('publish and clean draft removal each post once to their own action', async ({ page }) => {
    const posts = await capturePosts(page);
    await rowFor(page, 'custom_form_footer_html').locator('[name="settingKey"]').click();
    const remove = post('/settings/drafts/7/changes/remove', { ...settingsFields, settingKey: 'custom_form_footer_html' });
    await expect.poll(() => posts).toEqual([remove]);
    await applyLabel(page);
    await page.locator('[data-open-dialog]').click();
    await page.locator('[data-guard-discard]').click();
    await expect(page.locator('#publish-draft-review')).toBeVisible();
    expect(posts).toEqual([remove]);
    await page.locator('#publish-draft-review [type="submit"]').click();
    await expect.poll(() => posts).toEqual([remove, post('/settings/drafts/7/commit', {
        __RequestVerificationToken: 'fixture', organizationId: '12', formCode: 'registration', ExpectedDraftRevision: '3'
    })]);
});

test('preview creation validates branch and confirms only live submitters even after discard or failed validation', async ({ page }) => {
    const posts = await capturePosts(page);
    const branch = page.locator('[name="OperationalBranchId"]');
    const safe = page.locator('[name="AllowLiveSubmission"][value="false"]');
    const live = page.locator('[name="AllowLiveSubmission"][value="true"]');
    const confirm = page.locator('[data-confirm-live-preview]');
    const preview = (mode: string) => post('/settings/drafts/7/preview-links', { ...scope, OperationalBranchId: '21', AllowLiveSubmission: mode });
    await safe.click();
    await expect(branch).toBeFocused();
    await branch.selectOption('21');
    await safe.click();
    await expect.poll(() => posts).toEqual([preview('false')]);
    await applyLabel(page);
    await live.click();
    await page.locator('[data-guard-discard]').click();
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(live).toBeFocused();
    await live.click();
    await branch.evaluate((select: HTMLSelectElement) => { select.value = ''; });
    await confirm.click();
    await expect(branch).toBeFocused();
    await branch.selectOption('21');
    await live.click();
    await expect(confirm).toBeVisible();
    expect(posts).toEqual([preview('false')]);
    await confirm.click();
    await expect.poll(() => posts).toEqual([preview('false'), preview('true')]);
});

test('replacing a safe link requires separate live confirmation after discarding edits', async ({ page }) => {
    const posts = await capturePosts(page);
    const replace = page.getByRole('button', { name: 'Replace with live link' });
    await applyLabel(page);
    await replace.click();
    await page.locator('[data-guard-discard]').click();
    await page.locator('#live-preview-confirm [data-dialog-cancel]').click();
    await expect(replace).toBeFocused();
    expect(posts).toEqual([]);
    await replace.click();
    await page.locator('[data-confirm-live-preview]').click();
    await expect.poll(() => posts).toEqual([post('/settings/preview-links/5/live-submission', {
        __RequestVerificationToken: 'fixture', allowLiveSubmission: 'true'
    })]);
});

test('replacing a live link posts false without a live confirmation', async ({ page }) => {
    const posts = await capturePosts(page);
    await page.getByRole('button', { name: 'Replace with safe link' }).press('Enter');
    await expect(page.locator('#live-preview-confirm')).toBeHidden();
    await expect.poll(() => posts).toEqual([post('/settings/preview-links/6/live-submission', {
        __RequestVerificationToken: 'fixture', allowLiveSubmission: 'false'
    })]);
});

for (const [key, token, source, displayed, edited] of [
    ['school_info_field_legend', 'setting-4', 'Primary school\r\ninformation', 'Primary schoolinformation', 'School'],
    ['welcome_email_from_address', 'setting-15', '  staff@example.test  ', 'staff@example.test', 'branch@example.test'],
    ['registration_uri', 'setting-16', '  https://example.test  ', 'https://example.test', 'https://branch.example.test']
]) {
    for (const baseline of ['customized', 'inherited', 'shared draft']) {
        test(`${key} preserves the ${baseline} source through native input normalization`, async ({ page }) => {
            const inherited = baseline === 'inherited';
            const draft = baseline === 'shared draft';
            const encoded = source.replace('\r\n', '&#xD;&#xA;');
            const fixtureKey = key === 'school_info_field_legend' ? 'custom_heading' : key;
            const index = markup.indexOf(`data-setting-key="${fixtureKey}"`);
            const original = markup.slice(markup.lastIndexOf('<details', index), markup.indexOf('</details>', index));
            const variant = original.replaceAll(fixtureKey, key)
                .replace(/data-baseline-value="[^"]*"/, `data-baseline-value="${inherited ? '' : encoded}"`)
                .replace(/data-inherited-value="[^"]*"/, `data-inherited-value="${inherited ? encoded : displayed}"`)
                .replace('data-baseline-mode="customize"', `data-baseline-mode="${inherited ? 'inherit' : 'customize'}"`)
                .replace('data-draft-change="false"', `data-draft-change="${draft}"`)
                .replaceAll('Customized here', draft ? 'Shared draft' : inherited ? 'Inherited from Main Library' : 'Customized here')
                .replace(/type="(text|email|url)" value="[^"]*"/, `type="$1" value="${encoded}"`);
            await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body: markup.replace(original, variant) }));
            await page.reload();

            const row = rowFor(page, key);
            const input = row.locator('input.setting-value');
            for (let pass = 0; pass < 2; pass++) {
                await changeButton(row).click();
                await expect(input).toHaveValue(displayed);
                await applyButton(row).click();
                await expect(dirtyRows(page)).toHaveCount(inherited ? 1 : 0);
            }
            if (inherited) {
                await expectSingleUpsert(page, token, key, source, 'Customize here: ' + source.trim());
            } else {
                await expect(row.locator('.setting-value-binding')).toBeDisabled();
                await applyLabel(page);
                await expectSingleUpsert(page, 'setting-28', 'label.NameFirst', 'Given name', 'Given name');
                await discardChanges(page, 1);
            }

            for (const value of [edited, '']) {
                await changeButton(row).click();
                await input.fill(value);
                await page.locator('#form-code-scope').selectOption('alternate');
                await expect(page.locator('#unsaved-changes-dialog')).toBeVisible();
                await page.keyboard.press('Escape');
                await applyButton(row).click();
                await expectSingleUpsert(page, token, key, value, (inherited ? 'Customize here: ' : '') + (value || 'Blank'));
            }
        });
    }
}

for (const [key, token, source, summary] of [
    ['show_dl_ips', 'setting-18', '10.; 192.0.2.', '10.;192.0.2.'],
    ['show_age_warning', 'setting-19', ' True ', 'Yes']
]) {
    test(`${key} keeps inherited spelling through Revert and repeated Apply`, async ({ page }) => {
        const body = markup.replace(new RegExp(`(data-setting-key="${key}"[^>]*data-inherited-value=)"[^"]*"`), `$1"${source}"`);
        await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body }));
        await page.reload();
        const row = rowFor(page, key);
        await revertButton(row).click();
        await page.locator('[data-revert-affirm]').click();
        for (let pass = 0; pass < 2; pass++) {
            await changeButton(row).click();
            await applyButton(row).click();
        }
        await expectSingleUpsert(page, token, key, source, summary);
    });
}

for (const [key, token, loaded, inherited, displayed] of [
    ['expiration_date_years', 'setting-30', '007', '+4', '4'],
    ['tax_rate', 'setting-17', '0.25', '1,000.25-', '-1000.25']
]) {
    test(`${key} retains loaded and inherited spellings across Apply`, async ({ page }) => {
        const row = rowFor(page, key);
        const input = row.getByRole('spinbutton');
        await changeButton(row).click();
        await expect(input).toHaveValue(loaded);
        await applyButton(row).click();
        await expect(dirtyRows(page)).toHaveCount(0);
        await revertButton(row).click();
        await page.locator('[data-revert-affirm]').click();
        for (let attempt = 0; attempt < 2; attempt++) {
            await changeButton(row).click();
            await expect(input).toHaveValue(displayed);
            await applyButton(row).click();
        }
        await expectSingleUpsert(page, token, key, inherited, inherited);
    });
}

for (const [key, token, clear] of [
    ['expiration_date_years', 'setting-30', false],
    ['expiration_date_years', 'setting-30', true],
    ['reset_seconds', 'setting-21', false]
] as const) {
    test(`${key} keeps typed +3 on repeated Apply${clear ? ' until explicitly cleared' : ''}`, async ({ page }) => {
        const row = rowFor(page, key);
        const input = row.getByRole('spinbutton');
        await changeButton(row).click();
        await input.fill('');
        await input.pressSequentially('+3');
        const typed = await input.inputValue();
        expect(typed).toMatch(/^\+?3$/);
        await applyButton(row).click();
        await changeButton(row).click();
        await expect(input).toHaveValue('3');
        if (clear) await input.fill('');
        await applyButton(row).click();
        await expectSingleUpsert(page, token, key, clear ? '' : typed, clear ? 'Blank' : typed);
    });
}

test('an incomplete native date guards navigation after rejected Apply until genuinely cleared', async ({ page }) => {
    const row = rowFor(page, 'nullable_expiration_date');
    const input = row.locator('input[type=date]');
    const scope = page.locator('#organization-scope');
    const dialog = page.locator('#unsaved-changes-dialog');
    await changeButton(row).click();
    await expect(input).toHaveValue('');
    const untouched = page.waitForRequest('**/context?*');
    await scope.selectOption('21');
    await untouched;
    await input.pressSequentially('12');
    await expect(input).toHaveValue('');
    expect(await input.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
    await applyButton(row).click();
    await expect(input).toBeFocused();
    await expect(row.locator('.setting-value-binding')).toBeDisabled();
    await scope.selectOption('21');
    await expect(dialog).toContainText('1 change');
    await page.keyboard.press('Escape');
    await expect(scope).toBeFocused();
    await expectUnsavedWarning(page, 0);
    await cancelButton(row).click();
    await page.locator('[data-edit-cancel-keep]').click();
    await expect(input).toBeFocused();
    expect(await input.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
    await input.fill('2027-12-31');
    await scope.selectOption('21');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await input.fill('');
    const cleared = page.waitForRequest('**/context?*');
    await scope.selectOption('21');
    await cleared;
    await expect(dialog).toBeHidden();
});

test('incomplete date counts for discard but stays out of Review and both native saves', async ({ page }) => {
    const row = rowFor(page, 'nullable_expiration_date');
    await changeButton(row).click();
    await page.keyboard.type('12');
    await applyLabel(page);
    await page.locator('[data-review-pending]').click();
    await expect(page.locator('#save-confirm tbody .review-pending-column')).toHaveText(['Given name']);
    await page.keyboard.press('Escape');
    await expectSingleUpsert(page, 'setting-28', 'label.NameFirst', 'Given name', 'Given name');
    await discardChanges(page, 2);
    await expect(page.locator('#settings-status')).toHaveText('Discarded 2 browser changes.');
    await changeButton(row).click();
    expect(await row.locator('input[type=date]').evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(true);
});

test('an incomplete optional number guards navigation until the entry is cleared', async ({ page }) => {
    const row = rowFor(page, 'add_to_record_set_id');
    const input = row.locator('input[type=number]');
    const scope = page.locator('#organization-scope');
    const dialog = page.locator('#unsaved-changes-dialog');
    const badInput = () => input.evaluate(el => (el as HTMLInputElement).validity.badInput);
    await changeButton(row).click();
    await expect(input).toHaveValue('');
    const untouched = page.waitForRequest('**/context?*');
    await page.locator('#form-code-scope').selectOption('alternate');
    await untouched;
    await expect(dialog).toBeHidden();

    await input.press('-');
    await expect(input).toHaveValue('');
    expect(await badInput()).toBe(true);
    await applyButton(row).click();
    await expect(input).toBeFocused();
    await expect(row.locator('.setting-value-binding')).toBeDisabled();
    await scope.selectOption('21');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(scope).toHaveValue('12');
    await expectUnsavedWarning(page, 0);
    expect(await badInput()).toBe(true);

    await input.press('End');
    await input.press('Backspace');
    await expect(input).toHaveValue('');
    expect(await badInput()).toBe(false);
    const cleared = page.waitForRequest('**/context?*');
    await scope.selectOption('21');
    await cleared;
    await expect(dialog).toBeHidden();
});

test('invalid temporary controls fail Apply but cannot block or enter unrelated saves', async ({ page }) => {
    const posts = await capturePosts(page);
    await applyLabel(page);
    const label = rowFor(page, 'label.NameFirst');
    await changeButton(label).click();
    await label.locator('input.setting-value').fill('Unapplied replacement');
    const email = rowFor(page, 'welcome_email_from_address');
    await changeButton(email).click();
    await email.locator('input[type=email]').fill('invalid');
    await applyButton(email).click();
    await expect(email.locator('input[type=email]')).toBeFocused();
    await expect(email.locator('.setting-value-binding')).toBeDisabled();
    const number = rowFor(page, 'add_to_record_set_id');
    await changeButton(number).click();
    await page.keyboard.press('-');
    await applyButton(number).click();
    await expect(number.locator('input[type=number]')).toBeFocused();
    const required = rowFor(page, 'require.EmailAddress');
    await changeButton(required).click();
    await required.locator('[value=true]').check();
    await page.locator(liveSave).click();
    await expect(page.locator('#save-confirm tbody tr')).toHaveCount(1);
    await expect(page.locator('#save-confirm tbody .review-pending-column')).toHaveText('Given name');
    await page.locator('#confirm-save').click();
    const live = post('/settings/direct-save', labelFields);
    await expect.poll(() => posts).toEqual([live]);
    await page.locator(draftSave).click();
    await expect.poll(() => posts).toEqual([live, post('/settings/drafts/changes', labelFields)]);
});

test('an unconfigured scanner needs a selection before Apply and stays out of unrelated saves', async ({ page }) => {
    const unconfigured = markup.replace(/data-inherited-summary="Magnetic stripe"[^>]*data-baseline-value="BARCODE"/,
        'data-has-inherited="false" data-inherited-value="" data-baseline-mode="inherit" data-baseline-value=""');
    await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body: unconfigured }));
    await page.reload();
    const posts = await capturePosts(page);
    const row = rowFor(page, 'dl_format');
    const select = row.locator('select');
    await expect(row.locator('[data-idle-text]')).toHaveText('Not configured');
    await changeButton(row).press('Enter');
    await expect(select).toHaveValue('');
    const untouched = page.waitForRequest('**/context?*');
    await page.locator('#form-code-scope').selectOption('alternate');
    await untouched;
    await applyButton(row).click();
    await expect(select).toBeFocused();
    await expect(row.locator('.setting-value-binding')).toBeDisabled();
    await expect(dirtyRows(page)).toHaveCount(0);

    await applyLabel(page);
    await page.locator(draftSave).click();
    await expect.poll(() => posts).toEqual([post('/settings/drafts/changes', labelFields)]);
    await select.selectOption('barcode');
    await applyButton(row).press('Enter');
    await expect(changeButton(row)).toBeFocused();
    await expect(row.locator('[data-idle-text]')).toHaveText('Barcode');
    await page.locator(liveSave).click();
    await page.locator('#confirm-save').click();
    await expect.poll(() => posts[1]?.fields).toEqual([
        ...Object.entries(labelFields), ['Changes.Index', 'setting-25'], ['Changes[setting-25].Key', 'dl_format'],
        ['Changes[setting-25].Operation', 'Upsert'], ['Changes[setting-25].Value', 'barcode']
    ].sort());
});

test('required numbers reject empty Apply while optional numbers can explicitly override with a blank', async ({ page }) => {
    const inherited = markup.replace(/(data-setting-key="add_to_record_set_id"[^>]*data-baseline-mode=)"customize"/, '$1"inherit"');
    await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body: inherited }));
    await page.reload();
    const posts = await capturePosts(page);
    for (const key of ['reset_seconds', 'tax_rate']) {
        const row = rowFor(page, key);
        await changeButton(row).click();
        const control = row.locator('input[type=number]');
        await control.fill('');
        await applyButton(row).click();
        await expect(control).toBeFocused();
        await expect(row.locator('.setting-value-binding')).toBeDisabled();
    }
    const optional = rowFor(page, 'add_to_record_set_id');
    await changeButton(optional).click();
    await expect(optional.locator('input[type=number]')).toHaveValue('2');
    await optional.locator('input[type=number]').fill('');
    await applyButton(optional).click();
    await expect(changeButton(optional)).toBeFocused();
    await page.locator(draftSave).click();
    await expect.poll(() => posts).toEqual([post('/settings/drafts/changes', {
        ...settingsFields, 'Changes.Index': 'setting-22', 'Changes[setting-22].Key': 'add_to_record_set_id',
        'Changes[setting-22].Operation': 'Upsert', 'Changes[setting-22].Value': ''
    })]);
});

test('scanner format matches catalog options case-insensitively and preserves unchanged values', async ({ page }) => {
    const posts = await capturePosts(page);
    const row = rowFor(page, 'dl_format');
    await changeButton(row).click();
    await expect(row.locator('select')).toHaveValue('barcode');
    await row.locator('select').selectOption('magstripe');
    await row.locator('select').selectOption('barcode');
    await applyButton(row).click();
    await expect(dirtyRows(page)).toHaveCount(0);
    await expect(row.locator('.setting-value-binding')).toHaveValue('BARCODE');
    await revertButton(row).click();
    await page.locator('[data-revert-affirm]').click();
    await changeButton(row).click();
    await expect(row.locator('select')).toHaveValue('magstripe');
    await applyButton(row).click();
    await expect(row.locator('[data-idle-text]')).toHaveText('Magnetic stripe');
    await page.locator(draftSave).click();
    await expect.poll(() => posts).toEqual([post('/settings/drafts/changes', {
        ...settingsFields, 'Changes.Index': 'setting-25', 'Changes[setting-25].Key': 'dl_format',
        'Changes[setting-25].Operation': 'Upsert', 'Changes[setting-25].Value': 'Magstripe'
    })]);
});

test('returning to the loaded scanner option across Applies drops it from the POST', async ({ page }) => {
    const posts = await capturePosts(page);
    const row = rowFor(page, 'dl_format');
    await changeButton(row).click();
    await row.locator('select').selectOption('magstripe');
    await applyButton(row).click();
    await expect(dirtyRows(page)).toHaveCount(1);
    await changeButton(row).press('Enter');
    await expect(row.locator('select')).toBeFocused();
    await row.locator('select').selectOption('barcode');
    await applyButton(row).press('Enter');
    await expect(changeButton(row)).toBeFocused();
    await expect(dirtyRows(page)).toHaveCount(0);
    await expect(row.locator('.setting-value-binding')).toHaveValue('BARCODE');
    await expect(row.locator('.setting-value-binding')).toBeDisabled();
    await applyLabel(page);
    await page.locator(draftSave).click();
    await expect.poll(() => posts).toEqual([post('/settings/drafts/changes', labelFields)]);
});

test('unsaved filter restores visible focus when Apply or Revert removes the row', async ({ page }) => {
    const filter = page.locator('#setting-status-filter');
    await applyLabel(page);
    const inherited = rowFor(page, 'drivers_license_button_text');
    await changeButton(inherited).click();
    await applyButton(inherited).click();
    await filter.selectOption('unsaved');
    const label = rowFor(page, 'label.NameFirst');
    await changeButton(label).click();
    await label.locator('input.setting-value').fill('First name');
    await applyButton(label).press('Enter');
    await expect(label).toBeHidden();
    await expect(filter).toBeFocused();
    await revertButton(inherited).click();
    await page.locator('[data-revert-affirm]').press('Enter');
    await expect(inherited).toBeHidden();
    await expect(filter).toBeFocused();
});

test('image Cancel returns focus to a visible control before and after selection', async ({ page }) => {
    const row = rowFor(page, 'header_image_asset_id');
    await changeButton(row).click();
    await cancelButton(row).click();
    await page.keyboard.press('Escape');
    const choose = row.locator('.image-choose-another');
    await expect(choose).toBeVisible();
    await expect(choose).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(cancelButton(row)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(choose).toBeFocused();
    await page.route('**/settings/assets/upload', route => route.fulfill({ json: { assetId: 42 } }));
    await row.locator('.image-file').setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: Buffer.from('png') });
    await expect(row.locator('.image-upload-status')).toContainText('ready');
    await expectUnsavedWarning(page, 0);
    await cancelButton(row).click();
    await page.locator('[data-edit-cancel-keep]').click();
    await expect(choose).toBeFocused();
    await cancelButton(row).click();
    await page.locator('[data-edit-cancel-discard]').click();
    await expect(changeButton(row)).toBeFocused();
    await expect(row.locator('.summary-value')).toHaveAttribute('title', 'library-header.png');
    await expect(row.locator('[data-idle-image-file]')).toHaveText('library-header.png');
    await expect(dirtyRows(page)).toHaveCount(0);
});

test('overlapping replacements retain the last staged image and release superseded object URLs', async ({ page }) => {
    const posts = await capturePosts(page);
    const uploads: Route[] = [];
    await page.route('**/settings/assets/upload', route => { uploads.push(route); });
    const revoked = await page.evaluateHandle(() => {
        const urls: string[] = [];
        const revoke = URL.revokeObjectURL;
        URL.revokeObjectURL = url => {
            urls.push(url);
            revoke(url);
        };
        return urls;
    });
    const row = rowFor(page, 'header_image_asset_id');
    const upload = async (name: string) => {
        const count = uploads.length;
        await row.locator('.image-file').setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.from('png') });
        await expect.poll(() => uploads.length).toBe(count + 1);
        const url = await row.locator('.image-pending-preview').getAttribute('src');
        expect(url).toMatch(/^blob:/);
        return url!;
    };
    await changeButton(row).click();
    const first = await upload('first.png');
    await uploads[0].fulfill({ json: { assetId: 77 } });
    await expect(row.locator('.image-upload-status')).toContainText('ready');
    const second = await upload('second.png');
    const third = await upload('third.png');
    await applyButton(row).click();
    await expect(dirtyRows(page)).toHaveCount(0);
    await page.locator('[name="OperationalBranchId"]').selectOption('21');
    await page.locator('[name="AllowLiveSubmission"][value="false"]').click();
    await expect(row.locator('.image-choose-another')).toBeFocused();
    expect(posts).toEqual([]);
    await uploads[2].fulfill({ status: 400, json: { error: 'Invalid image' } });
    await expect(row.locator('.image-upload-status')).toContainText('first.png remains selected');
    const late = page.waitForEvent('requestfinished', request => request.url().endsWith('/assets/upload'));
    await uploads[1].fulfill({ json: { assetId: 88 } });
    await late;
    await expect(row.locator('.image-pending-preview')).toHaveAttribute('src', first);
    await applyButton(row).click();
    await expect(row.locator('[data-idle-image-file]')).toHaveText('first.png');
    await expect(row.locator('[data-idle-image-preview]')).toHaveAttribute('src', first);
    expect(await revoked.jsonValue()).toEqual([second, third]);
    await page.locator(draftSave).click();
    await expect.poll(() => posts).toEqual([post('/settings/drafts/changes', {
        ...settingsFields, 'Changes.Index': 'setting-26', 'Changes[setting-26].Key': 'header_image_asset_id',
        'Changes[setting-26].Operation': 'Upsert', 'Changes[setting-26].Value': '77'
    })]);
    await discardChanges(page, 1);
    expect(await revoked.jsonValue()).toEqual([second, third, first]);
});

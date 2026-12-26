/**
 * The TV layout and its focus rules, driven with remote-control keys in Chromium.
 * The Android bridge is emulated, so OK on a channel "opens" the built-in player.
 *
 *   node tests/tv-layout.mjs [--url http://127.0.0.1:43330] [--provider http://127.0.0.1:43331] [--shots dir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, expect } = require('@playwright/test');

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf(name);
    return i === -1 ? def : args[i + 1];
};
const BASE = opt('--url', 'http://127.0.0.1:43330');
const PROVIDER = opt('--provider', 'http://127.0.0.1:43331');
const SHOTS = opt(
    '--shots',
    join(dirname(fileURLToPath(import.meta.url)), 'shots')
);
mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(10000);

const requests = [];
await page.exposeFunction('__posted', (message) => {
    const [method, id, request] = JSON.parse(message);
    if (method === 'playNative') requests.push({ id, request });
});
await page.addInitScript(() => {
    window.TvShell = { postMessage: (message) => window.__posted(message) };
    window.iptvnatorAndroidPlaybackEnabled = true;
    window.iptvnatorAndroidPlaybackAuto = true;
    window.iptvnatorAndroidScopedCheckpoints = true;
});

const key = async (name, times = 1) => {
    for (let i = 0; i < times; i++) {
        await page.keyboard.press(name);
        await page.waitForTimeout(150);
    }
};
const back = () => page.evaluate(() => window.__tvShell.back());
const focused = page.locator(':focus');
const rail = (name) =>
    page.locator('.app-rail').getByRole('link', { name, exact: true });
const category = (name) =>
    page.locator('.context-panel [data-category-id]').filter({ hasText: name });
const openSection = async (name) => {
    await rail(name).focus();
    await key('Enter');
};
/** The built-in player closes with this result. */
const playerCloses = (result) =>
    page.evaluate(
        ([id, detail]) => {
            window.dispatchEvent(
                new CustomEvent('iptvnator:android-playback-result', {
                    detail: {
                        id,
                        result: {
                            positionMs: 0,
                            durationMs: 0,
                            playedMs: 5000,
                            started: true,
                            ...detail,
                        },
                    },
                })
            );
        },
        [requests.at(-1).id, result]
    );
const played = () =>
    requests.map(({ request }) => request.title ?? request.url);

try {
    console.log('1. the add-source form: Down ends on its main button');
    await page.goto(BASE + '/workspace/sources');
    await page.getByRole('button', { name: 'Add Xtream', exact: true }).click();
    const dialog = page.locator('mat-dialog-container');
    await dialog.locator('#title').fill('Synthetic portal');
    await dialog.locator('#serverUrl').fill(PROVIDER);
    await dialog.locator('#username').fill('user');
    await dialog.locator('#password').fill('pass');
    const submit = dialog.getByRole('button', {
        name: 'Add source',
        exact: true,
    });
    for (
        let i = 0;
        i < 12 &&
        !(await submit.evaluate((el) => el === document.activeElement));
        i++
    )
        await key('ArrowDown');
    await expect(submit).toBeFocused();
    await key('Enter');
    await expect(dialog).toBeHidden();
    await expect(rail('Live TV')).toBeVisible();

    console.log('2. a labelled menu and no keyboard hints');
    await expect(page.locator('html')).toHaveClass(/tv-layout/);
    await expect(rail('Live TV').locator('.rail-label')).toBeVisible();
    await expect(page.locator('.command-trigger__shortcut')).toBeHidden();

    console.log(
        '3. live TV: categories, then channels, then the built-in player'
    );
    await openSection('Live TV');
    await key('ArrowRight');
    await expect(focused).toHaveAttribute('data-category-id', /.+/);
    await category('Sports').focus();
    await key('Enter');
    await expect(focused).toContainText('Sports Channel 1');
    const list = page.locator('app-live-stream-layout > .sidebar');
    await page.screenshot({ path: join(SHOTS, 'tv-layout-live.png') });
    await key('Enter');
    await expect.poll(played).toEqual(['Sports Channel 1']);
    await expect(
        page.locator(
            'app-live-stream-layout > .content-container > .video-player'
        )
    ).toBeHidden();
    expect((await list.boundingBox()).width).toBeGreaterThan(600);

    console.log(
        '4. channel changes follow in the list; Back returns to the same channel'
    );
    await playerCloses({ zap: 1 });
    await expect.poll(played).toEqual(['Sports Channel 1', 'Sports Channel 2']);
    await playerCloses({});
    await expect(focused).toContainText('Sports Channel 2');
    await key('Enter');
    await expect.poll(() => requests.length).toBe(3);
    await playerCloses({});
    await expect(focused).toContainText('Sports Channel 2');

    console.log(
        '5. Left goes to the category, then to the section on screen; Up and Down stay in the menu'
    );
    await key('ArrowLeft');
    await expect(focused).toHaveAttribute('data-category-id', /.+/);
    await expect(focused).toContainText('Sports');
    await key('ArrowLeft');
    await expect(rail('Live TV')).toBeFocused();
    await key('ArrowDown', 12);
    expect(await focused.evaluate((el) => !!el.closest('.app-rail'))).toBe(
        true
    );
    await expect(focused).toContainText('Settings');

    await page.locator('app-playlist-switcher button').first().focus();
    await key('ArrowDown');
    expect(await focused.evaluate((el) => !!el.closest('.context-panel'))).toBe(
        true
    );

    console.log(
        '6. OK on the selected category enters it instead of clearing it'
    );
    await category('Sports').focus();
    await key('Enter');
    await expect(focused).toContainText('Sports Channel');
    await expect(category('Sports')).toHaveAttribute('aria-current', 'true');

    console.log(
        '7. a film the built-in player cannot open plays in the web player'
    );
    await openSection('Movies');
    await category('Action').focus();
    await key('Enter');
    await expect(category('Action')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('mat-card').first()).toContainText('Action');
    await key('ArrowRight');
    await expect(focused).toContainText('Action Movie 1');
    const film = await focused.getAttribute('data-catalog-focus-key');
    await key('Enter');
    const play = page.locator('app-portal-detail-shell .play-btn');
    await expect(play).toBeFocused();
    await expect(page.locator('.app-rail')).toBeHidden();
    await expect(page.locator('.context-panel')).toBeHidden();
    await page.screenshot({ path: join(SHOTS, 'tv-layout-movie.png') });
    const before = requests.length;
    await key('Enter');
    await expect.poll(() => requests.length).toBe(before + 1);
    await expect(page.locator('app-portal-detail-shell video')).toHaveCount(0);
    await playerCloses({ started: false, failed: true });
    await expect(
        page.locator('app-portal-detail-shell app-web-player-view')
    ).not.toHaveAttribute('data-native-playback', '');
    await expect(
        page.locator('app-portal-detail-shell video').first()
    ).toBeAttached();

    console.log('8. Back returns to the film that was opened');
    await back();
    await expect(play).toBeFocused();
    await back();
    await expect(focused).toHaveAttribute('data-catalog-focus-key', film);

    console.log('9. Manage categories starts on the first category');
    await page
        .locator('.context-panel')
        .getByRole('button', { name: 'Manage categories' })
        .focus();
    await key('Enter');
    await expect(
        page.locator('.category-item [data-tv-initial] input')
    ).toBeFocused();
    await back();
    await expect(page.locator('mat-dialog-container')).toBeHidden();

    console.log(
        '10. search starts in the field; Down reaches the results; Back returns to the one opened'
    );
    await openSection('Advanced search');
    const field = page.locator('#workspace-shell-search-input');
    await expect(field).toBeFocused();
    await key('Enter');
    await page.keyboard.type('Comedy Movie');
    const result = page
        .locator('app-search-results .results-grid')
        .getByText('Comedy Movie 1', { exact: true });
    await expect(result).toBeVisible();
    await key('ArrowDown');
    await key('ArrowRight');
    const opened = await focused.innerText();
    await key('Enter');
    await expect(play).toBeFocused();
    await back();
    await expect.poll(() => focused.innerText().catch(() => '')).toBe(opened);
    await key('ArrowUp', 2);
    await expect(field).toBeFocused();
    console.log('tv-layout: all checks passed');
} catch (error) {
    await page.screenshot({ path: join(SHOTS, 'tv-layout-failure.png') });
    console.error(error);
    process.exitCode = 1;
} finally {
    await browser.close();
}

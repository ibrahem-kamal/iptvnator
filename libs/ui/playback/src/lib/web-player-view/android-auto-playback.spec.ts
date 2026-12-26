import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ParentalLockService } from '@iptvnator/services';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';
import {
    ANDROID_PLAYBACK_REOPEN_EVENT,
    AndroidAutoPlayback,
} from './android-auto-playback';
import { AndroidTvPlayback } from './android-tv-playback';

@Component({ template: '' })
class RenderHost {}

const channel = (name: string): ResolvedPortalPlayback => ({
    streamUrl: `https://media.example.test/${name}.m3u8`,
    title: `Synthetic ${name}`,
    isLive: true,
});
const movie: ResolvedPortalPlayback = {
    streamUrl: 'https://media.example.test/synthetic-movie.mp4',
    title: 'Synthetic movie',
    isLive: false,
};

function setup(
    initial: ResolvedPortalPlayback,
    options: { auto?: boolean; allowed?: boolean; settled?: boolean } = {}
) {
    const parentalLock = signal(false);
    TestBed.configureTestingModule({
        providers: [
            {
                provide: ParentalLockService,
                useValue: { enabled: parentalLock },
            },
        ],
    });
    const postMessage = vi.fn();
    Object.assign(window, {
        TvShell: { postMessage },
        iptvnatorAndroidPlaybackEnabled: true,
        iptvnatorAndroidPlaybackAuto: options.auto ?? true,
        iptvnatorAndroidScopedCheckpoints: true,
    });
    const fixture = TestBed.createComponent(RenderHost);
    const playback = signal(initial);
    const settled = signal(options.settled ?? true);
    const continues = signal(false);
    const token = signal(Symbol());
    const closed = vi.fn();
    const live = computed(() => playback().isLive === true);
    const { native, auto } = TestBed.runInInjectionContext(() => {
        const native = new AndroidTvPlayback(
            () => playback().streamUrl,
            token,
            signal(1),
            () => undefined,
            () => undefined,
            () => undefined,
            () => token.set(Symbol())
        );
        const auto = new AndroidAutoPlayback({
            native,
            allowed: signal(options.allowed ?? true),
            item: computed(() => playback().streamUrl),
            settled,
            playback,
            live,
            startTime: signal(0),
            captions: signal(false),
            continues,
            surface: document.createElement('div'),
            returnToWeb: () => native.returnToWeb(),
            closed,
        });
        return { native, auto };
    });
    const flush = () => fixture.detectChanges();
    const opened = () =>
        postMessage.mock.calls
            .map(([message]) => JSON.parse(message as string))
            .filter(([command]) => command === 'playNative');
    const reply = (result: object | null) => {
        window.dispatchEvent(
            new CustomEvent('iptvnator:android-playback-result', {
                detail: {
                    id: opened().at(-1)?.[1],
                    result: result && {
                        positionMs: 0,
                        durationMs: 0,
                        playedMs: 5000,
                        started: true,
                        ...result,
                    },
                },
            })
        );
        flush();
        flush();
    };
    flush();
    return {
        auto,
        native,
        playback,
        settled,
        continues,
        token,
        parentalLock,
        closed,
        flush,
        opened,
        reply,
    };
}

describe('Automatic native playback on a TV', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        for (const name of [
            'TvShell',
            'iptvnatorAndroidPlaybackEnabled',
            'iptvnatorAndroidPlaybackAuto',
            'iptvnatorAndroidScopedCheckpoints',
        ])
            Reflect.deleteProperty(window, name);
    });

    it('opens a picked channel natively and keeps the web engine off after Back', () => {
        const t = setup(channel('one'));
        expect(t.opened()).toHaveLength(1);
        expect(t.opened()[0][2]).toMatchObject({
            live: true,
            automatic: true,
            title: 'Synthetic one',
        });
        t.reply({});
        expect(t.opened()).toHaveLength(1);
        expect(t.auto.holds()).toBe(true);
        expect(t.closed).not.toHaveBeenCalled();
    });

    it('opens the next channel after a channel change', () => {
        const t = setup(channel('one'));
        t.reply({});
        t.playback.set(channel('two'));
        t.flush();
        expect(t.opened()).toHaveLength(2);
        expect(t.opened()[1][2].url).toContain('two');
    });

    it('reopens the same channel when the remote asks for it', () => {
        const t = setup(channel('one'));
        const ask = () =>
            !window.dispatchEvent(
                new Event(ANDROID_PLAYBACK_REOPEN_EVENT, { cancelable: true })
            );
        expect(ask()).toBe(false);
        t.reply({});
        expect(ask()).toBe(true);
        t.flush();
        expect(t.opened()).toHaveLength(2);
    });

    it.each([
        ['cannot decode it', { failed: true }],
        ['is not available', null],
    ])('hands over to the web engine when the player %s', (_, result) => {
        const t = setup(channel('one'));
        t.reply(result);
        expect(t.auto.holds()).toBe(false);
        expect(t.native.suspended()).toBe(false);
        expect(t.opened()).toHaveLength(1);
    });

    it('does not retry in the web engine after the viewer left an error', () => {
        const t = setup(channel('one'));
        t.reply({ failed: true, dismissed: true });
        expect(t.auto.holds()).toBe(true);
    });

    it('closes a movie after Back and after its end', () => {
        const t = setup(movie);
        t.reply({});
        expect(t.closed).toHaveBeenCalledTimes(1);
        TestBed.resetTestingModule();
        const ended = setup(movie);
        ended.reply({ ended: true });
        expect(ended.closed).toHaveBeenCalledTimes(1);
    });

    it('keeps the player for the next episode only when the episode ended', () => {
        const t = setup(movie);
        t.continues.set(true);
        t.reply({ ended: true });
        expect(t.closed).not.toHaveBeenCalled();
    });

    it('waits for format detection, without starting a web engine', () => {
        const t = setup(channel('one'), { settled: false });
        expect(t.opened()).toHaveLength(0);
        expect(t.auto.holds()).toBe(true);
        t.settled.set(true);
        t.flush();
        expect(t.opened()).toHaveLength(1);
    });

    it('starts a session lost to a rebuilt playback once more, then uses the web engine', () => {
        const t = setup(channel('one'));
        t.token.set(Symbol());
        t.flush();
        t.flush();
        expect(t.opened()).toHaveLength(2);
        t.token.set(Symbol());
        t.flush();
        t.flush();
        expect(t.opened()).toHaveLength(2);
        expect(t.auto.holds()).toBe(false);
    });

    it('leaves touch layouts and the mini player to the web engine', () => {
        const touch = setup(channel('one'), { auto: false });
        expect(touch.auto.holds()).toBe(false);
        expect(touch.opened()).toHaveLength(0);
        TestBed.resetTestingModule();
        const mini = setup(channel('one'), { allowed: false });
        expect(mini.auto.holds()).toBe(false);
        expect(mini.opened()).toHaveLength(0);
    });

    it('leaves playback to the web engine under parental controls', () => {
        const t = setup(channel('one'));
        t.reply({});
        t.parentalLock.set(true);
        expect(t.auto.holds()).toBe(false);
    });
});

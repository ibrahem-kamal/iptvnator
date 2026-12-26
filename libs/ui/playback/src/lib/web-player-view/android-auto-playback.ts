import {
    DOCUMENT,
    DestroyRef,
    computed,
    effect,
    inject,
    linkedSignal,
    untracked,
    type Signal,
} from '@angular/core';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';
import type { SeriesPlaybackNavigation } from '../portal-inline-player/series-playback-navigation';
import type { AndroidTvPlayback } from './android-tv-playback';

/** Cancelable request from the remote layer: OK on the item that already played. */
export const ANDROID_PLAYBACK_REOPEN_EVENT =
    'iptvnator:android-playback-reopen';

/** `done`: watched natively and closed. `web`: the web engine has taken over. */
type AutoPhase = 'idle' | 'open' | 'done' | 'web';

interface AndroidAutoPlaybackOptions {
    readonly native: AndroidTvPlayback;
    /** Off for hosts that continue a stream the web player already runs. */
    readonly allowed: Signal<boolean>;
    /** The item the user picked. Link renewals and format retries keep it. */
    readonly item: Signal<string>;
    /** False while the source format is still being detected. */
    readonly settled: Signal<boolean>;
    readonly playback: Signal<ResolvedPortalPlayback>;
    readonly live: Signal<boolean>;
    readonly startTime: Signal<number>;
    readonly captions: Signal<boolean>;
    /** The host starts another episode when this one ends. */
    readonly continues: () => boolean;
    readonly surface: HTMLElement;
    readonly returnToWeb: () => void;
    /** Back from a video on demand: the page it was started from is next. */
    readonly closed: () => void;
}

/** The player view this belongs to. */
interface AndroidAutoPlaybackView {
    readonly androidPlayback: AndroidTvPlayback;
    readonly nativeAutoOpen: Signal<boolean>;
    readonly playbackSessionKey: Signal<string>;
    readonly playback: Signal<ResolvedPortalPlayback | null>;
    readonly streamUrl: Signal<string>;
    readonly resolvedPlayback: Signal<ResolvedPortalPlayback>;
    readonly resolvedIsLive: Signal<boolean>;
    readonly effectiveStartTime: Signal<number>;
    readonly showCaptions: Signal<boolean>;
    readonly seriesNavigation: Signal<SeriesPlaybackNavigation | null>;
    readonly fullscreenSurface: HTMLElement;
    readonly recoveryActions: { readonly returnToWeb: () => void };
    readonly nativePlaybackClosed: { emit(): void };
}

/**
 * Starts each picked item in the built-in Android player on a TV. The web
 * engine is the fallback: it takes over when the native player cannot play the
 * item, and stays in charge of everything that player does not accept.
 */
export class AndroidAutoPlayback {
    private readonly phase = linkedSignal<string, AutoPhase>({
        source: () => this.options.item(),
        computation: () => 'idle',
    });
    /** The native player owns this item: do not start a web engine for it. */
    readonly holds = computed(
        () =>
            this.phase() !== 'web' &&
            this.options.allowed() &&
            this.options.native.automatic() &&
            this.options.native.canOpen(this.options.playback())
    );
    static of(
        view: AndroidAutoPlaybackView,
        formats: {
            readonly busy: () => boolean;
            readonly pending: () => boolean;
        }
    ): AndroidAutoPlayback {
        return new AndroidAutoPlayback({
            native: view.androidPlayback,
            allowed: view.nativeAutoOpen,
            item: computed(
                () =>
                    `${view.playbackSessionKey()}|${view.playback()?.streamUrl ?? view.streamUrl()}`
            ),
            settled: computed(() => !formats.busy() && !formats.pending()),
            playback: view.resolvedPlayback,
            live: view.resolvedIsLive,
            startTime: view.effectiveStartTime,
            captions: view.showCaptions,
            continues: () => view.seriesNavigation()?.autoplayEnabled === true,
            surface: view.fullscreenSurface,
            returnToWeb: () => view.recoveryActions.returnToWeb(),
            closed: () => view.nativePlaybackClosed.emit(),
        });
    }

    private webReturns = 0;
    private lostItem = '';

    constructor(private readonly options: AndroidAutoPlaybackOptions) {
        const window = inject(DOCUMENT).defaultView;
        const { native } = options;
        if (!window || !native.isShell) return;
        effect(() => {
            if (this.phase() === 'idle' && options.settled() && this.holds())
                untracked(() => this.open());
        });
        effect(() => {
            const outcome = native.outcome();
            if (outcome?.automatic) untracked(() => this.settle(outcome));
        });
        effect(() => {
            const returns = native.webReturns();
            const lost = this.phase() === 'open' && !native.suspended();
            untracked(() => this.follow(returns, lost));
        });
        const reopen = (event: Event) => {
            if (this.phase() !== 'done' || !this.holds()) return;
            event.preventDefault();
            this.open();
        };
        window.addEventListener(ANDROID_PLAYBACK_REOPEN_EVENT, reopen);
        inject(DestroyRef).onDestroy(() =>
            window.removeEventListener(ANDROID_PLAYBACK_REOPEN_EVENT, reopen)
        );
    }

    private open(): void {
        const o = this.options;
        this.phase.set('open');
        o.native.open(
            o.playback(),
            o.live(),
            o.startTime(),
            o.captions(),
            o.surface,
            false,
            true
        );
    }

    private settle(outcome: { usable: boolean; ended: boolean }): void {
        if (this.phase() !== 'open') return;
        const { live, continues, closed, returnToWeb } = this.options;
        if (!outcome.usable) {
            returnToWeb();
            return;
        }
        this.phase.set('done');
        if (!live() && !(outcome.ended && continues())) closed();
    }

    private follow(returns: number, lost: boolean): void {
        if (returns !== this.webReturns) {
            this.webReturns = returns;
            if (this.phase() !== 'idle') this.phase.set('web');
        } else if (lost) {
            // The host rebuilt the playback under a running session: start it
            // again once, then leave the item to the web engine.
            const item = this.options.item();
            this.phase.set(this.lostItem === item ? 'web' : 'idle');
            this.lostItem = item;
        }
    }
}

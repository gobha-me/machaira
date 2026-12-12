import type { ComputedRef, InjectionKey, ShallowRef } from 'vue'

export type ReaderPlaybackState = 'listen' | 'start' | 'retry' | 'replay' | 'resume' | 'pause'
export type ListenState = ReaderPlaybackState | 'cancel'
export type PlaybackUnavailable = 'chapter-error' | 'scheduled-reading' | 'no-voice' | 'no-verses'

/** The reader owns the audio session and its lifecycle. The shell can control
 * that same session without creating a second player or a separate Listen route. */
export interface ReaderPlayback {
  state: ComputedRef<ReaderPlaybackState>
  unavailable: ComputedRef<PlaybackUnavailable | null>
  available: ComputedRef<boolean>
  toggle: () => void
  stop: () => void
}

export const readerPlaybackKey: InjectionKey<ShallowRef<ReaderPlayback | null>> = Symbol('readerPlayback')

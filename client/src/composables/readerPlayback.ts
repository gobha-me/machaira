import type { ComputedRef, InjectionKey, ShallowRef } from 'vue'

/** The reader owns the audio session and its lifecycle. The shell can control
 * that same session without creating a second player or a separate Listen route. */
export interface ReaderPlayback {
  label: ComputedRef<string>
  available: ComputedRef<boolean>
  toggle: () => void
  stop: () => void
}

export const readerPlaybackKey: InjectionKey<ShallowRef<ReaderPlayback | null>> = Symbol('readerPlayback')

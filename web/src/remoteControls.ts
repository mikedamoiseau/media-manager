import type { NowPlaying } from './types.ts';

/**
 * The Remote's buttons that show for what plays: what Kodi says works (a live stream doesn't seek, nor pause without
 * time-shift; a radio station has no subtitles and one audio track). Nothing said, or nothing playing: all of them.
 */
export function controlsFor(np: Pick<NowPlaying, 'active' | 'canSeek' | 'canPause' | 'speed' | 'subtitleCount' | 'audioCount'> | null | undefined) {
  if (!np?.active) return { seek: true, pause: true, subtitles: true, audio: true };
  return {
    seek: np.canSeek !== false,
    // Paused: play stays.
    pause: np.canPause !== false || np.speed === 0,
    subtitles: np.subtitleCount !== 0,
    audio: np.audioCount === undefined || np.audioCount > 1,
  };
}

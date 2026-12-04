// Filo artwork is optional (#222): it lives in src/brand/filo under its own all-rights-reserved
// LICENSE, and a fork or the open-source export may delete that directory. Everything that shows
// the mascot goes through this module so a missing file degrades to a neutral placeholder.
export const MOODS = ['calm', 'happy', 'think', 'curious', 'celebrate', 'puzzled', 'sleepy', 'shy'] as const
export type Mood = typeof MOODS[number]

/** Maps `../brand/filo/<mood>.svg` style glob keys to their URLs; unknown files are ignored. */
export function mascotUrls(files: Record<string, string>): Partial<Record<Mood, string>> {
  const urls: Partial<Record<Mood, string>> = {}
  for (const [file, url] of Object.entries(files)) {
    const mood = /\/([a-z]+)\.svg$/.exec(file)?.[1]
    if (mood && (MOODS as readonly string[]).includes(mood) && typeof url === 'string' && url) urls[mood as Mood] = url
  }
  return urls
}

/** The requested mood, else calm, else null (render the placeholder). */
export function pickMascot(urls: Partial<Record<Mood, string>>, mood: Mood): string | null {
  return urls[mood] ?? urls.calm ?? null
}

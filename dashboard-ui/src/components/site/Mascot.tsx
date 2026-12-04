import { Folder } from 'lucide-react'
import { mascotUrls, pickMascot, type Mood } from '@/mascot'

// Resolved at build time; an empty map when src/brand/filo has been removed (see its LICENSE).
// Node tests have no Vite glob; a missing call degrades to the placeholder, same as a missing file.
const urls = mascotUrls(filoFiles())
function filoFiles(): Record<string, string> {
  try { return import.meta.glob('../../brand/filo/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string> }
  catch { return {} }
}

/** Filo in one of the interface moods, or a neutral placeholder when the artwork is absent. */
export function Mascot({ mood = 'calm', size = 48, label, className = '' }: { mood?: Mood; size?: number; label?: string; className?: string }) {
  const src = pickMascot(urls, mood)
  if (!src) return <span role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={`inline-flex shrink-0 items-center justify-center rounded-[28%] bg-muted text-muted-foreground ${className}`} style={{ width: size, height: size }}><Folder style={{ width: size * 0.45, height: size * 0.45 }} /></span>
  return <img src={src} alt={label ?? ''} width={size} height={size} draggable={false} className={`shrink-0 select-none ${className}`} />
}

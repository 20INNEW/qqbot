import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
type Theme = 'light' | 'dark' | 'system'
/** --background of each theme (index.css), for the browser's status bar and toolbar. */
const THEME_COLOR = { light: '#fbf7ef', dark: '#15161c' } as const
const valid = (value: string | null): Theme => value === 'light' || value === 'dark' ? value : 'system'
const ThemeContext = createContext<{ theme: Theme; resolvedTheme: 'light' | 'dark'; setTheme: (theme: string) => void }>({ theme: 'system', resolvedTheme: 'light', setTheme: () => {} })
// Executed from the content-hashed application module: no inline script or origin nonce.
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, update] = useState<Theme>(() => { try { return valid(localStorage.getItem('theme')) } catch { return 'system' } })
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const resolvedTheme = theme === 'system' ? systemDark ? 'dark' : 'light' : theme
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const change = () => setSystemDark(media.matches)
    const storage = (event: StorageEvent) => { if (event.key === 'theme') update(valid(event.newValue)) }
    media.addEventListener('change', change); window.addEventListener('storage', storage)
    return () => { media.removeEventListener('change', change); window.removeEventListener('storage', storage) }
  }, [])
  useEffect(() => {
    document.documentElement.classList.remove('light', 'dark'); document.documentElement.classList.add(resolvedTheme)
    // A theme picked on the page wins over the OS scheme the two <meta> tags in index.html follow.
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = THEME_COLOR[resolvedTheme]
  }, [resolvedTheme])
  const setTheme = (value: string) => { const next = valid(value); update(next); try { localStorage.setItem('theme', next) } catch { /* restricted storage still permits this tab's theme */ } }
  return <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>{children}</ThemeContext.Provider>
}
export const useTheme = () => useContext(ThemeContext)

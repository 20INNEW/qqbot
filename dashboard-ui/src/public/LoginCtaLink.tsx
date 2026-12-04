import type { MouseEvent, ReactNode } from 'react'
import type { LoginCtaSource } from './analytics.ts'
import { followLoginCta } from './login-cta.ts'

/** Login anchor shared by the homepage guide, the top bar, the side-layout footer and the
 * used-up question prompt. The attribute is what the capture listener reads; the onClick covers
 * a click that never reaches that listener. */
export function LoginCtaLink({ source, href, className, children }: {
  source: LoginCtaSource
  href: string
  className?: string
  children: ReactNode
}) {
  const go = (event: MouseEvent<HTMLAnchorElement>) => { followLoginCta(source, href, event) }
  return <a href={href} data-login-cta={source} onClick={go} className={className}>{children}</a>
}

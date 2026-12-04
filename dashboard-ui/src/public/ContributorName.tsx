import type { Contributor } from '@/types'
import { contributorHref } from './route'
import { LevelBadge } from './LevelBadge'

/** A contributor's name wherever one is shown (#734): a link to their page only when they turned
 * attribution on, otherwise the pseudonym as plain text. Anything shown next to a name goes here. */
export function ContributorName({ person, className = '' }: { person: Contributor; className?: string }) {
  const name = person.profile
    ? <a href={contributorHref(person.profile)} className={`font-bold text-link ${className}`}>{person.name}</a>
    : <span className={`text-foreground ${className}`}>{person.name}</span>
  // #741: the level badge rides on the name, so every place that shows a contributor shows it.
  return person.level ? <span className="inline-flex flex-wrap items-center gap-x-1.5">{name}<LevelBadge level={person.level} /></span> : name
}

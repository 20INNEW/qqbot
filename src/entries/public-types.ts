import type { Entry } from './entry-rules.js';

export interface PublicEntry {
  /** Canonical `/a/<id>-<slug>` (#794). Same as gateway/worker/public-entries-route.js. */
  id: string;
  path: string;
  title: string;
  conclusion: string;
  points: string[];
  type: Entry['type'];
  discussion: Entry['discussion'];
  topic: { id: string; name: string } | null;
  step: number | null;
  stepName: string | null;
  asOf: string;
  mayExpire: boolean;
  featured: boolean;
  sourceIds: string[];
  relatedIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicEntryDetail extends PublicEntry {
  revisions: { at: string; summary: string }[];
}

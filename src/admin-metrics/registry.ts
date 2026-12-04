import { groupSection } from './group.js';
import { healthSection } from './health.js';
import { modelSection } from './model.js';
import { qaSection } from './qa.js';
import type { MetricSection } from './section.js';
import { usersSection } from './users.js';

export type { MetricSection } from './section.js';

/**
 * Sections of GET /api/admin/metrics (#1087).
 * Another part of this route adds a section by importing it and adding one line below.
 * The route file, the date check and the response envelope stay as they are.
 */
export const SECTIONS: Readonly<Record<string, MetricSection>> = {
  qa: qaSection,
  group: groupSection,
  model: modelSection,
  health: healthSection,
  users: usersSection,
};

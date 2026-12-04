import type { Viewer } from './viewer.js';
export function forceViewer(request: Request, viewer: Viewer): Request;
export function forcedViewerOf(request: Request): Viewer | undefined;

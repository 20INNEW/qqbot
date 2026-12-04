export interface KnowledgeItem {
  id: string;
  createdAt: string;
  kind: 'qa' | 'discussion' | 'reference';
  topic: string;
  summary: string;
  confidence: 'high' | 'low';
  sourceRefs: Array<{ id: string; t: string; speaker: string }>;
}

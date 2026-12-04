/**
 * #1203: vector clustering for the weekly knowledge-gap board, and the embedder behind it. Pure apart from the Workers AI
 * call in `workersAiEmbedder`. The vectors are bge-m3 (`@cf/baai/bge-m3`), the same model #1059's hybrid retrieval uses, so a
 * phrase that clusters here is a phrase the search side would also treat as close.
 */

/** Embeds texts in order; null when the model is unavailable, so the caller falls back to the keyword board. */
export type Embedder = (texts: readonly string[]) => Promise<number[][] | null>;

/** The slice of the Workers AI binding this module uses. */
export interface AiLike { run(model: string, input: { text: string[] }): Promise<unknown> }

export const EMBED_MODEL = "@cf/baai/bge-m3";
const EMBED_BATCH = 50;

/**
 * Two phrasings are the same topic at or above this cosine. A starting value for staging; the real-data spot check
 * is what tunes it. Lower merges more.
 */
export const CLUSTER_THRESHOLD = 0.72;

export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** Batches the texts through bge-m3. Any failure or malformed answer is null: the board then clusters by keyword. */
export function workersAiEmbedder(ai: AiLike | undefined): Embedder | null {
  if (!ai) return null;
  return async (texts) => {
    const out: number[][] = [];
    try {
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const part = texts.slice(i, i + EMBED_BATCH);
        const result = (await ai.run(EMBED_MODEL, { text: [...part] })) as { data?: unknown };
        const data = result?.data;
        if (!Array.isArray(data) || data.length !== part.length) return null;
        for (const row of data) {
          if (!Array.isArray(row) || row.length === 0 || !row.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
          out.push(row as number[]);
        }
      }
    } catch { return null; }
    return out;
  };
}

/**
 * Greedy centroid clustering, deterministic: items are taken in order of weight (heaviest first, then text), each joins the
 * existing cluster whose centroid it is closest to when that is at least `threshold`, otherwise it starts one. Returns
 * the cluster index of every item, in the input order.
 */
export function clusterVectors(items: ReadonlyArray<{ text: string; weight: number; vector: readonly number[] }>, threshold = CLUSTER_THRESHOLD): number[] {
  const order = items.map((_, i) => i).sort((x, y) => items[y].weight - items[x].weight || (items[x].text < items[y].text ? -1 : items[x].text > items[y].text ? 1 : 0));
  const centroids: number[][] = [];
  const members: number[] = [];
  const assigned = new Array<number>(items.length).fill(-1);
  for (const i of order) {
    let best = -1, bestSim = threshold;
    for (let c = 0; c < centroids.length; c++) {
      const sim = cosine(items[i].vector, centroids[c]);
      if (sim >= bestSim && (best === -1 || sim > bestSim)) { best = c; bestSim = sim; }
    }
    if (best === -1) {
      centroids.push([...items[i].vector]);
      members.push(1);
      assigned[i] = centroids.length - 1;
    } else {
      // Running mean of the member vectors, so a late arrival moves the centre only a little.
      const n = members[best]++;
      for (let d = 0; d < centroids[best].length; d++) centroids[best][d] = (centroids[best][d] * n + items[i].vector[d]) / (n + 1);
      assigned[i] = best;
    }
  }
  return assigned;
}

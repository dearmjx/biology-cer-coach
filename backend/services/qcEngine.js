/**
 * Industrial QC (SPC) Engine:
 * - Thai Character 3-gram Jaccard Similarity (detects copied / identical answers >= 0.80)
 * - Connected-Component Duplicate Cluster Assignment (DUP-01, DUP-02, ...)
 * - True Levenshtein Edit Distance Ratio (Draft 1 vs Final Draft -> flags No Revision < 5%)
 * - LCL / UCL Speeding, Paste & Tab-Blur Flagging + Traffic-Light Status
 */

export function toCharNgrams(text, n = 3) {
  const clean = (text || '').replace(/\s+/g, '').toLowerCase();
  const grams = new Set();
  if (clean.length < n) {
    if (clean.length > 0) grams.add(clean);
    return grams;
  }
  for (let i = 0; i <= clean.length - n; i++) {
    grams.add(clean.slice(i, i + n));
  }
  return grams;
}

export function jaccard3GramSimilarity(textA, textB) {
  const a = toCharNgrams(textA, 3);
  const b = toCharNgrams(textB, 3);
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return Number((inter / (a.size + b.size - inter)).toFixed(4));
}

/**
 * Memory-efficient Myers/Wagner-Fischer Levenshtein distance (O(min(m, n)) space)
 * Works accurately on Thai Unicode code points.
 */
export function levenshteinDistance(strA, strB) {
  const a = Array.from((strA || '').trim());
  const b = Array.from((strB || '').trim());
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;

  let prev = new Array(short.length + 1);
  let curr = new Array(short.length + 1);
  for (let j = 0; j <= short.length; j++) prev[j] = j;

  for (let i = 1; i <= long.length; i++) {
    curr[0] = i;
    const chL = long[i - 1];
    for (let j = 1; j <= short.length; j++) {
      const cost = chL === short[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[short.length];
}

export function computeEditRatio(draft1, finalDraft) {
  const a = (draft1 || '').trim();
  const b = (finalDraft || '').trim();
  const maxLen = Math.max(Array.from(a).length, Array.from(b).length);
  if (maxLen === 0) return 0;
  const dist = levenshteinDistance(a, b);
  return Number((dist / maxLen).toFixed(3));
}

/**
 * Pairwise Thai 3-gram Jaccard similarity + connected-component clustering (>= threshold).
 * Input: [{ session_id, student_code, text }]
 * Output: Map<session_id, { maxSimilarity, matchedWith, clusterId }>
 */
export function detectSimilarityClusters(submissions, threshold = 0.80) {
  const valid = submissions.filter((s) => (s.text || '').trim().length >= 30);
  const n = valid.length;
  const parent = Array.from({ length: n }, (_, i) => i);

  function find(x) {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  }

  const maxSim = new Array(n).fill(0);
  const matchedWith = new Array(n).fill(null);
  const edges = [];

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const sim = jaccard3GramSimilarity(valid[i].text, valid[j].text);
      if (sim > maxSim[i]) {
        maxSim[i] = sim;
        matchedWith[i] = valid[j].student_code || valid[j].session_id;
      }
      if (sim > maxSim[j]) {
        maxSim[j] = sim;
        matchedWith[j] = valid[i].student_code || valid[i].session_id;
      }
      if (sim >= threshold) {
        union(i, j);
        edges.push({ a: valid[i].session_id, b: valid[j].session_id, similarity: sim });
      }
    }
  }

  // Group components of size >= 2
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(i);
  }

  const clusterIds = new Array(n).fill(null);
  let clusterNum = 1;
  for (const members of groups.values()) {
    if (members.length >= 2) {
      const id = `DUP-${String(clusterNum++).padStart(2, '0')}`;
      for (const idx of members) clusterIds[idx] = id;
    }
  }

  const resultMap = new Map();
  for (let i = 0; i < n; i++) {
    resultMap.set(valid[i].session_id, {
      maxSimilarity: Number(maxSim[i].toFixed(3)),
      matchedWith: maxSim[i] >= threshold ? matchedWith[i] : null,
      clusterId: clusterIds[i],
    });
  }
  return { bySession: resultMap, edges };
}

export function evaluateQcFlags({
  step1Sec,
  step2Sec,
  pasteBlocked,
  tabBlurCount,
  totalBlurSec,
  editRatio,
  maxSimilarity,
}) {
  const flags = [];
  if (typeof step1Sec === 'number' && step1Sec > 0 && step1Sec < 45) flags.push('FLAG_FAST_S1');
  if (typeof step2Sec === 'number' && step2Sec > 0 && step2Sec < 25) flags.push('FLAG_FAST_S2');
  if ((pasteBlocked || 0) >= 2) flags.push('FLAG_PASTE');
  if ((tabBlurCount || 0) >= 3 || (totalBlurSec || 0) >= 60) flags.push('FLAG_TAB_BLUR');
  if (typeof editRatio === 'number' && editRatio < 0.05) flags.push('FLAG_NO_REV');
  if (typeof maxSimilarity === 'number' && maxSimilarity >= 0.80) flags.push('FLAG_DUP');
  return flags;
}

export function computeTrafficLight(flags = []) {
  const critical = new Set(['FLAG_DUP', 'FLAG_PASTE', 'FLAG_NO_REV']);
  if (flags.some((f) => critical.has(f)) || flags.length >= 2) return 'red';
  if (flags.length === 1) return 'yellow';
  return 'green';
}

export function computeSpcStats(values = []) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (nums.length === 0) return { n: 0, mean: 0, sd: 0, lcl: 0, ucl: 0 };
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const variance = nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / nums.length;
  const sd = Math.sqrt(variance);
  return {
    n: nums.length,
    mean: Number(mean.toFixed(1)),
    sd: Number(sd.toFixed(1)),
    lcl: Number(Math.max(0, mean - 2 * sd).toFixed(1)),
    ucl: Number((mean + 2 * sd).toFixed(1)),
  };
}

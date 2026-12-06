import type { WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isAbortLike } from './errors.ts';
import { normalizeHostname, registrableDomain } from './host.ts';
import { joinURL, requestJSON, isHTTPURL } from './http.ts';
import { resolveKeyCandidates, shouldRotateKey } from './keyring.ts';

interface EmbeddingSettings {
  siliconflow: {
    embeddingsEnabled: boolean;
    baseURL: string;
    apiKeyEnv?: string;
    embeddingModel?: string;
  };
  requestTimeoutMs: number;
}

type KeyResolver = (reference: string | undefined) => Promise<string | undefined>;

interface EmbeddingItem {
  index?: number;
  embedding?: unknown;
}

interface EmbeddingsResponse {
  data?: EmbeddingItem[];
}

function cosine(left: readonly number[], right: readonly number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function hostnameLength(url: string): number | undefined {
  try {
    return normalizeHostname(new URL(url).hostname).length;
  } catch {
    return undefined;
  }
}

export class SiliconFlowEmbeddings {
  declare settings: () => EmbeddingSettings;
  declare resolveKey: KeyResolver;

  constructor({ settings, resolveKey }: { settings: () => EmbeddingSettings; resolveKey: KeyResolver }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
  }

  available(): boolean {
    const config = this.settings().siliconflow;
    return config.embeddingsEnabled === true && isHTTPURL(config.baseURL);
  }

  async ready(): Promise<boolean> {
    const config = this.settings().siliconflow;
    return (await resolveKeyCandidates(this.resolveKey, config.apiKeyEnv)).length > 0;
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][] | undefined> {
    const settings = this.settings();
    const config = settings.siliconflow;
    if (!config.embeddingsEnabled || !isHTTPURL(config.baseURL) || texts.length === 0) return undefined;
    const apiKeys = await resolveKeyCandidates(this.resolveKey, config.apiKeyEnv);
    if (apiKeys.length === 0) return undefined;
    for (const apiKey of apiKeys) {
      try {
        const { data } = await requestJSON<EmbeddingsResponse>(joinURL(config.baseURL, '/embeddings'), {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
          },
          body: {
            model: config.embeddingModel,
            input: texts,
            encoding_format: 'float',
          },
          signal,
          timeoutMs: settings.requestTimeoutMs,
          provider: 'SiliconFlow',
          operation: 'embeddings',
        });
        const items = Array.isArray(data?.data) ? data.data : [];
        const vectors: number[][] = [];
        for (let index = 0; index < texts.length; index += 1) {
          const item = items.find((entry) => entry?.index === index) ?? items[index];
          if (!Array.isArray(item?.embedding)) return undefined;
          vectors.push(item.embedding);
        }
        return vectors;
      } catch (error) {
        if (isAbortLike(error)) throw error;
        if (!shouldRotateKey(error)) return undefined;
      }
    }
    return undefined;
  }

  async dedupe(sources: WebSearchSource[], threshold: number, signal?: AbortSignal): Promise<WebSearchSource[]> {
    if (sources.length < 2) return sources;
    const texts = sources.map((source) => {
      const title = typeof source.title === 'string' ? source.title : '';
      const excerpt = source.summary ?? source.snippet ?? '';
      return `${title}\n${excerpt}`.trim() || source.url;
    });
    const vectors = await this.embed(texts, signal);
    if (vectors === undefined) return sources;

    const kept: WebSearchSource[] = [];
    const keptVectors: number[][] = [];
    const keptLengths: Array<number | undefined> = [];
    for (let index = 0; index < sources.length; index += 1) {
      const source = sources[index];
      const vector = vectors[index];
      const domain = registrableDomain(source.url);
      let duplicate = -1;
      if (domain !== undefined) {
        for (let previous = 0; previous < kept.length; previous += 1) {
          if (registrableDomain(kept[previous].url) !== domain) continue;
          if (cosine(vector, keptVectors[previous]) >= threshold) {
            duplicate = previous;
            break;
          }
        }
      }
      if (duplicate === -1) {
        kept.push(source);
        keptVectors.push(vector);
        keptLengths.push(hostnameLength(source.url));
        continue;
      }
      const length = hostnameLength(source.url);
      const keptLength = keptLengths[duplicate];
      if (length !== undefined && keptLength !== undefined && length < keptLength) {
        kept[duplicate] = source;
        keptVectors[duplicate] = vector;
        keptLengths[duplicate] = length;
      }
    }
    return kept;
  }
}

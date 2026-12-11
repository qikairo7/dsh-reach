import type { XClient } from './client.ts';
import { cursorOf, item, tweetResults } from './normalize.ts';
import { quote } from './py.ts';
import { X_HOST } from './profile.ts';

const SEARCH_PRODUCT: Record<string, string> = { general: 'Top', latest: 'Latest' };

interface SearchWorkOptions {
  cursor?: string;
  product?: string;
  count?: number;
  signal?: AbortSignal;
}

interface SearchTweetsOptions {
  query: string;
  sort?: string;
  cursor?: string;
  count?: number;
  signal?: AbortSignal;
}

export function searchWork(
  client: XClient,
  query: string,
  { cursor, product = 'Top', count = 20, signal }: SearchWorkOptions = {},
): ReturnType<XClient['graphqlPostQuery']> {
  const variables: Record<string, unknown> = { rawQuery: query, count };
  if (cursor) variables.cursor = cursor;
  variables.querySource = 'typed_query';
  variables.product = product;
  variables.withGrokTranslatedBio = true;
  variables.withQuickPromoteEligibilityTweetFields = false;
  return client.graphqlPostQuery('SearchTimeline', variables, {
    referer: `${X_HOST}/search?q=${quote(query)}&src=typed_query`,
    signal,
  });
}

export async function searchTweets(client: XClient, { query, sort = 'general', cursor, count = 20, signal }: SearchTweetsOptions) {
  const product = Object.prototype.hasOwnProperty.call(SEARCH_PRODUCT, sort) ? SEARCH_PRODUCT[sort] : 'Top';
  const response = await searchWork(client, query, { cursor, product, count, signal });
  const results = tweetResults(response).map(item);
  const next = cursorOf(response, 'Bottom');
  return { query, results, cursor: next && next !== cursor ? next : null };
}

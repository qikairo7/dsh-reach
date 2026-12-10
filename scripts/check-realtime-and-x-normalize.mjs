#!/usr/bin/env node

import { parseFxQuery, realtimeSearch } from '../src/realtime.ts';
import { cursorOf, item as normalizeItem } from '../src/tools/x/normalize.ts';
import { equal, ok, same, withRecordingFetch } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });

const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const responderOf =
  (...steps) =>
  (_url, _init, index) => {
    const step = steps[index];
    if (step === undefined) throw new Error(`unexpected upstream call #${index + 1}`);
    return step;
  };

function hangingResponse(_url, init) {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    const fail = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal?.aborted === true) fail();
    else signal?.addEventListener('abort', fail, { once: true });
  });
}

const SHANGHAI = { results: [{ name: '上海', latitude: 31.22222, longitude: 121.45806, timezone: 'Asia/Shanghai' }] };

const photo = (overrides = {}) => ({
  type: 'photo',
  id_str: 'p1',
  media_url_https: 'https://pbs.twimg.com/media/p1.jpg',
  original_info: { width: 1200, height: 800 },
  ...overrides,
});

const tweet = (legacy, extra = {}) => ({ rest_id: '1900000000000000001', legacy, ...extra });

invariant('C390', () => {
  same(parseFxQuery('美元兑人民币汇率'), { base: 'USD', target: 'CNY' }, 'two currencies must keep the order they are written in');
  same(parseFxQuery('欧元兑美元汇率'), { base: 'EUR', target: 'USD' }, 'the first written currency must be the base');
  same(parseFxQuery('美元汇率'), { base: 'USD', target: 'CNY' }, 'a lone USD must quote against CNY');
  same(parseFxQuery('人民币汇率'), { base: 'CNY', target: 'USD' }, 'a lone CNY must quote against USD');
  same(parseFxQuery('韩元兑人民币汇率'), { base: 'KRW', target: 'CNY' }, 'a less common currency must still be recognised');
  same(parseFxQuery('瑞士法郎兑卢布汇率'), { base: 'CHF', target: 'RUB' }, 'two less common currencies must keep their order');
  same(parseFxQuery('USD/CNY 汇率'), { base: 'USD', target: 'CNY' }, 'the code form must parse like the Chinese names');
  same(parseFxQuery('人民币兑人民币汇率'), { base: 'CNY', target: 'USD' }, 'the same currency written twice must collapse into one quote');
  equal(parseFxQuery('汇率'), undefined, 'a query naming no currency must not invent a pair');
  equal(parseFxQuery('上海明天天气'), undefined, 'a weather query must not parse as a currency query');
});

invariant('C391', async () => {
  const forecast = {
    daily: {
      time: ['2026-12-10', '2026-12-11'],
      weathercode: [3, 95],
      temperature_2m_min: [3, null],
      temperature_2m_max: [8, 12.5],
      precipitation_probability_max: [10, 80],
    },
  };
  const { calls, value } = await withRecordingFetch(() => realtimeSearch('上海明天天气', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response(SHANGHAI), response(forecast)),
  });
  ok(
    calls[0].url.startsWith('https://geocoding-api.open-meteo.com/v1/search?name=%E4%B8%8A%E6%B5%B7'),
    `geocode url lost the city: ${calls[0].url}`,
  );
  ok(calls[0].url.includes('language=zh'), `geocode url lost the language: ${calls[0].url}`);
  ok(
    calls[1].url.includes('latitude=31.22222') && calls[1].url.includes('longitude=121.45806'),
    `forecast url lost the resolved place: ${calls[1].url}`,
  );
  ok(calls[1].url.includes('timezone=Asia%2FShanghai'), `forecast url lost the place timezone: ${calls[1].url}`);
  ok(calls[1].url.includes('forecast_days=5'), `forecast url lost the five-day window: ${calls[1].url}`);
  equal(value.sources.length, 1, 'a forecast must answer with exactly one source');
  const [source] = value.sources;
  equal(source.url, 'https://open-meteo.com/', `a forecast must cite Open-Meteo: ${String(source.url)}`);
  equal(source.title, '上海天气预报（Open-Meteo）', `a forecast title must name the resolved city: ${String(source.title)}`);
  ok(
    /^上海 2026-12-11 天气预报：雷暴，气温 —~12\.5°C，降水概率 80%。数据时间：.+（Open-Meteo）$/u.test(source.snippet),
    `the tomorrow summary is not the forecast shape: ${String(source.snippet)}`,
  );
  equal(source.snippet, source.summary, 'the snippet and the summary must carry the same sentence');
  equal(value.truncated, false, 'a realtime answer is never truncated');
});

invariant('C392', async () => {
  const oneDay = { daily: { time: ['2026-12-10'], weathercode: [777], temperature_2m_min: [], temperature_2m_max: [] } };
  const dayAfter = await withRecordingFetch(() => realtimeSearch('北京后天天气', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ results: [{ name: '北京', latitude: 39.9042, longitude: 116.4074 }] }), response(oneDay)),
  });
  ok(dayAfter.calls[1].url.includes('timezone=auto'), `a place without a timezone must ask for auto: ${dayAfter.calls[1].url}`);
  ok(
    dayAfter.value.sources[0].snippet.startsWith('北京 2026-12-10 天气预报：天气状况未知，气温 —~—°C，降水概率 —%。'),
    `a short forecast must clamp to its last day and keep the unknown markers: ${dayAfter.value.sources[0].snippet}`,
  );
  const noCode = { daily: { time: ['2026-12-10'], weathercode: [], temperature_2m_min: [1], temperature_2m_max: [2] } };
  const plain = await withRecordingFetch(() => realtimeSearch('北京天气', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ results: [{ name: '北京', latitude: 39.9042, longitude: 116.4074 }] }), response(noCode)),
  });
  ok(plain.value.sources[0].snippet.includes('天气状况未知'), `a missing weather code must say so: ${plain.value.sources[0].snippet}`);
});

invariant('C393', async () => {
  const geocodeMiss = await withRecordingFetch(() => realtimeSearch('上海天气', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ results: [] })),
  });
  equal(geocodeMiss.value, undefined, 'a geocode miss must fall through to the normal search instead of throwing');
  const emptyDays = await withRecordingFetch(() => realtimeSearch('上海天气', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response(SHANGHAI), response({ daily: { time: [] } })),
  });
  equal(emptyDays.value, undefined, 'a forecast without any day must fall through to the normal search');
  const noDaily = await withRecordingFetch(() => realtimeSearch('上海天气', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response(SHANGHAI), response({ latitude: 31.2 })),
  });
  equal(noDaily.value, undefined, 'a forecast without a daily block must fall through to the normal search');
});

invariant('C394', async () => {
  const { calls, value } = await withRecordingFetch(() => realtimeSearch('美元兑人民币汇率', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ result: 'success', rates: { EUR: 0.9 } }), response({ rates: { CNY: 7.2 }, date: '2026-12-09' })),
  });
  ok(calls[1].url.startsWith('https://api.frankfurter.app/latest?from=USD&to=CNY'), `the fallback url lost the pair: ${calls[1].url}`);
  equal(value.sources[0].url, 'https://www.frankfurter.app/', `a fallback answer must cite Frankfurter: ${String(value.sources[0].url)}`);
  equal(value.sources[0].title, 'USD→CNY 汇率（实时）', `a fallback title must keep the pair: ${String(value.sources[0].title)}`);
  equal(
    value.sources[0].snippet,
    '1 USD = 7.2 CNY；数据时间：2026-12-09（Frankfurter）',
    `a fallback sentence must name its source: ${String(value.sources[0].snippet)}`,
  );
  equal(
    value.sources[0].publishedAt,
    '2026-12-09T00:00:00.000Z',
    `a fallback date must become the published time: ${String(value.sources[0].publishedAt)}`,
  );
});

invariant('C395', async () => {
  const { calls, value } = await withRecordingFetch(() => realtimeSearch('美元兑人民币汇率', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ error: 'maintenance' }, 503), response({ rates: { CNY: 7.3 }, date: '2026-12-08' })),
  });
  equal(calls.length, 2, `a broken primary must still end at the fallback: ${calls.map((call) => call.url).join(', ')}`);
  equal(
    value.sources[0].snippet,
    '1 USD = 7.3 CNY；数据时间：2026-12-08（Frankfurter）',
    `a broken primary must be answered by the fallback: ${String(value.sources[0].snippet)}`,
  );
});

invariant('C396', async () => {
  const bothMiss = await withRecordingFetch(() => realtimeSearch('美元兑人民币汇率', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ rates: {} }), response({ rates: {} })),
  });
  equal(bothMiss.value, undefined, 'when the primary and the fallback both lack the target the query must fall through');
  const badDate = await withRecordingFetch(() => realtimeSearch('美元兑人民币汇率', { requestTimeoutMs: 1000 }), {
    responder: responderOf(response({ rates: {} }), response({ rates: { CNY: 7.1 }, date: 'not a date' })),
  });
  ok(
    Math.abs(Date.now() - Date.parse(badDate.value.sources[0].publishedAt)) < 5000,
    `an unparsable update date must fall back to now: ${String(badDate.value.sources[0].publishedAt)}`,
  );
  ok(
    badDate.value.sources[0].snippet.endsWith('数据时间：not a date（Frankfurter）'),
    `an unparsable update date must still be quoted: ${String(badDate.value.sources[0].snippet)}`,
  );
});

invariant('C397', async () => {
  const { value } = await withRecordingFetch(
    async () => {
      const controller = new AbortController();
      const pending = realtimeSearch('美元兑人民币汇率', { requestTimeoutMs: 30_000 }, controller.signal);
      setTimeout(() => controller.abort(new DOMException('caller cancelled', 'AbortError')), 5);
      try {
        return await pending;
      } catch (error) {
        return error;
      }
    },
    { responder: hangingResponse },
  );
  equal(
    value?.code,
    'WEB_ABORTED',
    'a caller cancellation during the rate lookup must surface as WEB_ABORTED instead of looking like no data',
  );
});

invariant('C398', () => {
  const result = normalizeItem(tweet({ extended_entities: { media: [photo()] }, full_text: 'photo tweet' }));
  equal(result.kind, 'image', `a photo tweet must normalize as an image post: ${String(result.kind)}`);
  same(
    result.media,
    [{ id: 'p1', type: 'image', url: 'https://pbs.twimg.com/media/p1.jpg', width: 1200, height: 800, duration: null }],
    'the photo dimensions must come from original_info',
  );
  equal(result.cover, 'https://pbs.twimg.com/media/p1.jpg', `the cover must be the first photo: ${String(result.cover)}`);
  equal(
    result.url,
    'https://x.com/i/status/1900000000000000001',
    `a tweet without an author must fall back to the i/status form: ${String(result.url)}`,
  );
});

invariant('C399', () => {
  const result = normalizeItem(
    tweet({ entities: { media: [{ type: 'photo', id_str: 42, media_url_https: 'http://pbs.twimg.com/media/p2.jpg' }] } }),
  );
  same(
    result.media,
    [{ id: '42', type: 'image', url: 'http://pbs.twimg.com/media/p2.jpg', width: null, height: null, duration: null }],
    'entities must be read when extended_entities is absent, and missing sizes must stay null',
  );
  equal(result.cover, 'https://pbs.twimg.com/media/p2.jpg', `the cover must be upgraded to https: ${String(result.cover)}`);
});

invariant('C400', () => {
  const video = {
    type: 'video',
    id_str: 'v1',
    original_info: { width: 1280, height: 720 },
    video_info: {
      duration_millis: 61000,
      variants: [
        { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/v1.m3u8' },
        { content_type: 'video/mp4', bitrate: 320000, url: 'https://video.twimg.com/low.mp4' },
        { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/high.mp4' },
      ],
    },
  };
  const result = normalizeItem(tweet({ extended_entities: { media: [photo(), video] } }));
  equal(result.kind, 'video', `a tweet holding a video must normalize as a video post: ${String(result.kind)}`);
  equal(result.media.length, 2, `both media items must be kept: ${result.media.length}`);
  equal(result.media[1].url, 'https://video.twimg.com/high.mp4', `the highest-bitrate mp4 must win: ${String(result.media[1].url)}`);
  equal(result.media[1].duration, 61, `the video duration must be seconds: ${String(result.media[1].duration)}`);
  equal(result.media[1].width, 1280, `the video width must come from original_info: ${String(result.media[1].width)}`);
  equal(result.cover, 'https://pbs.twimg.com/media/p1.jpg', `the cover must come from the first media item: ${String(result.cover)}`);
});

invariant('C401', () => {
  const result = normalizeItem(
    tweet({
      entities: {
        media: [
          {
            type: 'video',
            media_url_https: '//pbs.twimg.com/thumb.jpg',
            video_info: { variants: [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/x.m3u8' }] },
          },
        ],
      },
    }),
  );
  same(result.media, [], 'a video with no mp4 variant must not become a media entry');
  equal(result.kind, 'text', `a video without a playable variant must stay a text post: ${String(result.kind)}`);
  equal(result.cover, 'https://pbs.twimg.com/thumb.jpg', `a protocol-relative cover must be upgraded to https: ${String(result.cover)}`);
});

invariant('C402', () => {
  const result = normalizeItem(tweet({ full_text: 'plain words' }));
  same(result.media, [], 'a text-only tweet must carry no media');
  equal(result.cover, null, `a text-only tweet must carry no cover: ${String(result.cover)}`);
  equal(result.kind, 'text', `a text-only tweet must stay a text post: ${String(result.kind)}`);
  equal(normalizeItem(tweet({ full_text: '' })).text, null, 'an empty body must normalize to null instead of an empty string');
});

invariant('C403', () => {
  const bottom = { instructions: [{ entries: [{ entryId: 'cursor-bottom-1', content: { cursorType: 'Bottom', value: 'cursor-b' } }] }] };
  equal(cursorOf(bottom), 'cursor-b', 'a bottom cursor must come back by default');
  equal(cursorOf(bottom, 'Top'), null, `a response without a top cursor must answer null: ${String(cursorOf(bottom, 'Top'))}`);
  const top = { instructions: [{ entries: [{ entryId: 'tweet-1', content: { itemContent: { cursorType: 'Top', value: 'cursor-t' } } }] }] };
  equal(cursorOf(top, 'Top'), 'cursor-t', 'a top cursor nested in itemContent must be found');
  const blank = { instructions: [{ entries: [{ entryId: 'cursor-bottom-2', content: { cursorType: 'Bottom', value: '' } }] }] };
  equal(cursorOf(blank), null, `a cursor without a value must be ignored: ${String(cursorOf(blank))}`);
});

invariant('C404', () => {
  const result = normalizeItem({
    __typename: 'TweetWithVisibilityResults',
    tweet: {
      rest_id: '9',
      legacy: {
        id_str: '9',
        created_at: 'Wed Dec 10 12:00:00 +0000 2026',
        full_text: 'short',
        favorite_count: '1,234',
        reply_count: 0,
        retweet_count: '',
        screen_name: 'old_name',
        name: 'Old Name',
      },
      note_tweet: { note_tweet_results: { result: { text: 'long form' } } },
      views: { count: '5,678' },
      core: { user_results: { result: { rest_id: '7', legacy: { screen_name: 'acme', name: 'Acme' } } } },
    },
  });
  equal(result.id, '9', `the tweet id must survive the visibility wrapper: ${String(result.id)}`);
  equal(result.text, 'long form', `the note tweet body must win over the truncated full_text: ${String(result.text)}`);
  equal(result.created_at, '2026-12-10T12:00:00.000Z', `created_at must become an ISO stamp: ${String(result.created_at)}`);
  equal(result.stats.likes, 1234, `a comma-grouped count must become a number: ${String(result.stats.likes)}`);
  equal(result.stats.views, 5678, `a comma-grouped view count must become a number: ${String(result.stats.views)}`);
  equal(result.stats.comments, 0, `a zero count must stay zero: ${String(result.stats.comments)}`);
  equal(result.stats.shares, null, `an empty count must normalize to null: ${String(result.stats.shares)}`);
  same(result.author, { id: '7', name: 'Acme', url: 'https://x.com/acme' }, 'the author must fall back to the legacy profile fields');
});

let passed = 0;
let failed = 0;
for (const { id, body } of CASES) {
  try {
    await body();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error?.message ?? error)}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;

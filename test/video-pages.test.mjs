import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../dist/gateway.js';
import { loadConfig } from '../dist/config.js';
import { sampleCount } from '../dist/video-pages.js';
import { RemoteError, ResponseLimitError, isRecoverable } from '../dist/errors.js';

const id = 'video_test';
const image = { type: 'image', mimeType: 'image/png', data: 'YWJj' };
const audio = { type: 'audio', mimeType: 'audio/wav', data: 'YWJj' };
const signal = new AbortController().signal;
const summary = content => JSON.parse(content[0].text);
function page(start, end, times, more, status = 'not_requested', hasAudio = true, extra = []) {
  return { video_id: id, content: [{ type: 'text', text: JSON.stringify({ window_seconds: [start, end], frame_count: times.length,
    source_fps: 24, has_audio: hasAudio, audio_status: status, timestamp_basis: 'research_fps_grid',
    next_cursor: more ? 'PRIVATE_OPAQUE_CURSOR' : null }) },
    ...times.flatMap(time => [{ type: 'text', text: `Frame at ${time} seconds` }, image]), ...extra] };
}
function gateway(reply) {
  const calls = [];
  const instance = new Gateway(loadConfig({ GATEWAY_BASE_URL: 'http://localhost/v1', GATEWAY_API_KEY: 'fake' }));
  instance.post = async (_, body) => { calls.push(structuredClone(body)); return reply(body, calls.length); };
  return { instance, calls };
}

function currentPage(...args) {
  const response = page(...args);
  const metadata = JSON.parse(response.content[0].text);
  delete metadata.next_cursor;
  response.content[0].text = JSON.stringify(metadata);
  return { ...response, has_more: args[3] };
}

for (const [protocol, makePage] of [['legacy embedded metadata', page], ['current top-level has_more', currentPage]]) {
  test(`${protocol}: 5+5+5+1 pages return the full original-window soundtrack once without any cursor`, async () => {
    const { instance, calls } = gateway(body => body.modalities.includes('audio') && !body.modalities.includes('frames')
      ? makePage(0, 7.792, [], false, 'present', true, [{ type: 'text', text: 'Audio 0–7.792 seconds' }, audio])
      : makePage(body.start_seconds, 7.792, Array.from({ length: Math.min(5, sampleCount(body.start_seconds, 7.792, 2)) }, (_, i) => body.start_seconds + i / 2),
        body.start_seconds < 7.5, body.start_seconds === 0 ? 'pending' : 'not_requested'));
    let args = { start_seconds: 0, end_seconds: 7.792, fps: 2, resolution: 480 };
    let total = 0; let soundtracks = 0; const counts = [];
    do {
      const content = await instance.read(id, args, signal);
      const meta = summary(content);
      counts.push(meta.frame_count); total += meta.frame_count;
      soundtracks += content.filter(x => x.type === 'audio').length;
      assert.doesNotMatch(JSON.stringify(content), /cursor|PRIVATE_OPAQUE_CURSOR/i);
      if (counts.length === 1) assert.ok(content.some(x => x.type === 'text' && x.text === 'Audio 0–7.792 seconds'));
      if (meta.has_more) {
        const { video_id, ...next } = meta.next_call;
        assert.equal(video_id, id); assert.equal(next.end_seconds, 7.792); assert.equal(next.resolution, 480);
        assert.deepEqual(next.modalities, ['frames']); args = next;
      } else break;
    } while (counts.length < 8);
    assert.deepEqual(counts, [5, 5, 5, 1]); assert.equal(total, 16); assert.equal(soundtracks, 1);
    assert.equal(calls.length, 5);
    assert.deepEqual(calls[1], { start_seconds: 0, end_seconds: 7.792, fps: 2, resolution: 480, modalities: ['audio'] });
    assert.deepEqual(calls.filter(body => body.modalities.includes('frames')).map(body => body.start_seconds), [0, 2.5, 5, 7.5]);
    assert.doesNotMatch(JSON.stringify(calls), /cursor/i);
  });
}

test('top-level has_more alone produces time continuation without legacy metadata', async () => {
  const { instance, calls } = gateway(() => ({ video_id: id, has_more: true, content: [image] }));
  const content = await instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['frames'] }, signal);
  const meta = summary(content);
  assert.equal(meta.has_more, true); assert.equal(calls.length, 1);
  assert.deepEqual(meta.next_call, { video_id: id, start_seconds: 1, end_seconds: 2, modalities: ['frames'] });
  assert.doesNotMatch(JSON.stringify(content), /cursor/i);
});

test('current gateway time continuation retains the original-window pending audio todo', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? currentPage(0.1, 1.3, [], false, 'pending')
    : currentPage(0.1, 1.3, [0.124983724, 0.208300781, 0.308300781], true, 'pending'));
  const meta = summary(await instance.read(id, { start_seconds: 0.1, end_seconds: 1.3, fps: 10, resolution: 480 }, signal));
  assert.equal(meta.next_call.start_seconds, 0.1 + 3 / 10); assert.deepEqual(meta.next_call.modalities, ['frames']);
  assert.equal(meta.audio_next_call.start_seconds, 0.1); assert.equal(meta.audio_next_call.end_seconds, 1.3);
  assert.equal(calls.length, 2); assert.doesNotMatch(JSON.stringify(meta), /cursor/i);
});

test('pending audio is explicit after the finite old mixed-page supplement', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1 && body.modalities[0] === 'audio'
    ? page(0, 2, [], false, 'pending') : page(0, 2, [0], true, 'pending'));
  const meta = summary(await instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal));
  assert.equal(calls.length, 2); assert.equal(meta.audio_status, 'pending');
  assert.deepEqual(meta.audio_next_call, { video_id: id, start_seconds: 0, end_seconds: 2, modalities: ['audio'] });
  assert.match(meta.audio_guidance, /not silent.*original-window.*three/);
});

test('silent video skips audio, audio-only pending does not repeat, finished new pending gives original-window guidance', async () => {
  const silent = gateway(() => page(0, 1, [0], false, 'pending', false));
  const silentMeta = summary(await silent.instance.read(id, { start_seconds: 0, end_seconds: 1 }, signal));
  assert.equal(silent.calls.length, 1); assert.equal(silentMeta.has_audio, false); assert.equal(silentMeta.audio_status, undefined);
  const pending = gateway(() => currentPage(0, 1, [], false, 'pending'));
  const meta = summary(await pending.instance.read(id, { start_seconds: 0, end_seconds: 1, modalities: ['audio'] }, signal));
  assert.equal(pending.calls.length, 1); assert.equal(meta.has_more, true);
  assert.deepEqual(meta.next_call, meta.audio_next_call); assert.equal(meta.audio_status, 'pending');
  assert.deepEqual(meta.audio_next_call.modalities, ['audio']); assert.match(meta.audio_guidance, /three/);
});

test('separate audio guidance keeps a useful frame page when supplementary audio cannot fit', async () => {
  const { instance } = gateway(body => body.modalities.length === 1 ? page(0, 2, [], false, 'present', true, [audio]) : page(0, 2, [0], true, 'pending'));
  const content = await instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal, blocks => !blocks.some(x => x.type === 'audio'));
  assert.equal(content.filter(x => x.type === 'image').length, 1); assert.equal(content.filter(x => x.type === 'audio').length, 0);
  assert.equal(summary(content).audio_next_call.start_seconds, 0); assert.match(summary(content).audio_guidance, /does not fit/);
});

test('invalid top-level has_more is rejected before returning pagination hints', async () => {
  for (const has_more of [null, 1, 'true', []]) {
    const { instance } = gateway(() => ({ video_id: id, has_more, content: [image] }));
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 1 }, signal), /Invalid gateway pagination/);
  }
});

test('grid rounding and source alignment remain correct while skipped/repeated frames fail', async () => {
  assert.equal(sampleCount(0.1, 0.4, 10), 3); assert.equal(sampleCount(0.1, 0.41, 10), 4);
  assert.equal(sampleCount(600, 601.2, 10), 12);
  for (const times of [[0.124983724, 0.624983724, 1.1], [0.124983724, 0.624983724, 1.208300781]]) {
    const { instance } = gateway(() => page(0.1, 1.3, times, false));
    if (times.at(-1) === 1.1) await instance.read(id, { start_seconds: 0.1, end_seconds: 1.3, fps: 2, modalities: ['frames'] }, signal);
    else await assert.rejects(instance.read(id, { start_seconds: 0.1, end_seconds: 1.3, fps: 2, modalities: ['frames'] }, signal), /skip, repeat/);
  }
  for (const times of [[0, 0], [0, 1]]) {
    const { instance } = gateway(() => page(0, 2, times, true));
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 2, fps: 2, modalities: ['frames'] }, signal), /skip, repeat/);
  }
});

test('old gateways without pagination preserve media and labels behind required first metadata', async () => {
  const blocks = [{ type: 'text', text: '00:00:00.100: original label' }, image, audio];
  const { instance, calls } = gateway(() => ({ video_id: id, content: blocks }));
  const content = await instance.read(id, { start_seconds: 0, end_seconds: 1 }, signal);
  assert.deepEqual(content.slice(1), blocks); assert.equal(summary(content).has_more, false);
  assert.doesNotMatch(JSON.stringify(content), /cursor/i); assert.equal(summary(content).next_call, null); assert.equal(calls.length, 1);
});


test('legacy final frame page can finish after its pending original audio supplement succeeds', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? page(0.1, 0.4, [], false, 'present', true, [audio])
    : page(0.1, 0.4, [0.124983724, 0.208300781, 0.308300781], true, 'pending'));
  const content = await instance.read(id, { start_seconds: 0.1, end_seconds: 0.4, fps: 10 }, signal);
  assert.equal(calls.length, 2); assert.equal(summary(content).frame_count, 3);
  assert.equal(summary(content).has_more, false); assert.equal(summary(content).next_call, null);
  assert.equal(content.filter(x => x.type === 'audio').length, 1);
});


test('mixed final pending audio can resolve silent while an overrun in frames-only still fails', async () => {
  const mixed = gateway(body => body.modalities.length === 1 ? page(0, 1, [], false, 'not_requested', false) : page(0, 1, [0], true, 'pending'));
  const content = await mixed.instance.read(id, { start_seconds: 0, end_seconds: 1 }, signal);
  const meta = summary(content);
  assert.equal(mixed.calls.length, 2); assert.equal(meta.frame_count, 1); assert.equal(meta.has_audio, false);
  assert.equal(meta.has_more, false); assert.equal(meta.next_call, null); assert.equal(meta.audio_next_call, undefined);
  const framesOnly = gateway(() => page(0, 1, [0], true, 'not_requested', false));
  await assert.rejects(framesOnly.instance.read(id, { start_seconds: 0, end_seconds: 1, modalities: ['frames'] }, signal), /more content after/);
});

test('audio-only unavailable or unknown availability never loops the same request', async () => {
  for (const status of ['unavailable', 'unknown', 'not_requested']) {
    const { instance, calls } = gateway(() => page(0, 1, [], false, status, true));
    const meta = summary(await instance.read(id, { start_seconds: 0, end_seconds: 1, modalities: ['audio'] }, signal));
    assert.equal(calls.length, 1); assert.equal(meta.has_more, false); assert.equal(meta.next_call, null);
    assert.equal(meta.audio_next_call, undefined); assert.match(meta.audio_guidance, /Do not repeat the same request/);
  }
});

test('pending supplement that becomes unavailable gives changed-window guidance instead of retry', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1 ? page(0, 1, [], false, 'unavailable') : page(0, 1, [0], true, 'pending'));
  const meta = summary(await instance.read(id, { start_seconds: 0, end_seconds: 1 }, signal));
  assert.equal(calls.length, 2); assert.equal(meta.has_more, false); assert.equal(meta.next_call, null);
  assert.equal(meta.audio_next_call, undefined); assert.match(meta.audio_guidance, /Do not repeat/);
});

test('expired audio supplement is terminal and never suggests another same-ID call', async () => {
  for (const status of [400, 413]) {
    const { instance, calls } = gateway(body => {
      if (body.modalities.length === 1) throw new RemoteError(status, 'gateway', 'video_expired');
      return page(0, 2, [0], true, 'pending');
    });
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal), error => {
      assert.equal(error.code, 'video_expired'); assert.match(error.message, /Do not retry this video ID/); return true;
    });
    assert.equal(calls.length, 2);
  }
});

test('read 413, media limit and response cap preserve a reusable video ID and smaller-request guidance', async () => {
  for (const failure of [new RemoteError(413, 'gateway'), new RemoteError(400, 'gateway', 'video_media_limit_exceeded'), new ResponseLimitError('Remote response exceeds the configured limit.')]) {
    const { instance } = gateway(() => { throw failure; });
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 1 }, signal), error => {
      assert.equal(isRecoverable(error), true); assert.match(error.message, /Reuse video_id video_test.*shorter window.*lower fps or resolution.*separate audio.*Do not upload again/); return true;
    });
  }
});

test('unexpected read arguments are rejected before any gateway request', async () => {
  const { instance, calls } = gateway(() => ({ video_id: id, has_more: true, content: [image] }));
  await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 1, cursor: 'PRIVATE' }, signal), /Invalid gateway video cursor/);
  assert.equal(calls.length, 0);
});

test('nested and prose raw cursors are rejected with the current has_more protocol', async () => {
  for (const text of [
    '{"nested":{"cursor":"PRIVATE"}}', '{"nested":{"next_cursor":"PRIVATE"}}', '{"nested":{"nextCursor":"PRIVATE"}}',
    'cursor=PRIVATE', 'next_cursor=PRIVATE', 'nextCursor=PRIVATE', 'NEXT-CURSOR: PRIVATE',
    JSON.stringify({ text: JSON.stringify({ cursor: 'PRIVATE' }) }),
  ]) {
    const { instance } = gateway(() => ({ video_id: id, has_more: true, content: [{ type: 'text', text }, image] }));
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 1, modalities: ['frames'] }, signal), error => {
      assert.match(error.message, /sensitive reference/); assert.ok(!error.message.includes('PRIVATE')); return true;
    });
  }
});


test('latest pending supplement replaces an unavailable mixed-page status and keeps the original audio todo', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? page(0, 2, [], false, 'pending') : page(0, 2, [0], true, 'unavailable'));
  const meta = summary(await instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal));
  assert.equal(calls.length, 2); assert.equal(meta.audio_status, 'pending'); assert.equal(meta.has_more, true);
  assert.deepEqual(meta.next_call, { video_id: id, start_seconds: 1, end_seconds: 2, modalities: ['frames'] });
  assert.deepEqual(meta.audio_next_call, { video_id: id, start_seconds: 0, end_seconds: 2, modalities: ['audio'] });
  assert.match(meta.audio_guidance, /original-window.*three/); assert.doesNotMatch(meta.audio_guidance, /Do not repeat/);
});

test('latest present supplement that cannot fit retains the original audio todo after an unavailable mixed page', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? page(0, 2, [], false, 'present', true, [audio]) : page(0, 2, [0], true, 'unavailable'));
  const content = await instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal, blocks => !blocks.some(x => x.type === 'audio'));
  const meta = summary(content);
  assert.equal(calls.length, 2); assert.equal(content.filter(x => x.type === 'audio').length, 0);
  assert.equal(meta.has_more, true); assert.notEqual(meta.audio_status, 'unavailable');
  assert.deepEqual(meta.audio_next_call, { video_id: id, start_seconds: 0, end_seconds: 2, modalities: ['audio'] });
  assert.equal(meta.next_call.start_seconds, 1); assert.match(meta.audio_guidance, /does not fit/);
  assert.doesNotMatch(meta.audio_guidance, /Do not repeat/);
});


test('latest silent supplement clears stale unavailable status and finishes only after confirmed frame completion', async () => {
  for (const end of [2, 1]) {
    const { instance, calls } = gateway(body => body.modalities.length === 1
      ? page(0, end, [], false, 'not_requested', false) : page(0, end, [0], true, 'unavailable'));
    const content = await instance.read(id, { start_seconds: 0, end_seconds: end }, signal);
    const meta = summary(content);
    assert.equal(calls.length, 2); assert.equal(meta.has_audio, false); assert.equal(meta.audio_status, undefined);
    assert.equal(meta.audio_next_call, undefined); assert.equal(meta.audio_guidance, undefined);
    assert.equal(content.filter(x => x.type === 'audio').length, 0);
    if (end === 2) {
      assert.equal(meta.has_more, true);
      assert.deepEqual(meta.next_call, { video_id: id, start_seconds: 1, end_seconds: 2, modalities: ['frames'] });
    } else {
      assert.equal(meta.has_more, false); assert.equal(meta.next_call, null);
    }
  }
  const framesOnly = gateway(() => page(0, 1, [0], true, 'not_requested', false));
  await assert.rejects(framesOnly.instance.read(id, { start_seconds: 0, end_seconds: 1, modalities: ['frames'] }, signal), /more content after/);
  assert.equal(framesOnly.calls.length, 1);
});


const audioLabel = { type: 'text', text: 'Audio [0.000s, 7.792s]' };
const token = n => `vc_${n.toString(16).padStart(32, '0')}`;
function cursorPage(times, next, status = 'pending', extra = []) {
  return { ...currentPage(0, 7.792, times, next !== null, status, true, extra), next_cursor: next };
}

test('official 5+5+5+1 pages keep all original parameters and supplement the full soundtrack once', async () => {
  let pages = 0;
  const { instance, calls } = gateway(body => {
    if (body.modalities.length === 1) return currentPage(0, 7.792, [], false, 'present', true, [audioLabel, audio]);
    const offset = pages++ * 5;
    const times = Array.from({ length: Math.min(5, 16 - offset) }, (_, i) => (offset + i) / 2);
    return cursorPage(times, pages < 4 ? token(pages) : null, pages === 4 ? 'present' : 'pending', pages === 4 ? [{ type: 'text', text: 'End of video.' }, audioLabel, audio] : []);
  });
  const original = { start_seconds: 0, end_seconds: 7.792, fps: 2, resolution: 480, modalities: ['frames', 'audio'] };
  let args = { ...original }; let frames = 0; let soundtracks = 0;
  for (let pageIndex = 0; pageIndex < 4; pageIndex++) {
    const content = await instance.read(id, args, signal); const meta = summary(content);
    frames += meta.frame_count; soundtracks += content.filter(entry => entry.type === 'audio').length;
    assert.doesNotMatch(JSON.stringify(content), /PRIVATE_OPAQUE_CURSOR/);
    assert.equal(content.filter(entry => entry.type === 'text' && entry.text === audioLabel.text).length, pageIndex === 0 ? 1 : 0);
    if (pageIndex === 3) assert.ok(content.some(entry => entry.type === 'text' && entry.text === 'End of video.'));
    if (pageIndex < 3) {
      assert.deepEqual(meta.next_call, { video_id: id, ...original, cursor: token(pageIndex + 1) });
      const { video_id, ...next } = meta.next_call; args = next;
    } else { assert.equal(meta.has_more, false); assert.equal(meta.audio_already_returned, true); }
  }
  assert.equal(frames, 16); assert.equal(soundtracks, 1); assert.equal(calls.length, 5);
  assert.equal(calls.filter(body => body.modalities.length === 1).length, 1);
  for (const body of calls.filter(body => body.modalities.length === 2)) {
    const { cursor, ...parameters } = body; assert.deepEqual(parameters, original);
  }
});

test('official cursor chain retains pending audio until it arrives on the final page', async () => {
  let pages = 0;
  const { instance, calls } = gateway(body => {
    if (body.modalities.length === 1) return currentPage(0, 7.792, [], false, 'pending');
    const offset = pages++ * 8;
    return cursorPage(Array.from({ length: 8 }, (_, i) => (offset + i) / 2), pages === 1 ? token(1) : null,
      pages === 1 ? 'pending' : 'present', pages === 1 ? [] : [audio]);
  });
  const original = { start_seconds: 0, end_seconds: 7.792, fps: 2 };
  const first = summary(await instance.read(id, original, signal));
  assert.equal(first.audio_status, 'pending'); assert.match(first.audio_guidance, /final page/);
  const { video_id, ...next } = first.next_call;
  const last = await instance.read(id, next, signal);
  assert.equal(last.filter(entry => entry.type === 'audio').length, 1);
  assert.equal(summary(last).has_more, false); assert.equal(calls.length, 3);
});

test('official cursor resumes after process state loss from source-frame labels', async () => {
  const { instance, calls } = gateway(() => cursorPage(Array.from({ length: 6 }, (_, i) => 5 + i / 2), null, 'present', [audio]));
  const content = await instance.read(id, { start_seconds: 0, end_seconds: 7.792, fps: 2, cursor: token(1) }, signal);
  assert.equal(summary(content).has_more, false); assert.equal(calls.length, 1);
});

test('gateway cursor errors never retry a first page or change parameters', async () => {
  for (const error of [new RemoteError(401, 'gateway'), new RemoteError(403, 'gateway'),
    new RemoteError(400, 'gateway', 'video_cursor_invalid'), new RemoteError(400, 'gateway', 'video_cursor_parameters_mismatch')]) {
    const { instance, calls } = gateway(() => { throw error; });
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 1, cursor: token(1) }, signal), value => value === error);
    assert.equal(calls.length, 1);
  }
});

test('official cursor metadata rejects raw, conflicting and repeated tokens', async () => {
  for (const [next, more, cursor] of [['PRIVATE', true, undefined], [token(1), false, undefined], [token(1), true, token(1)]]) {
    const { instance } = gateway(() => ({ video_id: id, has_more: more, next_cursor: next, content: [image] }));
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 1, ...(cursor ? { cursor } : {}) }, signal), /Invalid gateway pagination/);
  }
});

test('supplement authentication errors remain terminal instead of becoming audio todos', async () => {
  for (const status of [401, 403]) {
    const { instance, calls } = gateway(body => {
      if (body.modalities.length === 1) throw new RemoteError(status, 'gateway');
      return cursorPage([0], token(1));
    });
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 7.792, fps: 2 }, signal), error => error.status === status);
    assert.equal(calls.length, 2);
  }
});


test('a separate audio request completes only a uniquely matching active cursor chain', async () => {
  let starts = 0; let separate = false;
  const { instance } = gateway(body => {
    if (body.modalities.length === 1) return currentPage(0, 7.792, [], false, separate ? 'present' : 'pending', true, separate ? [audio] : []);
    if (!body.cursor) return cursorPage(Array.from({ length: 8 }, (_, i) => i / 2), token(++starts));
    return cursorPage(Array.from({ length: 8 }, (_, i) => 4 + i / 2), null, 'present', [audioLabel, audio]);
  });
  const original = { start_seconds: 0, end_seconds: 7.792, fps: 2, modalities: ['frames', 'audio'] };
  const first = summary(await instance.read(id, original, signal));
  const second = summary(await instance.read(id, original, signal));
  separate = true;
  await instance.read(id, { ...original, modalities: ['audio'] }, signal);
  for (const chain of [first, second]) {
    const { video_id, ...next } = chain.next_call;
    const final = await instance.read(id, next, signal);
    assert.equal(final.filter(entry => entry.type === 'audio').length, 1);
  }
});

test('a separate audio todo suppresses a late soundtrack on its unique cursor chain', async () => {
  let separate = false;
  const { instance } = gateway(body => {
    if (body.modalities.length === 1) return currentPage(0, 7.792, [], false, separate ? 'present' : 'pending', true, separate ? [audio] : []);
    if (!body.cursor) return cursorPage(Array.from({ length: 8 }, (_, i) => i / 2), token(1));
    return cursorPage(Array.from({ length: 8 }, (_, i) => 4 + i / 2), null, 'present', [audioLabel, audio]);
  });
  const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 7.792, fps: 2 }, signal));
  separate = true;
  const { video_id: audioId, ...audioArgs } = first.audio_next_call;
  await instance.read(audioId, audioArgs, signal);
  const { video_id, ...next } = first.next_call;
  const final = await instance.read(video_id, next, signal);
  assert.equal(final.filter(entry => entry.type === 'audio').length, 0);
  assert.equal(final.filter(entry => entry.type === 'text' && entry.text === audioLabel.text).length, 0);
  assert.equal(summary(final).audio_already_returned, true);
});


function rawCursorPage(count, next, extra = []) {
  return { video_id: id, has_more: next !== null, next_cursor: next, content: [...Array(count).fill(image), ...extra] };
}

test('official empty cursor pages fail instead of returning endless new next calls', async () => {
  const { instance, calls } = gateway(() => rawCursorPage(0, token(1)));
  await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['frames'] }, signal), /made no progress/);
  assert.equal(calls.length, 1);

  let pageIndex = 0;
  const chain = gateway(() => rawCursorPage(pageIndex++ === 0 ? 1 : 0, token(pageIndex)));
  const first = summary(await chain.instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['frames'] }, signal));
  const { video_id, ...next } = first.next_call;
  await assert.rejects(chain.instance.read(id, next, signal), /made no progress/);
  assert.equal(chain.calls.length, 2);
});

test('official zero-frame page with newly delivered complete audio makes real progress', async () => {
  let pageIndex = 0;
  const { instance, calls } = gateway(() => {
    if (pageIndex++ === 0) return { ...currentPage(0, 2, [], true, 'present', true, [audio]), next_cursor: token(1) };
    return rawCursorPage(2, null);
  });
  const first = await instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal);
  assert.equal(first.filter(entry => entry.type === 'audio').length, 1);
  const { video_id, ...next } = summary(first).next_call;
  const final = await instance.read(id, next, signal);
  assert.equal(summary(final).has_more, false); assert.equal(calls.length, 2);
});

test('official already-complete frames cannot follow cursors without new audio work', async () => {
  const { instance } = gateway(() => rawCursorPage(2, token(1)));
  await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['frames'] }, signal), /still reports more/);

  let pageIndex = 0;
  const delivered = gateway(() => pageIndex++ === 0
    ? { ...currentPage(0, 2, [0, 1], true, 'present', true, [audio]), next_cursor: token(1) }
    : { ...currentPage(0, 2, [], true, 'present', true, [audio]), next_cursor: token(2) });
  const first = summary(await delivered.instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal));
  const { video_id, ...next } = first.next_call;
  await assert.rejects(delivered.instance.read(id, next, signal), /made no progress/);
});

test('official pages without summaries enforce cumulative upper and final frame counts', async () => {
  for (const finalCount of [0, 2]) {
    let pageIndex = 0;
    const { instance } = gateway(() => pageIndex++ === 0 ? rawCursorPage(2, token(1)) : rawCursorPage(finalCount, null));
    const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 3, modalities: ['frames'] }, signal));
    const { video_id, ...next } = first.next_call;
    await assert.rejects(instance.read(id, next, signal), /frame count does not cover/);
  }
  let pageIndex = 0;
  const valid = gateway(() => pageIndex++ === 0 ? rawCursorPage(1, token(1)) : rawCursorPage(2, null));
  const first = summary(await valid.instance.read(id, { start_seconds: 0, end_seconds: 3, modalities: ['frames'] }, signal));
  const { video_id, ...next } = first.next_call;
  assert.equal(summary(await valid.instance.read(id, next, signal)).has_more, false);
});

test('official pages without summaries still reject skipped frame labels at known offsets', async () => {
  let pageIndex = 0;
  const { instance } = gateway(() => pageIndex++ === 0
    ? rawCursorPage(0, token(1), [{ type: 'text', text: 'Frame at 0 seconds' }, image])
    : rawCursorPage(0, null, [{ type: 'text', text: 'Frame at 2 seconds' }, image]));
  const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['frames'] }, signal));
  const { video_id, ...next } = first.next_call;
  await assert.rejects(instance.read(id, next, signal), /skip, repeat/);
});

test('official resume without summaries or labels preserves unknown-offset degradation', async () => {
  const { instance } = gateway(() => rawCursorPage(1, null));
  const final = summary(await instance.read(id, { start_seconds: 0, end_seconds: 3, cursor: token(1), modalities: ['frames'] }, signal));
  assert.equal(final.has_more, false);
});

test('pending audio todo survives a later official page without optional metadata', async () => {
  const { instance } = gateway(body => {
    if (body.modalities.length === 1) return currentPage(0, 2, [], false, 'pending');
    return body.cursor ? rawCursorPage(1, null) : { ...currentPage(0, 2, [0], true, 'pending'), next_cursor: token(1) };
  });
  const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 2 }, signal));
  const { video_id, ...next } = first.next_call;
  const final = summary(await instance.read(id, next, signal));
  assert.equal(final.audio_status, 'pending'); assert.equal(final.has_more, true);
  assert.deepEqual(final.next_call, { video_id: id, start_seconds: 0, end_seconds: 2, modalities: ['audio'] });
  assert.deepEqual(final.audio_next_call, final.next_call);
});

test('explicit silence or unavailable audio clears pending across a following summary-free page', async () => {
  for (const outcome of ['silent', 'unavailable']) {
    const { instance } = gateway(body => {
      if (body.modalities.length === 1) return currentPage(0, 3, [], false, 'pending');
      if (!body.cursor) return { ...currentPage(0, 3, [0], true, 'pending'), next_cursor: token(1) };
      if (body.cursor === token(1)) return { ...currentPage(0, 3, [1], true,
        outcome === 'silent' ? 'not_requested' : 'unavailable', outcome !== 'silent'), next_cursor: token(2) };
      return rawCursorPage(1, null);
    });
    const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 3 }, signal));
    const { video_id, ...secondArgs } = first.next_call;
    const second = summary(await instance.read(id, secondArgs, signal));
    const { video_id: ignored, ...thirdArgs } = second.next_call;
    const final = summary(await instance.read(id, thirdArgs, signal));
    assert.equal(final.has_more, false); assert.equal(final.audio_next_call, undefined);
    if (outcome === 'silent') assert.equal(final.has_audio, false);
    else { assert.equal(final.audio_status, 'unavailable'); assert.match(final.audio_guidance, /Do not repeat/); }
  }
});

test('audio-only pending empty cursor page returns bounded original-window todo, not a cursor walk', async () => {
  const { instance, calls } = gateway(() => ({ ...currentPage(0, 2, [], true, 'pending'), next_cursor: token(1) }));
  const result = summary(await instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['audio'] }, signal));
  assert.equal(result.has_more, true); assert.equal(result.next_cursor, undefined);
  assert.equal(result.audio_status, 'pending'); assert.match(result.audio_guidance, /three/);
  assert.deepEqual(result.next_call, { video_id: id, start_seconds: 0, end_seconds: 2, modalities: ['audio'] });
  assert.equal(calls.length, 1);
});

test('audio-only empty cursor page without explicit pending fails without following it', async () => {
  for (const status of ['unavailable', 'not_requested']) {
    const { instance, calls } = gateway(() => ({ ...currentPage(0, 2, [], true, status), next_cursor: token(1) }));
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 2, modalities: ['audio'] }, signal), /made no progress/);
    assert.equal(calls.length, 1);
  }
});


test('last new frame with upstream pending audio survives an already delivered supplement', async () => {
  const label = { type: 'text', text: 'Audio [0.000s, 2.000s]' };
  const { instance, calls } = gateway(body => {
    if (body.modalities.length === 1) return currentPage(0, 2, [], false, 'present', true, [label, audio]);
    if (!body.cursor) return { ...currentPage(0, 2, [0], true, 'pending'), next_cursor: token(1) };
    if (body.cursor === token(1)) return { ...currentPage(0, 2, [1], true, 'pending'), next_cursor: token(2) };
    return { ...currentPage(0, 2, [], false, 'present', true, [label, audio]), next_cursor: null };
  });
  const original = { start_seconds: 0, end_seconds: 2, fps: 1, modalities: ['frames', 'audio'] };
  const first = await instance.read(id, original, signal);
  const { video_id, ...secondArgs } = summary(first).next_call;
  const second = await instance.read(id, secondArgs, signal);
  assert.equal(summary(second).has_more, true);
  assert.deepEqual(summary(second).next_call, { video_id: id, ...original, cursor: token(2) });
  const { video_id: lastId, ...lastArgs } = summary(second).next_call;
  const last = await instance.read(lastId, lastArgs, signal);
  const content = [...first, ...second, ...last];
  assert.equal(content.filter(entry => entry.type === 'image').length, 2);
  assert.equal(content.filter(entry => entry.type === 'audio').length, 1);
  assert.equal(content.filter(entry => entry.type === 'text' && entry.text === label.text).length, 1);
  assert.equal(summary(last).has_more, false);
  assert.equal(summary(last).audio_already_returned, true);
  assert.equal(calls.length, 4);
  assert.equal(calls.filter(body => body.modalities.length === 1).length, 1);
});


function chunk(start, end, rightOpen = false) {
  return [{ type: 'text', text: `Audio [${start.toFixed(3)}s, ${end.toFixed(3)}s${rightOpen ? ')' : ']'}` },
    { ...audio, data: Buffer.from(`original-audio-${start}-${end}`).toString('base64') }];
}
function mediaPage(start, end, times, chunks, next, status = chunks.length ? 'present' : 'pending') {
  return { ...currentPage(start, end, times, next !== null, status, true, chunks.flatMap(range => chunk(...range))), next_cursor: next };
}
async function followPages(instance, original) {
  const pages = []; let args = original;
  for (let count = 0; count < 20; count++) {
    const content = await instance.read(id, args, signal); pages.push(content);
    const meta = summary(content);
    if (!meta.has_more) return pages;
    const { video_id, ...next } = meta.next_call; args = next;
  }
  assert.fail('Unexpected pagination loop');
}

for (const fixture of [
  { name: '0-60 sparse mixed 5+5+0', start: 0, end: 60, fps: 1 / 6, modalities: ['frames', 'audio'],
    pages: [ [ [0, 6, 12, 18, 24], [[0, 10], [10, 20], [20, 30]] ], [ [30, 36, 42, 48, 54], [[30, 40], [40, 50]] ], [ [], [[50, 60]] ] ] },
  { name: '90-120 nonzero mixed 6+0', start: 90, end: 120, fps: 0.2, modalities: ['frames', 'audio'],
    pages: [ [ [90, 95, 100, 105, 110, 115], [[90, 100], [100, 110]] ], [ [], [[110, 120]] ] ] },
  { name: '0-20 dense mixed 12+8+0 with a pending middle page', start: 0, end: 20, fps: 1, modalities: ['frames', 'audio'],
    pages: [ [ Array.from({ length: 12 }, (_, i) => i), [[0, 10]] ], [ Array.from({ length: 8 }, (_, i) => i + 12), [] ], [ [], [[10, 20]] ] ] },
  { name: '0-60 audio-only 3+3 chunks', start: 0, end: 60, fps: 1 / 6, modalities: ['audio'],
    pages: [ [ [], [[0, 10], [10, 20], [20, 30]] ], [ [], [[30, 40], [40, 50], [50, 60]] ] ] },
  { name: 'single-page 20 seconds at 0.2 fps', start: 0, end: 20, fps: 0.2, modalities: ['frames', 'audio'],
    pages: [ [ [0, 5, 10, 15], [[0, 10], [10, 20]] ] ] },
]) {
  test(`chunked official audio: ${fixture.name} retains every original block`, async () => {
    let index = 0;
    const { instance, calls } = gateway(body => {
      const [times, chunks] = fixture.pages[index++];
      return mediaPage(fixture.start, fixture.end, times, chunks, index < fixture.pages.length ? token(index) : null);
    });
    const options = { start_seconds: fixture.start, end_seconds: fixture.end, fps: fixture.fps, resolution: 360, modalities: fixture.modalities };
    const pages = await followPages(instance, options); const blocks = pages.flat();
    assert.equal(calls.length, fixture.pages.length);
    assert.equal(blocks.filter(entry => entry.type === 'image').length, fixture.pages.reduce((sum, [times]) => sum + times.length, 0));
    assert.deepEqual(blocks.filter(entry => entry.type === 'audio').map(entry => entry.data),
      fixture.pages.flatMap(([, chunks]) => chunks.map(([start, end]) => chunk(start, end)[1].data)));
    assert.equal(summary(pages.at(-1)).audio_coverage, 'complete');
    assert.equal(summary(pages.at(-1)).has_more, false);
    for (const body of calls) { const { cursor, ...original } = body; assert.deepEqual(original, options); }
  });
}

test('out-of-order chunks, partial overlap and a short final chunk preserve new samples', async () => {
  const layouts = [ [[10, 20]], [[0, 10], [15, 25]], [[25, 27.792, true]] ];
  let index = 0;
  const { instance } = gateway(() => mediaPage(0, 27.792, [], layouts[index++], index < layouts.length ? token(index) : null));
  const pages = await followPages(instance, { start_seconds: 0, end_seconds: 27.792, modalities: ['audio'] });
  assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 4);
  assert.equal(summary(pages[1]).audio_overlap, true);
  assert.deepEqual(summary(pages.at(-1)).audio_ranges, [[0, 27.792]]);
  assert.equal(summary(pages.at(-1)).audio_coverage, 'complete');
});

test('fully covered duplicate chunks lose only their adjacent explicit labels', async () => {
  let index = 0;
  const { instance } = gateway(() => index++ === 0
    ? mediaPage(0, 20, [], [[0, 10]], token(1))
    : { ...mediaPage(0, 20, [], [[0, 10], [10, 20]], null), content: [
      ...mediaPage(0, 20, [], [[0, 10]], null).content,
      { type: 'text', text: 'Keep this unrelated explanation.' }, ...chunk(10, 20) ] });
  const pages = await followPages(instance, { start_seconds: 0, end_seconds: 20, modalities: ['audio'] });
  assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 2);
  assert.equal(pages[1].filter(entry => entry.type === 'text' && entry.text === chunk(0, 10)[0].text).length, 0);
  assert.ok(pages[1].some(entry => entry.type === 'text' && entry.text === 'Keep this unrelated explanation.'));
  assert.equal(summary(pages[1]).audio_coverage, 'complete');
});

test('terminal chunk gaps remain explicit missing-range todos instead of successful silence', async () => {
  const { instance } = gateway(body => body.start_seconds === 10 && body.end_seconds === 20
    ? mediaPage(10, 20, [], [[10, 20]], null)
    : mediaPage(0, 30, [], [[0, 10], [20, 30]], null));
  const first = await instance.read(id, { start_seconds: 0, end_seconds: 30, modalities: ['audio'] }, signal);
  const meta = summary(first);
  assert.equal(meta.audio_status, 'partial'); assert.equal(meta.audio_coverage, 'partial'); assert.equal(meta.has_more, true);
  assert.deepEqual(meta.audio_missing_ranges, [[10, 20]]);
  assert.deepEqual(meta.next_call, { video_id: id, start_seconds: 10, end_seconds: 20, modalities: ['audio'] });
  const { video_id, ...next } = meta.next_call;
  assert.equal(summary(await instance.read(video_id, next, signal)).audio_coverage, 'complete');
});

for (const order of ['audio first', 'frames first']) {
  test(`paginated first-page audio supplement keeps its cursor and shared coverage: ${order}`, async () => {
    const { instance, calls } = gateway(body => {
      if (body.modalities.length === 1) return body.cursor
        ? mediaPage(0, 20, [], [[10, 20]], null)
        : mediaPage(0, 20, [], [[0, 10]], token(9));
      return body.cursor
        ? mediaPage(0, 20, [10, 12, 14, 16, 18], order === 'audio first' ? [[0, 10], [10, 20]] : [], null)
        : mediaPage(0, 20, [0, 2, 4, 6, 8], [], token(1));
    });
    const original = { start_seconds: 0, end_seconds: 20, fps: 0.5, modalities: ['frames', 'audio'] };
    const first = await instance.read(id, original, signal); const meta = summary(first);
    assert.equal(meta.audio_coverage, 'partial'); assert.equal(meta.audio_next_call.cursor, token(9));
    const execute = async next => { const { video_id, ...args } = next; return instance.read(video_id, args, signal); };
    const middle = await execute(order === 'audio first' ? meta.audio_next_call : meta.next_call);
    const last = await execute(order === 'audio first' ? meta.next_call : summary(middle).next_call);
    assert.equal([first, middle, last].flat().filter(entry => entry.type === 'audio').length, 2);
    assert.equal(summary(last).audio_coverage, 'complete'); assert.equal(summary(last).has_more, false);
    assert.equal(calls.filter(body => body.modalities.length === 1 && !body.cursor).length, 1);
  });
}

test('duplicate-only audio tail after a complete supplement finishes without resending media', async () => {
  const { instance } = gateway(body => body.modalities.length === 1
    ? mediaPage(0, 2, [], [[0, 2]], null)
    : !body.cursor ? mediaPage(0, 2, [0], [], token(1))
      : body.cursor === token(1) ? mediaPage(0, 2, [1], [], token(2)) : mediaPage(0, 2, [], [[0, 2]], token(3)));
  const pages = await followPages(instance, { start_seconds: 0, end_seconds: 2, modalities: ['frames', 'audio'] });
  assert.equal(pages.length, 3); assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 1);
  assert.equal(summary(pages.at(-1)).has_more, false);
});

test('legacy unlabeled batches retain all blocks and declare unknown coverage', async () => {
  for (const withMetadata of [true, false]) {
    const blocks = [{ type: 'text', text: 'Soundtrack part one' }, audio,
      { type: 'text', text: 'Soundtrack part two' }, { ...audio, data: 'ZGVm' }];
    const { instance } = gateway(() => withMetadata ? currentPage(0, 20, [], false, 'present', true, blocks)
      : { video_id: id, content: blocks });
    const result = await instance.read(id, { start_seconds: 0, end_seconds: 20, modalities: ['audio'] }, signal);
    assert.equal(result.filter(entry => entry.type === 'audio').length, 2);
    assert.equal(summary(result).audio_coverage, 'unknown'); assert.equal(summary(result).audio_unverified, true);
    assert.match(summary(result).audio_guidance, /Do not assume.*complete/);
  }
});

test('invalid and out-of-window audio labels fail instead of proving page-window coverage', async () => {
  for (const label of ['Audio [10.000s, 5.000s]', 'Audio [-1.000s, 10.000s]', 'Audio [0.000s, 30.000s]', 'Audio [oops, 10s]']) {
    const { instance } = gateway(() => currentPage(0, 20, [], false, 'present', true, [{ type: 'text', text: label }, audio]));
    await assert.rejects(instance.read(id, { start_seconds: 0, end_seconds: 20, modalities: ['audio'] }, signal), /audio time|Audio time/i);
  }
});

test('millisecond label rounding merges floating-point-adjacent chunks without creating a gap', async () => {
  const { instance } = gateway(() => mediaPage(90.0000000001, 110, [], [[90, 100], [100.0000000002, 110]], null));
  const result = summary(await instance.read(id, { start_seconds: 90.0000000001, end_seconds: 110, modalities: ['audio'] }, signal));
  assert.equal(result.audio_coverage, 'complete'); assert.equal(result.has_more, false);
});


test('last new frames survive a duplicated audio chunk and a redundant upstream cursor after full supplementation', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? mediaPage(0, 60, [], [[0, 30], [30, 60]], null)
    : !body.cursor ? mediaPage(0, 60, [0, 10, 20], [], token(1))
      : mediaPage(0, 60, [30, 40, 50], [[0, 30]], token(2)));
  const first = await instance.read(id, { start_seconds: 0, end_seconds: 60, fps: 0.1 }, signal);
  const { video_id, ...next } = summary(first).next_call;
  const last = await instance.read(video_id, next, signal);
  assert.equal([...first, ...last].filter(entry => entry.type === 'image').length, 6);
  assert.equal(last.filter(entry => entry.type === 'image').length, 3);
  assert.equal(last.filter(entry => entry.type === 'audio').length, 0);
  assert.equal(summary(last).audio_coverage, 'complete'); assert.equal(summary(last).has_more, false);
  assert.equal(calls.length, 3);
});

test('independent audio-only reads without cursors never inherit another audio-only chain coverage', async () => {
  let starts = 0;
  const { instance, calls } = gateway(body => body.cursor ? mediaPage(0, 60, [], [[30, 60]], null)
    : mediaPage(0, 60, [], [[0, 30]], token(++starts)));
  const original = { start_seconds: 0, end_seconds: 60, modalities: ['audio'] };
  const first = await instance.read(id, original, signal);
  const independent = await instance.read(id, original, signal);
  for (const page of [first, independent]) {
    assert.equal(page.filter(entry => entry.type === 'audio').length, 1);
    assert.equal(summary(page).audio_already_returned, undefined);
    assert.equal(summary(page).audio_coverage, 'partial');
    const { video_id, ...next } = summary(page).next_call;
    const final = await instance.read(video_id, next, signal);
    assert.equal(final.filter(entry => entry.type === 'audio').length, 1);
    assert.equal(summary(final).audio_coverage, 'complete');
  }
  assert.equal(calls.length, 4);
});

test('all disjoint missing audio ranges remain visible at the final gateway page', async () => {
  const { instance } = gateway(() => mediaPage(0, 50, [], [[10, 20], [30, 40]], null));
  const meta = summary(await instance.read(id, { start_seconds: 0, end_seconds: 50, modalities: ['audio'] }, signal));
  assert.equal(meta.has_more, true); assert.equal(meta.audio_coverage, 'partial');
  assert.deepEqual(meta.audio_missing_ranges, [[0, 10], [20, 30], [40, 50]]);
  assert.deepEqual(meta.audio_next_call, { video_id: id, start_seconds: 0, end_seconds: 10, modalities: ['audio'] });
});


test('duplicate-only main audio page hands off to the retained independent supplement cursor', async () => {
  const { instance, calls } = gateway(body => {
    if (body.modalities.length === 1) return body.cursor
      ? mediaPage(0, 60, [], [[30, 60]], null) : mediaPage(0, 60, [], [[0, 30]], token(9));
    if (!body.cursor) return mediaPage(0, 60, [0, 10, 20], [], token(1));
    if (body.cursor === token(1)) return mediaPage(0, 60, [30, 40, 50], [], token(2));
    return mediaPage(0, 60, [], [[0, 30]], token(3));
  });
  const pages = await followPages(instance, { start_seconds: 0, end_seconds: 60, fps: 0.1, modalities: ['frames', 'audio'] });
  const handoff = summary(pages[2]);
  assert.equal(handoff.audio_coverage, 'partial'); assert.equal(handoff.next_cursor, undefined);
  assert.deepEqual(handoff.next_call, { video_id: id, start_seconds: 0, end_seconds: 60, fps: 0.1, modalities: ['audio'], cursor: token(9) });
  assert.equal(pages.flat().filter(entry => entry.type === 'image').length, 6);
  assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 2);
  assert.equal(summary(pages.at(-1)).audio_coverage, 'complete');
  assert.ok(!calls.some(body => body.cursor === token(3)));
});

test('duplicate-only completed frame chain without a separate cursor exposes its missing-range recovery', async () => {
  const { instance, calls } = gateway(body => {
    if (body.start_seconds === 30) return mediaPage(30, 60, [], [[30, 60]], null);
    if (!body.cursor) return mediaPage(0, 60, [0, 10, 20, 30, 40, 50], [[0, 30]], token(1));
    return mediaPage(0, 60, [], [[0, 30]], token(2));
  });
  const pages = await followPages(instance, { start_seconds: 0, end_seconds: 60, fps: 0.1, modalities: ['frames', 'audio'] });
  assert.deepEqual(summary(pages[1]).audio_missing_ranges, [[30, 60]]);
  assert.equal(summary(pages[1]).next_call.start_seconds, 30);
  assert.equal(summary(pages[1]).next_call.cursor, undefined);
  assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 2);
  assert.ok(!calls.some(body => body.cursor === token(2)));
});


test('lagging supplement duplicate page hands off to the first uncovered range', async () => {
  const { instance, calls } = gateway(body => {
    if (body.modalities.length === 1) {
      if (body.start_seconds === 40) return mediaPage(40, 60, [], [[40, 60]], null);
      return body.cursor ? mediaPage(0, 60, [], [[20, 40]], token(10))
        : mediaPage(0, 60, [], [[0, 20]], token(9));
    }
    return body.cursor ? mediaPage(0, 60, [30, 40, 50], [[20, 40]], null)
      : mediaPage(0, 60, [0, 10, 20], [], token(1));
  });
  const pages = await followPages(instance, { start_seconds: 0, end_seconds: 60, fps: 0.1, modalities: ['frames', 'audio'] });
  const duplicatePage = summary(pages[2]);
  assert.equal(duplicatePage.audio_coverage, 'partial');
  assert.deepEqual(duplicatePage.audio_missing_ranges, [[40, 60]]);
  assert.deepEqual(duplicatePage.next_call, { video_id: id, start_seconds: 40, end_seconds: 60, fps: 0.1, modalities: ['audio'] });
  assert.equal(pages[2].filter(entry => entry.type === 'audio').length, 0);
  assert.equal(pages.flat().filter(entry => entry.type === 'image').length, 6);
  assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 3);
  assert.equal(summary(pages.at(-1)).audio_coverage, 'complete');
  assert.ok(!calls.some(body => body.cursor === token(10)));
});

for (const failure of ['timeout', 'invalid response', 'output overflow']) {
  test(`a sent supplement cursor is not advertised after ${failure}`, async () => {
    const { instance } = gateway(body => {
      if (body.modalities.length === 1) {
        if (!body.cursor) return mediaPage(0, 60, [], [[0, 20]], token(9));
        if (failure === 'timeout') throw new RemoteError(504, 'gateway');
        if (failure === 'invalid response') return { video_id: id, content: [{ type: 'audio', mimeType: 'audio/wav', data: 'INVALID' }] };
        return mediaPage(0, 60, [], [[20, 40]], token(10));
      }
      return body.cursor ? mediaPage(0, 60, [30, 40, 50], [[30, 40]], null)
        : mediaPage(0, 60, [0, 10, 20], [], token(1));
    });
    const original = { start_seconds: 0, end_seconds: 60, fps: 0.1, modalities: ['frames', 'audio'] };
    const first = summary(await instance.read(id, original, signal));
    const { video_id: supplementId, ...supplementArgs } = first.audio_next_call;
    if (failure === 'output overflow') await instance.read(supplementId, supplementArgs, signal, () => false);
    else await assert.rejects(instance.read(supplementId, supplementArgs, signal));
    const { video_id, ...next } = first.next_call;
    const final = summary(await instance.read(video_id, next, signal));
    assert.deepEqual(final.audio_ranges, [[0, 20], [30, 40]]);
    assert.deepEqual(final.audio_missing_ranges, [[20, 30], [40, 60]]);
    assert.deepEqual(final.next_call, { video_id: id, start_seconds: 20, end_seconds: 30, fps: 0.1, modalities: ['audio'] });
    assert.equal(final.audio_next_call.cursor, undefined);
    assert.ok(!JSON.stringify(final).includes(token(9)) && !JSON.stringify(final).includes(token(10)));
  });
}

test('parameter rejection does not detach an unsent valid supplement cursor', async () => {
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? mediaPage(0, 60, [], [[0, 20]], token(9))
    : body.cursor ? mediaPage(0, 60, [30, 40, 50], [[20, 40]], null)
      : mediaPage(0, 60, [0, 10, 20], [], token(1)));
  const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 60, fps: 0.1 }, signal));
  const { video_id: supplementId, ...supplementArgs } = first.audio_next_call;
  await assert.rejects(instance.read(supplementId, { ...supplementArgs, end_seconds: 50 }, signal), /does not match/);
  const { video_id, ...next } = first.next_call;
  const final = summary(await instance.read(video_id, next, signal));
  assert.equal(final.audio_next_call.cursor, token(9));
  assert.equal(calls.length, 3);
});

test('a successful supplement replaces its consumed shared cursor only after delivery', async () => {
  const { instance } = gateway(body => {
    if (body.modalities.length === 1) return body.cursor
      ? mediaPage(0, 60, [], [[20, 40]], token(10)) : mediaPage(0, 60, [], [[0, 20]], token(9));
    return body.cursor ? mediaPage(0, 60, [30, 40, 50], [], null)
      : mediaPage(0, 60, [0, 10, 20], [], token(1));
  });
  const first = summary(await instance.read(id, { start_seconds: 0, end_seconds: 60, fps: 0.1 }, signal));
  const { video_id: supplementId, ...supplementArgs } = first.audio_next_call;
  const supplement = summary(await instance.read(supplementId, supplementArgs, signal));
  assert.equal(supplement.next_call.cursor, token(10));
  const { video_id, ...next } = first.next_call;
  const final = summary(await instance.read(video_id, next, signal));
  assert.equal(final.audio_next_call.cursor, token(10));
  assert.deepEqual(final.audio_ranges, [[0, 40]]);
});

function trackDurations(response, duration = 2188.586, videoDuration = 2188.5666666666666) {
  const metadata = { ...JSON.parse(response.content[0].text), duration_seconds: duration, video_duration_seconds: videoDuration, source_fps: 30 };
  return { ...response, content: [{ type: 'text', text: JSON.stringify(metadata) }, ...response.content.slice(1)] };
}

const tailStart = 2180;
const tailEnd = 2188.586;
const visualEnd = 2188.5666666666666;
const tailTimes = [2180, 2182, 2184, 2186, 2188];

for (const modalities of [['frames'], ['frames', 'audio'], ['audio']]) {
  test(`different track endpoints preserve the real 30 fps video tail: ${modalities.join('+')}`, async () => {
    const wantsAudio = modalities.includes('audio');
    const { instance, calls } = gateway(() => trackDurations(mediaPage(tailStart, tailEnd,
      modalities.includes('frames') ? tailTimes : [], wantsAudio ? [[tailStart, tailEnd]] : [], null,
      wantsAudio ? 'present' : 'not_requested')));
    const options = { start_seconds: tailStart, end_seconds: tailEnd, fps: 0.5, modalities };
    const content = await instance.read(id, options, signal);
    const meta = summary(content);
    assert.equal(meta.frame_count, modalities.includes('frames') ? 5 : 0);
    assert.equal(meta.has_more, false); assert.equal(meta.next_call, null);
    assert.deepEqual(meta.window_seconds, [tailStart, tailEnd]);
    assert.deepEqual(calls, [options]);
    if (wantsAudio) {
      assert.equal(meta.audio_coverage, 'complete');
      assert.deepEqual(meta.audio_ranges, [[tailStart, tailEnd]]);
      assert.deepEqual(content.filter(entry => entry.type === 'audio'), [chunk(tailStart, tailEnd)[1]]);
    }
  });
}

for (const modalities of [['frames', 'audio'], ['audio']]) {
  test(`audio EOF stays separate from the visual EOF across a summary-free cursor: ${modalities.join('+')}`, async () => {
    const split = 2188.567;
    const { instance, calls } = gateway(body => body.cursor
      ? { video_id: id, has_more: false, next_cursor: null, content: chunk(split, tailEnd) }
      : trackDurations(mediaPage(tailStart, 2191, modalities.includes('frames') ? tailTimes : [], [[tailStart, split]], token(1))));
    const options = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, resolution: 360, modalities };
    const pages = await followPages(instance, options);
    assert.equal(pages.length, 2);
    assert.equal(summary(pages[0]).audio_coverage, 'partial');
    assert.deepEqual(summary(pages[0]).audio_missing_ranges, [[split, tailEnd]]);
    assert.deepEqual(summary(pages[0]).next_call, { video_id: id, ...options, cursor: token(1) });
    assert.equal(summary(pages[1]).audio_coverage, 'complete');
    assert.deepEqual(summary(pages[1]).audio_ranges, [[tailStart, tailEnd]]);
    assert.equal(summary(pages[1]).has_more, false);
    assert.equal(pages.flat().filter(entry => entry.type === 'image').length, modalities.includes('frames') ? 5 : 0);
    assert.deepEqual(pages.flat().filter(entry => entry.type === 'audio').map(entry => entry.data),
      [chunk(tailStart, split)[1].data, chunk(split, tailEnd)[1].data]);
    assert.deepEqual(calls, [options, { ...options, cursor: token(1) }]);
  });
}

for (const end of [tailEnd, 2191]) {
  test(`terminal visual coverage keeps the actual audio tail as a recoverable gap through ${end}`, async () => {
    const split = 2188.567;
    const { instance, calls } = gateway(body => trackDurations(mediaPage(body.start_seconds, body.end_seconds,
      body.modalities.includes('frames') ? tailTimes : [], [[body.start_seconds, body.modalities.includes('frames') ? split : tailEnd]], null)));
    const original = { start_seconds: tailStart, end_seconds: end, fps: 0.5, modalities: ['frames', 'audio'] };
    const first = await instance.read(id, original, signal);
    const meta = summary(first);
    assert.equal(meta.audio_coverage, 'partial');
    assert.deepEqual(meta.audio_missing_ranges, [[split, tailEnd]]);
    assert.deepEqual(meta.next_call, { video_id: id, ...original, start_seconds: split, end_seconds: tailEnd, modalities: ['audio'] });
    const { video_id, ...recovery } = meta.next_call;
    const last = await instance.read(video_id, recovery, signal);
    assert.equal(summary(last).audio_coverage, 'complete'); assert.equal(summary(last).has_more, false);
    assert.deepEqual(summary(last).window_seconds, [split, tailEnd]);
    assert.equal(last.filter(entry => entry.type === 'audio').length, 1);
    assert.deepEqual(calls, [original, recovery]);
  });
}

for (const modalities of [['frames', 'audio'], ['audio']]) {
  test(`known media EOF completes a request beyond both tracks without a post-EOF todo: ${modalities.join('+')}`, async () => {
    const { instance } = gateway(() => trackDurations(mediaPage(tailStart, 2191,
      modalities.includes('frames') ? tailTimes : [], [[tailStart, tailEnd]], null)));
    const content = await instance.read(id, { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, modalities }, signal);
    const meta = summary(content);
    assert.equal(meta.audio_coverage, 'complete'); assert.equal(meta.has_more, false);
    assert.equal(meta.audio_next_call, undefined); assert.equal(meta.audio_missing_ranges, undefined);
    assert.deepEqual(meta.window_seconds, [tailStart, 2191]);
    assert.deepEqual(meta.audio_ranges, [[tailStart, tailEnd]]);
  });
}

test('a full-window supplement preserves and deduplicates audio beyond the visual endpoint', async () => {
  const original = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, resolution: 360, modalities: ['frames', 'audio'] };
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? trackDurations(mediaPage(tailStart, 2191, [], [[tailStart, tailEnd]], null))
    : body.cursor ? { video_id: id, has_more: false, next_cursor: null, content: [
      ...tailTimes.slice(2).flatMap(time => [{ type: 'text', text: `Frame at ${time} seconds` }, image]), ...chunk(tailStart, tailEnd) ] }
      : trackDurations(mediaPage(tailStart, 2191, tailTimes.slice(0, 2), [], token(1)), null));
  const pages = await followPages(instance, original);
  assert.equal(pages.length, 2);
  assert.equal(pages.flat().filter(entry => entry.type === 'image').length, 5);
  assert.deepEqual(pages.flat().filter(entry => entry.type === 'audio'), [chunk(tailStart, tailEnd)[1]]);
  assert.equal(summary(pages[0]).audio_coverage, 'complete');
  assert.equal(summary(pages[1]).audio_already_returned, true);
  assert.equal(summary(pages[1]).audio_coverage, 'complete'); assert.equal(summary(pages[1]).has_more, false);
  assert.deepEqual(calls, [original, { ...original, modalities: ['audio'] }, { ...original, cursor: token(1) }]);
});

test('a paginated supplement retains the audio-only tail after a duplicate mixed page', async () => {
  const split = 2188.567;
  const original = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, modalities: ['frames', 'audio'] };
  const { instance, calls } = gateway(body => {
    if (body.modalities.length === 1) return body.cursor
      ? { video_id: id, has_more: false, next_cursor: null, content: chunk(split, tailEnd) }
      : trackDurations(mediaPage(tailStart, 2191, [], [[tailStart, split]], token(9)));
    return body.cursor ? { video_id: id, has_more: true, next_cursor: token(2), content: chunk(tailStart, split) }
      : trackDurations(mediaPage(tailStart, 2191, tailTimes, [], token(1)), null);
  });
  const pages = await followPages(instance, original);
  assert.equal(pages.length, 3);
  for (const page of pages.slice(0, 2)) {
    assert.equal(summary(page).audio_coverage, 'partial');
    assert.deepEqual(summary(page).audio_missing_ranges, [[split, tailEnd]]);
  }
  assert.deepEqual(summary(pages[1]).next_call, { video_id: id, ...original, modalities: ['audio'], cursor: token(9) });
  assert.equal(pages[1].filter(entry => entry.type === 'audio').length, 0);
  assert.equal(summary(pages[2]).audio_coverage, 'complete'); assert.equal(summary(pages[2]).has_more, false);
  assert.equal(pages.flat().filter(entry => entry.type === 'audio').length, 2);
  assert.equal(pages.flat().filter(entry => entry.type === 'image').length, 5);
  assert.ok(!calls.some(body => body.cursor === token(2)));
});

test('an audio-only window may start after the visual track has ended', async () => {
  const start = 2188.57;
  const { instance } = gateway(() => trackDurations(mediaPage(start, tailEnd, [], [[start, tailEnd]], null)));
  const content = await instance.read(id, { start_seconds: start, end_seconds: tailEnd, fps: 0.5, modalities: ['audio'] }, signal);
  assert.equal(summary(content).audio_coverage, 'complete'); assert.equal(summary(content).has_more, false);
  assert.deepEqual(content.filter(entry => entry.type === 'audio'), [chunk(start, tailEnd)[1]]);
});

test('invalid or pre-window total durations cannot create an empty audio window', async () => {
  for (const duration of [null, '2188.586', NaN, Infinity, -1, 0, tailStart, tailStart - 1]) {
    const { instance } = gateway(() => trackDurations(mediaPage(tailStart, tailEnd, [], [[tailStart, tailEnd]], null), duration));
    const content = await instance.read(id, { start_seconds: tailStart, end_seconds: tailEnd, modalities: ['audio'] }, signal);
    assert.equal(summary(content).audio_coverage, 'complete');
    assert.deepEqual(summary(content).audio_ranges, [[tailStart, tailEnd]]);
  }
});

for (const modalities of [['frames', 'audio'], ['audio']]) {
  test(`a later track endpoint never widens the original audio window or its 1ms tolerance: ${modalities.join('+')}`, async () => {
    const options = { start_seconds: tailStart, end_seconds: tailEnd, fps: 0.5, modalities };
    const times = modalities.includes('frames') ? tailTimes : [];
    for (const range of [[tailStart - 0.002, tailEnd], [tailStart, tailEnd + 0.002]]) {
      const { instance } = gateway(() => trackDurations(mediaPage(tailStart, tailEnd, times, [range], null), 2200));
      await assert.rejects(instance.read(id, options, signal), /Audio time range leaves the requested window/);
    }
    const allowed = gateway(() => trackDurations(mediaPage(tailStart, tailEnd, times, [[tailStart - 0.001, tailEnd + 0.001]], null), 2200));
    assert.equal(summary(await allowed.instance.read(id, options, signal)).audio_coverage, 'complete');
    const beforeEof = 2188.58;
    const bounded = gateway(() => trackDurations(mediaPage(tailStart, beforeEof, times, [[tailStart, beforeEof]], null)));
    assert.deepEqual(summary(await bounded.instance.read(id, { ...options, end_seconds: beforeEof }, signal)).audio_ranges, [[tailStart, beforeEof]]);
    const beyondEof = gateway(() => trackDurations(mediaPage(tailStart, 2191, times, [[tailStart, tailEnd + 0.002]], null)));
    await assert.rejects(beyondEof.instance.read(id, { ...options, end_seconds: 2191 }, signal), /Audio time range leaves the requested window/);
  });
}

test('legacy unlabeled whole-audio metadata must cover the audio endpoint rather than just the visual endpoint', async () => {
  const partial = gateway(() => trackDurations(currentPage(tailStart, visualEnd, [], false, 'present', true, [audio])));
  await assert.rejects(partial.instance.read(id, { start_seconds: tailStart, end_seconds: tailEnd, modalities: ['audio'] }, signal), /Audio covers only part of the window/);
  const whole = gateway(() => trackDurations(currentPage(tailStart, tailEnd, [], false, 'present', true, [audio])));
  const content = await whole.instance.read(id, { start_seconds: tailStart, end_seconds: 2191, modalities: ['audio'] }, signal);
  assert.equal(summary(content).audio_coverage, 'complete');
  assert.deepEqual(summary(content).audio_ranges, [[tailStart, tailEnd]]);
});

test('a summary-free standalone audio todo inherits the matching mixed chain media EOF', async () => {
  const split = 2188.567;
  const original = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, modalities: ['frames', 'audio'] };
  const { instance, calls } = gateway(body => body.modalities.length === 1
    ? { video_id: id, has_more: false, next_cursor: null, content: chunk(split, tailEnd) }
    : body.cursor ? { video_id: id, has_more: false, next_cursor: null, content:
      tailTimes.slice(2).flatMap(time => [{ type: 'text', text: `Frame at ${time} seconds` }, image]) }
      : trackDurations(mediaPage(tailStart, 2191, tailTimes.slice(0, 2), [[tailStart, split]], token(1))));
  const first = await instance.read(id, original, signal);
  const separate = await instance.read(id, { ...original, modalities: ['audio'] }, signal);
  assert.equal(summary(separate).audio_coverage, 'complete'); assert.equal(summary(separate).has_more, false);
  assert.deepEqual(summary(separate).audio_ranges, [[tailStart, tailEnd]]);
  const { video_id, ...next } = summary(first).next_call;
  const last = await instance.read(video_id, next, signal);
  assert.equal(summary(last).audio_coverage, 'complete'); assert.equal(summary(last).has_more, false);
  assert.equal(summary(last).audio_already_returned, true);
  assert.equal([first, separate, last].flat().filter(entry => entry.type === 'audio').length, 2);
  assert.equal(calls.length, 3);
});

test('invalid supplement audio cannot narrow the original pending window through its metadata', async () => {
  const split = 2188.567;
  const original = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, modalities: ['frames', 'audio'] };
  const { instance } = gateway(body => body.modalities.length === 1
    ? trackDurations(mediaPage(tailStart, 2191, [], [[tailStart, tailEnd]], null), split)
    : body.cursor ? { video_id: id, has_more: false, next_cursor: null, content: chunk(tailStart, split) }
      : trackDurations(mediaPage(tailStart, 2191, tailTimes, [], token(1)), null));
  const first = await instance.read(id, original, signal);
  assert.match(summary(first).audio_guidance, /Audio time range leaves the requested window/);
  assert.equal(first.filter(entry => entry.type === 'audio').length, 0);
  const { video_id, ...next } = summary(first).next_call;
  const last = await instance.read(video_id, next, signal);
  assert.equal(summary(last).audio_coverage, 'partial');
  assert.deepEqual(summary(last).audio_missing_ranges, [[split, 2191]]);
  assert.deepEqual(summary(last).next_call, { video_id: id, ...original, start_seconds: split, modalities: ['audio'] });
});

for (const extra of [0, 0.002]) {
  test(`a validated pending empty supplement retains EOF for a summary-free audio tail with ${extra}s overrun`, async () => {
    const original = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, modalities: ['frames', 'audio'] };
    const { instance, calls } = gateway(body => body.modalities.length === 1
      ? trackDurations(mediaPage(tailStart, 2191, [], [], null, 'pending'))
      : body.cursor ? { video_id: id, has_more: false, next_cursor: null, content: chunk(tailStart, tailEnd + extra) }
        : trackDurations(mediaPage(tailStart, 2191, tailTimes, [], token(1)), null));
    const first = await instance.read(id, original, signal);
    const meta = summary(first);
    assert.equal(meta.audio_coverage, 'unknown'); assert.equal(meta.audio_status, 'pending');
    assert.deepEqual(meta.audio_ranges, []);
    assert.equal(first.filter(entry => entry.type === 'audio').length, 0);
    assert.deepEqual(meta.next_call, { video_id: id, ...original, cursor: token(1) });
    const { video_id, ...next } = meta.next_call;
    if (extra) await assert.rejects(instance.read(video_id, next, signal), /Audio time range leaves the requested window/);
    else {
      const last = await instance.read(video_id, next, signal);
      const final = summary(last);
      assert.equal(final.audio_coverage, 'complete'); assert.equal(final.has_more, false);
      assert.equal(final.audio_next_call, undefined); assert.equal(final.audio_missing_ranges, undefined);
      assert.deepEqual(final.audio_ranges, [[tailStart, tailEnd]]);
      assert.deepEqual(final.window_seconds, [tailStart, 2191]);
      assert.deepEqual(last.filter(entry => entry.type === 'audio'), [chunk(tailStart, tailEnd)[1]]);
    }
    assert.deepEqual(calls, [original, { ...original, modalities: ['audio'] }, { ...original, cursor: token(1) }]);
  });
}

for (const invalidWindow of [true, false]) {
  test(`${invalidWindow ? 'an invalid pending window' : 'present without audio'} cannot narrow the original audio window through an empty supplement`, async () => {
    const original = { start_seconds: tailStart, end_seconds: 2191, fps: 0.5, modalities: ['frames', 'audio'] };
    const { instance } = gateway(body => body.modalities.length === 1
      ? trackDurations(mediaPage(invalidWindow ? tailStart - 1 : tailStart, 2191, [], [], null, invalidWindow ? 'pending' : 'present'), 2188.567)
      : body.cursor ? { video_id: id, has_more: false, next_cursor: null, content: chunk(tailStart, tailEnd) }
        : trackDurations(mediaPage(tailStart, 2191, tailTimes, [], token(1)), null));
    const first = await instance.read(id, original, signal);
    assert.match(summary(first).audio_guidance, invalidWindow ? /Video page does not match the requested window/ : /Audio is unavailable/);
    assert.deepEqual(summary(first).audio_ranges, []);
    const { video_id, ...next } = summary(first).next_call;
    const last = await instance.read(video_id, next, signal);
    assert.equal(summary(last).audio_coverage, 'partial');
    assert.deepEqual(summary(last).audio_ranges, [[tailStart, tailEnd]]);
    assert.deepEqual(summary(last).audio_missing_ranges, [[tailEnd, 2191]]);
    assert.deepEqual(summary(last).next_call, { video_id: id, ...original, start_seconds: tailEnd, modalities: ['audio'] });
  });
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLocalPath } from '../dist/media.js';

// Pure lexical tests: none of these values is passed to a filesystem API.
test('win32 rejects UNC variants, device namespaces and ambiguous roots before filesystem access', () => {
  for (const path of [
    String.raw`\\host\share\a.wav`, '//host/share/a.wav', String.raw`/\host/share/a.wav`, String.raw`\/host\share\a.wav`,
    String.raw`\\?\C:\a.wav`, '//?/C:/a.wav', String.raw`\\.\NUL`, '//./pipe/name',
    String.raw`\??\C:\a.wav`, '/??/C:/a.wav', String.raw`\Device\Mup\host\share\a.wav`,
    '/a.wav', String.raw`\a.wav`, 'C:a.wav', 'a.wav', 'file://host/share/a.wav', 'file:///C:/a.wav',
    'C:/folder/a.wav:secret', 'C:/folder/a.wav::$DATA', 'C:/folder/../a.wav', 'C:/folder/./a.wav',
    'C:/folder /a.wav', 'C:/folder./a.wav', 'C:/folder/a.wav ', 'C:/folder/a.wav.', 'C://folder/a.wav',
    'C:/folder/a?.wav', 'C:/folder/a*.wav', 'C:/folder/a|b.wav', 'C:/folder/a\u0000.wav',
  ]) assert.throws(() => validateLocalPath(path, 'win32'), undefined, path);
});

test('win32 rejects reserved device names in every segment and with extensions', () => {
  for (const name of ['CON', 'PRN', 'AUX', 'NUL', 'COM0', 'COM1', 'COM9', 'LPT0', 'LPT1', 'LPT9', 'COM¹', 'COM²', 'COM³', 'LPT¹', 'LPT²', 'LPT³', 'CLOCK$', 'CONIN$', 'CONOUT$']) {
    assert.throws(() => validateLocalPath(`C:/safe/${name}.wav`, 'win32'), undefined, name);
    assert.throws(() => validateLocalPath(`C:/safe/${name} .wav`, 'win32'), undefined, name);
    assert.throws(() => validateLocalPath(`C:/${name.toLowerCase()}/a.wav`, 'win32'), undefined, name);
  }
});

test('win32 accepts explicit drive-letter paths and rechecks canonical path values with the same policy', () => {
  for (const path of [String.raw`C:\recordings\a.wav`, 'c:/recordings/a.wav', String.raw`E:\one/two\a.wav`, 'D:/.recordings/COM10.wav', 'Z:/中文/音频.wav'])
    assert.doesNotThrow(() => validateLocalPath(path, 'win32'));
  assert.throws(() => validateLocalPath('//host/share/canonical.wav', 'win32'));
  assert.doesNotThrow(() => validateLocalPath('/tmp/a.wav', 'linux'));
});

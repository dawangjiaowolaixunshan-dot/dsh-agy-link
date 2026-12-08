import '../helpers/client-render.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBtwComposerSummary } from '../../src/client/btw-card.ts';

test('btw-card: buildBtwComposerSummary formats concise conclusion with prefix and topic', () => {
  const out = buildBtwComposerSummary({
    question: '  media-transcode.ts   uses which encoder? ',
    answer: 'Uses h264_videotoolbox on macOS.\n\n\nFalls back to libx264 on failure.',
  });
  assert.match(out, /^\[Side-Check Conclusion\] \(media-transcode\.ts uses which encoder\?\)\n/);
  assert.ok(out.includes('Uses h264_videotoolbox on macOS.\n\nFalls back to libx264 on failure.'));
});

test('btw-card: buildBtwComposerSummary trims overly long answers while preserving head and tail', () => {
  const longAnswer = 'A'.repeat(1000) + 'MIDDLE_NOISE' + 'Z'.repeat(500);
  const out = buildBtwComposerSummary(
    { question: 'long check', answer: longAnswer },
    (k) => (k === 'btw.insertPrefix' ? '[Side-Check Conclusion]' : k),
  );
  assert.ok(out.startsWith('[Side-Check Conclusion] (long check)\n'));
  assert.ok(out.includes('\n...\n'));
  assert.ok(out.endsWith('Z'.repeat(260)));
  assert.ok(out.length < 1300);
});

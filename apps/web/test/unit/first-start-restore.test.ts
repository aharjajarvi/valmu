// T-039: which files of a chosen backup folder the first-start screen uploads.
import { describe, expect, it } from 'vitest';
import { filesToUpload } from '../../src/backup/first-start-data.ts';

const W = '01KF0E44M0AAAAAAAAAAAAAAAA';
const file = (name: string) => new File([new Uint8Array(1)], name);

describe('T-039 filesToUpload', () => {
  it('keeps the newest backup of each database (by the time and collision number in the name) and every attachment file once', () => {
    const object = `${'a'.repeat(64)}.venc`;
    const chosen = filesToUpload([
      file('valmu-instance-20260114T090000000Z.vbak'),
      file('valmu-instance-20260115T090000000Z.vbak'),
      file(`valmu-${W}-20260115T090000000Z.vbak`),
      file(`valmu-${W}-20260115T090000000Z-2.vbak`),
      file(`valmu-${W}-20260115T090000000Z-10.vbak`),
      file(object),
      file(object),
      file('.valmu-instance-20260116T090000000Z.vbak.partial'),
      file('notes.txt'),
      file('pre-restore-20260115T090000000Z.db'),
    ]).map((f) => f.name);
    expect(chosen).toEqual(['valmu-instance-20260115T090000000Z.vbak', `valmu-${W}-20260115T090000000Z-10.vbak`, object]);
  });
});

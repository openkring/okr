import { describe, expect, it } from 'vitest';
import { canSignUhuEntryVideo, checkUhuVideoFile, hasUhuVideoSource, isUhuEntryVideoPath, uhuEntryVideoPath, uhuVideoExtension } from './uhu-video.util';

const UUID = '123e4567-e89b-12d3-a456-426614174000';

describe('uhuVideoExtension', () => {
  it('reads the last extension lower-cased', () => {
    expect(uhuVideoExtension('Kurs.MOV')).toBe('mov');
    expect(uhuVideoExtension('a.b.mp4')).toBe('mp4');
  });
  it('returns undefined for other types and no dot', () => {
    expect(uhuVideoExtension('a.avi')).toBeUndefined();
    expect(uhuVideoExtension('mp4')).toBeUndefined();
  });
});

describe('isUhuEntryVideoPath', () => {
  it('accepts the path built for the same entry', () => {
    expect(isUhuEntryVideoPath('e1', uhuEntryVideoPath('e1', UUID, 'mp4'))).toBe(true);
  });
  it('rejects other entries, folders, missing uuids and trailing extensions', () => {
    expect(isUhuEntryVideoPath('e2', uhuEntryVideoPath('e1', UUID, 'mp4'))).toBe(false);
    expect(isUhuEntryVideoPath('e1', 'tenant/scs/finance/x.pdf')).toBe(false);
    expect(isUhuEntryVideoPath('e1', 'uhu/library/e1/x.mp4')).toBe(false);
    expect(isUhuEntryVideoPath('e1', 'uhu/library/e1/' + UUID + '.mp4.exe')).toBe(false);
    expect(isUhuEntryVideoPath('e/1', 'uhu/library/e/1/' + UUID + '.mp4')).toBe(false);
  });
});

describe('checkUhuVideoFile', () => {
  it('checks type and size', () => {
    expect(checkUhuVideoFile({ name: 'a.webm', size: 209715200 })).toBe('ok');
    expect(checkUhuVideoFile({ name: 'a.webm', size: 209715201 })).toBe('size');
    expect(checkUhuVideoFile({ name: 'a.avi', size: 10 })).toBe('type');
  });
});

describe('canSignUhuEntryVideo', () => {
  const e = (state: 'draft' | 'review' | 'published' | 'hidden', isArchived = false, authorPersonKey = 'a') => ({ state, isArchived, authorPersonKey });
  const reader = { personKey: 'r', isModerator: false };
  const author = { personKey: 'a', isModerator: false };
  const mod = { personKey: 'm', isModerator: true };
  it('lets a reader see a published entry only', () => {
    expect(canSignUhuEntryVideo(e('published'), reader)).toBe('reader');
    expect(canSignUhuEntryVideo(e('draft'), reader)).toBeUndefined();
    expect(canSignUhuEntryVideo(e('published', true), reader)).toBeUndefined();
  });
  it('lets the author see their own entry unless hidden or archived', () => {
    expect(canSignUhuEntryVideo(e('draft'), author)).toBe('author');
    expect(canSignUhuEntryVideo(e('published'), author)).toBe('author');
    expect(canSignUhuEntryVideo(e('hidden'), author)).toBeUndefined();
    expect(canSignUhuEntryVideo(e('published', true), author)).toBeUndefined();
  });
  it('lets a moderator see every entry', () => {
    expect(canSignUhuEntryVideo(e('hidden'), mod)).toBe('moderator');
    expect(canSignUhuEntryVideo(e('published', true), mod)).toBe('moderator');
  });
});

describe('hasUhuVideoSource', () => {
  const doc = 'uhu/library/e1/11111111-1111-1111-1111-111111111111.mp4';
  it('refuses to submit a video entry without a link or an upload', () => {
    expect(hasUhuVideoSource({ kind: 'video', videoUrl: '', videoDocumentKey: '' })).toBe(false);
  });
  it('accepts a video entry with a link or an uploaded file', () => {
    expect(hasUhuVideoSource({ kind: 'video', videoUrl: 'https://youtu.be/dQw4w9WgXcQ', videoDocumentKey: '' })).toBe(true);
    expect(hasUhuVideoSource({ kind: 'video', videoUrl: '', videoDocumentKey: doc })).toBe(true);
  });
  it('never blocks a guide', () => {
    expect(hasUhuVideoSource({ kind: 'guide', videoUrl: '', videoDocumentKey: '' })).toBe(true);
  });
});

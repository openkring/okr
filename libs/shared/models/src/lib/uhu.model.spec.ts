import { describe, expect, it } from 'vitest';

import {
  UhuFollowCollection,
  UhuFollowModel,
  UhuHelperCollection,
  UhuHelperModel,
  UhuLibraryCollection,
  UhuLibraryEntryModel,
  UhuRatedCollection,
  UhuRatingCollection,
  UhuRatingModel,
  UhuRatingQueueCollection,
  UhuReportCollection,
  UhuReportModel,
  UhuRequestCollection,
  UhuRequestContactPath,
  UhuRequestModel,
} from './uhu.model';

describe('UhuHelperModel', () => {
  it('starts as a free, unpaused first-level helper with no ratings', () => {
    const helper = new UhuHelperModel();
    expect(helper.level).toBe('1ls');
    expect(helper.languages).toEqual(['de']);
    expect(helper.channels).toEqual(['chat']);
    expect(helper.showClub).toBe(false);
    expect(helper.isPaused).toBe(false);
    expect(helper.thanksCount).toBe(0);
    expect(helper.ratingCount).toBe(0);
    expect(helper.ratingSum).toBe(0);
    expect(helper.compensation).toBeUndefined();
  });
});

describe('UhuRequestModel', () => {
  it('starts requested, chat only, without screen sharing', () => {
    const request = new UhuRequestModel();
    expect(request.state).toBe('requested');
    expect(request.preferredChannels).toEqual(['chat']);
    expect(request.allowsScreenSharing).toBe(false);
  });

  it('has no ratedAt: a timestamp would link the request to its anonymous rating', () => {
    expect('ratedAt' in new UhuRequestModel()).toBe(false);
  });
});

describe('UhuRatingModel', () => {
  it('lives in the shared uhu tenant and defaults to five stars', () => {
    const rating = new UhuRatingModel();
    expect(rating.tenants).toEqual(['uhu']);
    expect(rating.stars).toBe(5);
  });

  it('rates a helper by default, not a library entry', () => {
    expect(new UhuRatingModel().entryKey).toBe('');
  });

  it('names neither the requester nor the request', () => {
    const rating = new UhuRatingModel();
    expect('requesterPersonKey' in rating).toBe(false);
    expect('requestKey' in rating).toBe(false);
    expect('ratedAt' in rating).toBe(false);
  });
});

describe('UhuLibraryEntryModel', () => {
  it('starts as a free German draft guide in the uhu tenant', () => {
    const entry = new UhuLibraryEntryModel();
    expect(entry.tenants).toEqual(['uhu']);
    expect(entry.kind).toBe('guide');
    expect(entry.state).toBe('draft');
    expect(entry.language).toBe('de');
    expect(entry.price).toBe(0);
    expect(entry.allowKringReuse).toBe(false);
  });
});

describe('UhuFollowModel', () => {
  it('lives in the shared uhu tenant with no followed topics yet', () => {
    const follow = new UhuFollowModel();
    expect(follow.tenants).toEqual(['uhu']);
    expect(follow.topicKeys).toEqual([]);
  });
});

describe('UhuReportModel', () => {
  it('starts as an open report in the uhu tenant', () => {
    const report = new UhuReportModel();
    expect(report.tenants).toEqual(['uhu']);
    expect(report.state).toBe('open');
    expect(report.isArchived).toBe(false);
  });
});

describe('UHU collection names', () => {
  it('match the spec', () => {
    expect(UhuHelperCollection).toBe('uhu-helpers');
    expect(UhuRequestCollection).toBe('uhu-requests');
    expect(UhuRatingCollection).toBe('uhu-ratings');
    expect(UhuLibraryCollection).toBe('uhu-library');
    expect(UhuReportCollection).toBe('uhu-reports');
    expect(UhuRatingQueueCollection).toBe('uhu-rating-queue');
    expect(UhuRatedCollection).toBe('uhu-rated');
    expect(UhuRequestContactPath).toBe('private/contact');
    expect(UhuFollowCollection).toBe('uhu-follows');
  });
});

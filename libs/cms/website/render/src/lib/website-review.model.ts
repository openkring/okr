export type ReviewPageKind = 'impressum' | 'privacy' | 'terms' | 'styleguide';

export interface WebsiteReviewRow {
  siteId: string;
  name: string;
  tenantId: string;
  url: string | null;
  isArchived: boolean;
  lastPublishedAt?: string;
  lastPublishedBy?: string;
  draftChangedAt?: string;
  templateVersion?: string;
  /** url, null = missing, 'unknown' = probe failed */
  pages: Record<ReviewPageKind, string | null | 'unknown'>;
  cookieBannerEnabled: boolean;
}

export interface BrokenLink {
  url: string;
  foundOn: string[];
  status?: number;
  error?: string;
  uncheckable?: boolean;
}

export interface LinkCheckResult {
  siteId: string;
  pagesCrawled: number;
  urlsChecked: number;
  truncated: boolean;
  broken: BrokenLink[];
}

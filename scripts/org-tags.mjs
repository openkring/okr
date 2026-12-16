/** The topic tags of organisations: the German name used in the CSV files -> the i18n key stored in `org.tags`. */
const TOPIC_TAGS = {
  Finanz: '@tag.finance',
  IT: '@tag.it',
  Industrie: '@tag.industry',
  Dienstleistung: '@tag.service',
  Shop: '@tag.shop',
  Gastro: '@tag.gastro',
  Verwaltung: '@tag.administration',
  Ausbildung: '@tag.edu',
  Bau: '@tag.construction',
  Energie: '@tag.energy',
  Versicherung: '@tag.insurance',
  Sport: '@tag.sport',
  Kultur: '@tag.culture',
  Musik: '@tag.music',
  Jugend: '@tag.youth',
  Gesundheit: '@tag.health',
  Natur: '@tag.nature',
  Religion: '@tag.religion',
  Diverse: '@tag.misc',
};

export const TOPIC_TAG_KEYS = Object.values(TOPIC_TAGS);

/** 'a, b' -> ['a', 'b'] */
export const splitTags = (tags) => String(tags ?? '').split(',').map((t) => t.trim()).filter(Boolean);

/** German names become their key, everything else stays; no duplicates. */
export const toTagKeys = (tags) => [...new Set(splitTags(tags).map((t) => TOPIC_TAGS[t] ?? t))];

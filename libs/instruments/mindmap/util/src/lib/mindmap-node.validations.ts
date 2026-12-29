import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { MindmapNode } from '@okr/shared-models';
import { getSafeLinkUrl, stringValidations } from '@okr/shared-util-core';

/**
 * Whether the map can open this link: a web address, with or without http(s) in front. A path inside the app (`/calevent`,
 * `assets/…`) or a mail address would be read as the name of a website, so it is refused.
 */
export function isTopicLink(url: string): boolean {
  const safe = getSafeLinkUrl(url);
  if (!safe || url.trim().startsWith('/')) return false;
  const { hostname, username } = new URL(safe);
  return username === '' && (hostname.includes('.') || /^https?:/i.test(url.trim()));
}

/**
 * One topic as its dialog edits it. Place, order and folding are set on the map, not typed, so they carry no rules
 * here. The colour comes from the picker ('' = no box), so it is checked for type only, never capped.
 */
export const mindmapNodeValidations = staticSuite((node: MindmapNode) => {
  stringValidations('name', node.name, LONG_NAME_LENGTH);
  stringValidations('note', node.note, DESCRIPTION_LENGTH);
  stringValidations('url', node.url, URL_LENGTH);
  omitWhen(!node.url, () => {
    test('url', 'urlValid', () => {
      enforce(isTopicLink(node.url)).isTruthy();
    });
  });
  stringValidations('color', node.color);
});

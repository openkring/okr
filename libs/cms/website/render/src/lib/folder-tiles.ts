import type { FolderGalleries } from './folder-galleries';
import { tileImageSrc, type PublicTile } from './section-mapper';

/**
 * One image tile per theme / theme-less gallery of the album tree, in home order (TilesConfig source 'folders',
 * spec bka-website-cms §5.4). The card links to the generated theme or gallery page; [] without folderGalleries.
 */
export function folderTileItems(g: FolderGalleries | undefined, paths: { themePath: string; galleryPath: string }): PublicTile[] {
  if (!g) return [];
  const out: PublicTile[] = [];
  for (const entry of g.top) {
    const isTheme = entry.kind === 'theme';
    const found = isTheme ? g.themes.find((t) => t.slug === entry.slug) : g.galleries.find((x) => x.slug === entry.slug);
    if (!found) continue;
    out.push({
      value: '', icon: '', iconSrc: '', linkLabel: '',
      text: `${found.count} ${found.count === 1 ? 'Bild' : 'Bilder'}`,
      title: found.title,
      url: `/${isTheme ? paths.themePath : paths.galleryPath}/${found.slug}`,
      tone: 'primary',
      imageSrc: tileImageSrc(found.cover, 'cover'),
      imageFit: 'cover',
      color: '', kicker: '', subtitle: '', chips: [], facts: [], wide: false, textHtml: '', imageSrcDark: '',
    });
  }
  return out;
}

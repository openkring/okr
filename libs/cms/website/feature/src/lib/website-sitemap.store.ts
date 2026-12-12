import { computed, inject, Injectable } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { catchError, from, Observable, of, startWith, switchMap } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PageModel, SectionModel, WebsiteModel, WebsiteNode } from '@okr/shared-models';
import { fill, getFullName, hasRole, isOwnedBy } from '@okr/shared-util-core';
import { confirm, copyToClipboardDeferred, okrPrompt, resourceParams, showToast } from '@okr/shared-util-angular';

import { PageService } from '@okr/cms-page-data-access';
import { PageStore } from '@okr/cms-page-feature';
import { SectionService } from '@okr/cms-section-data-access';
import { WebsiteService } from '@okr/cms-website-data-access';
import { WebsiteNodeEditModal } from '@okr/cms-website-ui';
import {
  archiveNode, findNode, HOME_NODE_ID, findParentId, insertNode, moveNode, newNodeId, pageKeysInTree,
  reorderSiblings, setNodeHidden, siteWarnings, slugForSite, updateNode, WEBSITE_I18N_KEYS, WebsiteI18n,
  PublishProblem, PublishProblemCode, WebsiteNodeFormModel, WebsiteWarningCode, websiteUrl,
} from '@okr/cms-website-util';

import { WebsitePagePickerModal } from './website-page-picker.modal';

/** All nodes of a tree, depth first. */
function flatten(nodes: WebsiteNode[], out: WebsiteNode[] = []): WebsiteNode[] {
  for (const n of nodes) {
    out.push(n);
    if (n.children) flatten(n.children, out);
  }
  return out;
}

const PROBLEM_KEYS: Record<PublishProblemCode, keyof WebsiteI18n> = {
  pageMissing: 'problem_pageMissing', pageArchived: 'problem_pageArchived', pagePrivate: 'problem_pagePrivate',
  slugDuplicate: 'problem_slugDuplicate', pageDuplicate: 'problem_pageDuplicate', linkInvalid: 'problem_linkInvalid',
  homeMissing: 'problem_homeMissing', templateMissing: 'problem_templateMissing', noBaseRelease: 'problem_noBaseRelease',
  renderFailed: 'problem_renderFailed', domainMissing: 'problem_domainMissing', alreadyRunning: 'problem_alreadyRunning',
  hostingSiteInvalid: 'problem_hostingSiteInvalid',
  folderSlugInvalid: 'problem_folderSlugInvalid', folderSlugClash: 'problem_folderSlugClash',
};
const MAX_PROBLEM_LINES = 10;

/** Re-exported for the existing importers; defined next to the sitemap row builders. */
export { HOME_NODE_ID };

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MOVE_ERRORS: Record<string, keyof WebsiteI18n> = {
  'website.move.intoSelf': 'move_into_self',
  'website.move.notMenu': 'move_not_menu',
};

/*
 * STALE SNAPSHOT RULE (plan 1.153, Review Focus 2): two admins may edit the tree at the same time
 * and the last write wins. Every method therefore takes the tree from `latest()` AFTER its last
 * await (modal, alert, page write) and calls `saveTree` once with the tree it just computed —
 * never a snapshot captured before the await.
 */
export const _WebsiteSitemapStore = signalStore(
  withState({ siteId: '', isPublishing: false }),
  withProps(() => ({
    appStore: inject(AppStore),
    websiteService: inject(WebsiteService),
    pageService: inject(PageService),
    pageStore: inject(PageStore),
    sectionService: inject(SectionService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(WEBSITE_I18N_KEYS) as WebsiteI18n,
  })),
  withComputed((store) => ({
    currentUser: computed(() => store.appStore.currentUser()),
    tenantId: computed(() => store.appStore.tenantId()),
    imgixBaseUrl: computed(() => store.appStore.services.imgixBaseUrl()),
  })),
  withProps((store) => ({
    websiteResource: rxResource({
      params: resourceParams(() => ({ siteId: store.siteId() })),
      stream: ({ params }) => store.websiteService.read(params.siteId).pipe(catchError(() => of(undefined))),
    }),
    // undefined = not asked, or no answer yet; true only when the server says that there is no such document
    siteMissingResource: rxResource({
      params: resourceParams(() => ({ siteId: store.siteId() })),
      stream: ({ params }) => store.websiteService.read(params.siteId).pipe(
        switchMap((site): Observable<boolean | undefined> => {
          if (!params.siteId) return of(undefined);
          if (site) return of(false);
          return from(store.websiteService.isMissing(params.siteId)).pipe(startWith(undefined), catchError(() => of(false)));
        }),
        catchError(() => of(false)),
      ),
    }),
    pagesResource: rxResource({
      params: resourceParams(() => ({ userKey: store.currentUser()?.okey ?? '' })),
      stream: () => store.pageService.list().pipe(catchError(() => of([] as PageModel[]))),
    }),
  })),
  withComputed((store) => {
    const website = computed(() => store.websiteResource.value());
    const nav = computed(() => website()?.nav ?? []);
    const pagesByKey = computed(() => new Map((store.pagesResource.value() ?? []).map((p) => [p.okey, p])));
    /** The home page as a read-only row, unless it is already a page entry of the navigation. */
    const homeNode = computed((): WebsiteNode | undefined => {
      const pageKey = website()?.homePageKey;
      if (!pageKey || pageKeysInTree(nav()).includes(pageKey)) return undefined;
      const home = store.i18n.sitemap_home();
      const name = pagesByKey().get(pageKey)?.name;
      return { id: HOME_NODE_ID, type: 'page', label: name ? `${home} · ${name}` : home, pageKey, slug: '' };
    });
    return {
      website,
      nav,
      pagesByKey,
      homeNode,
      isLoading: computed(() => store.websiteResource.isLoading() || (!website() && store.siteMissingResource.value() === undefined)),
      /** there is really no website document; without a website and not missing, it could not be read */
      isMissing: computed(() => !website() && store.siteMissingResource.value() === true),
      siteName: computed(() => website()?.name ?? ''),
      nodeCount: computed(() => flatten(nav()).filter((n) => !n.isArchived).length),
      canEdit: computed(() => hasRole('contentAdmin', store.currentUser())),
      canRollback: computed(() => hasRole('admin', store.currentUser())),
      warnings: computed(() => {
        const site = website();
        return site ? siteWarnings(site, pagesByKey()) : [];
      }),
      /** section keys of the pages in the tree, for the «n Sektionen im Entwurf» hint */
      treeSectionKeys: computed(() => {
        const pageKeys = [...pageKeysInTree(nav()), homeNode()?.pageKey ?? ''].filter(Boolean);
        const keys = pageKeys.flatMap((k) => pagesByKey().get(k)?.sections ?? []);
        return [...new Set(keys)].sort();
      }),
    };
  }),
  withComputed((store) => ({
    warningsByNode: computed(() => {
      const map = new Map<string, WebsiteWarningCode[]>();
      for (const w of store.warnings()) {
        if (w.nodeId) map.set(w.nodeId, [...(map.get(w.nodeId) ?? []), w.code]);
      }
      return map;
    }),
    /** «Zuletzt veröffentlicht: <Datum> von <Name>» — the name is left out when the person is not loaded */
    lastPublishedText: computed(() => {
      const site = store.website();
      if (!site?.lastPublishedAt) return store.i18n.publish_never();
      const date = new Date(site.lastPublishedAt).toLocaleString('de-CH', { dateStyle: 'medium', timeStyle: 'short' });
      const person = site.lastPublishedBy ? store.appStore.getPerson(site.lastPublishedBy) : undefined;
      const name = person ? getFullName(person.firstName, person.lastName) : '';
      return name ? fill(store.i18n.publish_last_by(), { date, name }) : fill(store.i18n.publish_last(), { date });
    }),
    siteLevelWarnings: computed(() => store.warnings().filter((w) => !w.nodeId).map((w) => w.code)),
  })),
  withProps((store) => ({
    sectionsResource: rxResource({
      params: resourceParams(() => ({ keys: store.treeSectionKeys() })),
      stream: ({ params }) => store.sectionService.searchByKeys(params.keys).pipe(catchError(() => of([] as SectionModel[]))),
    }),
  })),
  withComputed((store) => ({
    /** pageKey → number of its sections that are not published */
    draftsByPage: computed(() => {
      const sections = new Map((store.sectionsResource.value() ?? []).map((s) => [s.okey, s]));
      const map = new Map<string, number>();
      for (const [key, page] of store.pagesByKey()) {
        const drafts = (page.sections ?? []).filter((k) => { const s = sections.get(k); return !!s && s.state !== 'published'; }).length;
        if (drafts > 0) map.set(key, drafts);
      }
      return map;
    }),
  })),
  withMethods((store) => {
    /** The current site, read at call time — call it after the last await of a method. */
    const latest = (): WebsiteModel | undefined => store.websiteResource.value();
    const save = async (site: WebsiteModel, nav: WebsiteNode[]): Promise<string | undefined> =>
      store.websiteService.saveTree(site, { nav }, store.currentUser());
    const toast = async (message: string): Promise<void> => showToast(store.toastController, message);

    const openNodeModal = async (node: WebsiteNode, isNew: boolean): Promise<WebsiteNodeFormModel | undefined> => {
      const modal = await store.modalController.create({ component: WebsiteNodeEditModal, componentProps: { node, isNew } });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<WebsiteNodeFormModel>();
      return role === 'confirm' ? data : undefined;
    };

    /** Inserts `node` below `parentId` (null = top level) into the latest tree, if that parent still exists. */
    const insert = async (parentId: string | null, node: WebsiteNode): Promise<void> => {
      const site = latest();
      if (!site) return;
      if (parentId !== null && findNode(site.nav, parentId)?.type !== 'menu') return;
      await save(site, insertNode(site.nav, parentId, node));
    };

    const addNewPage = async (parentId: string | null): Promise<void> => {
      const i18n = store.i18n;
      const name = (await okrPrompt(store.alertController, i18n.add_page_name(), i18n.add_page_name_ph(), i18n.ok(), i18n.cancel()))?.trim();
      if (!name) return;
      const page = new PageModel(store.tenantId());
      page.name = name;
      page.type = 'content';
      page.isPrivate = false;
      const pageKey = await store.pageService.create(page, store.currentUser());
      if (!pageKey) return;
      const site = latest();
      if (!site) return;
      // created hidden, like a page placed from the new-page dialog (spec 1.203 §5.5): switched on in the sitemap
      await insert(parentId, { id: newNodeId(), type: 'page', label: name, pageKey, slug: slugForSite(site, name), hidden: true });
    };

    const addExistingPage = async (parentId: string | null): Promise<void> => {
      const i18n = store.i18n;
      const inTree = new Set(pageKeysInTree([...store.nav(), ...(store.website()?.footer ?? [])]));
      const tenantId = store.tenantId();
      // a private page shared with other tenants cannot be made public from here (PageService.setPrivate refuses)
      const pages = (store.pagesResource.value() ?? [])
        .filter((p) => !inTree.has(p.okey) && (isOwnedBy(p, tenantId) || !p.isPrivate));
      const modal = await store.modalController.create({ component: WebsitePagePickerModal, componentProps: { pages } });
      await modal.present();
      const { data: pageKey, role } = await modal.onWillDismiss<string>();
      if (role !== 'confirm' || !pageKey) return;
      const page = store.pagesByKey().get(pageKey);
      if (!page) return;
      if (!await confirm(store.alertController, i18n.add_page_public_confirm(), i18n.ok(), i18n.cancel(), true)) return;
      if (page.isPrivate && !await store.pageService.setPrivate(page, false)) return;
      const site = latest();
      if (!site) return;
      if (pageKeysInTree([...site.nav, ...site.footer]).includes(pageKey)) {
        await toast(i18n.page_in_tree());
        return;
      }
      await insert(parentId, { id: newNodeId(), type: 'page', label: page.name, pageKey, slug: slugForSite(site, page.name) });
    };

    /** One line per problem: «<Eintrag>: <Text>», node label or page name in front, HTML-escaped for the alert. */
    const problemLines = (problems: PublishProblem[]): string => {
      const nodes = new Map(flatten([...store.nav(), ...(store.website()?.footer ?? [])]).map((n) => [n.id, n.label]));
      const lines = problems.map((p) => {
        const key = PROBLEM_KEYS[p.code];
        const text = key ? store.i18n[key]() : p.code;
        const page = (p.nodeId && nodes.get(p.nodeId)) || p.pageTitle || (p.pageKey && store.pagesByKey().get(p.pageKey)?.name) || '';
        // templateMissing: name the section and its type, so the content admin can tell the group what to change
        const section = p.code === 'templateMissing' && (p.sectionTitle || p.detail)
          ? `${p.sectionTitle ?? ''}${p.detail ? ` (${p.detail})` : ''}`.trim()
          // folderSlug*: the detail names the folder (or «<slug>: <names>»)
          : (p.code === 'folderSlugInvalid' || p.code === 'folderSlugClash') ? (p.detail ?? '') : '';
        const where = [page, section].filter(Boolean).join(' › ');
        return escapeHtml(where ? `${where}: ${text}` : text);
      });
      const shown = lines.slice(0, MAX_PROBLEM_LINES);
      if (lines.length > shown.length) shown.push(escapeHtml(fill(store.i18n.publish_more(), { count: lines.length - shown.length })));
      return shown.join('<br>');
    };

    /** A callable refusal carries its code as message (alreadyRunning, hostingSiteInvalid, noPreviousRelease …). */
    const refusalText = (e: unknown, fallback: string): string => {
      const code = (e as { message?: string })?.message ?? '';
      if (code === 'noPreviousRelease') return store.i18n.rollback_none();
      const key = PROBLEM_KEYS[code as PublishProblemCode];
      return key ? store.i18n[key]() : fallback;
    };

    return {
      /** Publishes the site; problems are listed in an alert, success is toasted. Ignores a second tap while running. */
      async publish(): Promise<void> {
        const siteId = store.siteId();
        if (!siteId || store.isPublishing()) return;
        patchState(store, { isPublishing: true });
        try {
          const result = await store.websiteService.publish(siteId);
          if (result.problems.length > 0) {
            const alert = await store.alertController.create({
              header: store.i18n.publish_problems_title(),
              message: problemLines(result.problems as PublishProblem[]),
              buttons: [store.i18n.ok()],
            });
            await alert.present();
          } else {
            await toast(store.i18n.publish_done());
          }
        } catch (e) {
          console.error('WebsiteSitemapStore.publish', e);
          await toast(refusalText(e, store.i18n.publish_failed()));
        } finally {
          patchState(store, { isPublishing: false });
        }
      },

      /** Admin only: puts the previous published state back, after a confirmation. */
      async rollback(): Promise<void> {
        const siteId = store.siteId();
        if (!siteId || store.isPublishing() || !store.canRollback()) return;
        const i18n = store.i18n;
        if (!await confirm(store.alertController, i18n.rollback_confirm(), i18n.ok(), i18n.cancel(), true)) return;
        patchState(store, { isPublishing: true });
        try {
          await store.websiteService.rollback(siteId);
          await toast(i18n.rollback_done());
        } catch (e) {
          console.error('WebsiteSitemapStore.rollback', e);
          await toast(refusalText(e, i18n.rollback_failed()));
        } finally {
          patchState(store, { isPublishing: false });
        }
      },

      setSiteId(siteId: string): void {
        patchState(store, { siteId });
      },

      /** Creates `websites/{siteId}` with the app name and an empty tree. */
      async createSite(): Promise<void> {
        const siteId = store.siteId();
        if (!siteId || latest() || !store.isMissing()) return;
        const site = new WebsiteModel(store.tenantId());
        site.okey = siteId;
        site.name = store.appStore.appConfig().appName;
        await store.websiteService.create(site, store.currentUser());
      },

      async addMenu(parentId: string | null): Promise<void> {
        const data = await openNodeModal({ id: '', type: 'menu', label: '', url: '' }, true);
        if (!data) return;
        await insert(parentId, { id: newNodeId(), type: 'menu', label: data.label, ...(data.url ? { url: data.url } : {}), children: [] });
      },

      async addLink(parentId: string | null): Promise<void> {
        const data = await openNodeModal({ id: '', type: 'link', label: '', url: '', style: 'default' }, true);
        if (!data) return;
        await insert(parentId, { id: newNodeId(), type: 'link', label: data.label, url: data.url, style: data.style });
      },

      /** Asks «Neue Seite» or «Bestehende Seite», then adds a page node. */
      async addPage(parentId: string | null): Promise<void> {
        const i18n = store.i18n;
        const alert = await store.alertController.create({
          header: i18n.add_page_title(),
          buttons: [
            { text: i18n.add_page_new(), role: 'new' },
            { text: i18n.add_page_existing(), role: 'existing' },
            { text: i18n.cancel(), role: 'cancel' },
          ],
        });
        await alert.present();
        const { role } = await alert.onWillDismiss();
        if (role === 'new') await addNewPage(parentId);
        else if (role === 'existing') await addExistingPage(parentId);
      },

      async edit(node: WebsiteNode): Promise<void> {
        const data = await openNodeModal(node, false);
        if (!data) return;
        const site = latest();
        const current = site ? findNode(site.nav, node.id) : undefined;
        if (!site || !current) return;
        const patch: Partial<WebsiteNode> = { label: data.label };
        if (current.type === 'page') {
          const taken = flatten([...site.nav, ...site.footer]).some((n) => n.id !== node.id && n.slug === data.slug);
          if (taken) {
            await toast(store.i18n.slug_taken());
            return;
          }
          patch.slug = data.slug;
        }
        if (current.type === 'link') {
          patch.url = data.url;
          patch.style = data.style;
        }
        // a menu's own link is optional: '' (cleared) means none, as for a menu that never had one
        if (current.type === 'menu' && (data.url || current.url)) patch.url = data.url;
        await save(site, updateNode(site.nav, node.id, patch));
      },

      /**
       * Drag & drop: moves `nodeId` below `parentNodeId` (null = top level) at `index`, counted in the target
       * parent's children after the node has been taken out of its old place. One save either way.
       */
      async moveTo(nodeId: string, parentNodeId: string | null, index: number): Promise<void> {
        const site = latest();
        if (!site || !findNode(site.nav, nodeId)) return;
        try {
          if (findParentId(site.nav, nodeId) === parentNodeId) {
            const siblings = parentNodeId === null ? site.nav : (findNode(site.nav, parentNodeId)?.children ?? []);
            const from = siblings.findIndex((n) => n.id === nodeId);
            if (from < 0 || from === index) return;
            await save(site, reorderSiblings(site.nav, parentNodeId, from, index));
          } else {
            await save(site, moveNode(site.nav, nodeId, parentNodeId, index));
          }
        } catch (e) {
          const key = MOVE_ERRORS[(e as Error)?.message ?? ''];
          if (!key) throw e;
          await toast(store.i18n[key]());
        }
      },

      /** Drag & drop within one level; `from`/`to` are indices in the sibling list of `parentId`. */
      async reorder(parentId: string | null, from: number, to: number): Promise<void> {
        if (from === to) return;
        const site = latest();
        if (!site) return;
        await save(site, reorderSiblings(site.nav, parentId, from, to));
      },

      /**
       * Sitemap switch «Aktiv»: hides or shows the node in the draft navigation (live after the next publish).
       * @returns false when the node is gone or the write failed (the switch is then put back).
       */
      async setHidden(node: WebsiteNode, hidden: boolean): Promise<boolean> {
        const site = latest();
        if (!site || !findNode(site.nav, node.id)) return false;
        return !!await save(site, setNodeHidden(site.nav, node.id, hidden));
      },

      /** Archives the node (a menu with its subtree); a page node also archives its page doc. */
      async archive(node: WebsiteNode): Promise<void> {
        const i18n = store.i18n;
        const message = node.type === 'menu' ? i18n.archive_confirm_menu() : node.type === 'page' ? i18n.archive_confirm_page() : i18n.archive_confirm();
        if (!await confirm(store.alertController, message, i18n.ok(), i18n.cancel(), true)) return;
        const page = node.type === 'page' && node.pageKey ? store.pagesByKey().get(node.pageKey) : undefined;
        // archive (or detach, for a page shared with other tenants) through FirestoreService.deleteModel
        if (page) await store.pageService.delete(page, store.currentUser());
        const site = latest();
        if (!site || !findNode(site.nav, node.id)) return;
        await save(site, archiveNode(site.nav, node.id));
      },

      async copyUrl(node: WebsiteNode): Promise<void> {
        try {
          await copyToClipboardDeferred(Promise.resolve(websiteUrl(node)));
          await toast(store.i18n.url_copied());
        } catch (e) {
          console.error('WebsiteSitemapStore.copyUrl', e);
        }
      },

      /** Opens the existing page edit modal (the same one «Seite konfigurieren» opens). */
      async editPage(node: WebsiteNode): Promise<void> {
        const page = node.pageKey ? store.pagesByKey().get(node.pageKey) : undefined;
        if (!page) {
          await toast(store.i18n.page_not_found());
          return;
        }
        await store.pageStore.edit(page, false, websiteUrl(node));
      },

      /** Shows the page in the app (the same view «Webseite anzeigen» in the page list opens). */
      async viewPage(node: WebsiteNode): Promise<void> {
        const page = node.pageKey ? store.pagesByKey().get(node.pageKey) : undefined;
        if (!page) {
          await toast(store.i18n.page_not_found());
          return;
        }
        await store.pageStore.show(page, false);
      },
    };
  }),
);

@Injectable()
export class WebsiteSitemapStore extends _WebsiteSitemapStore {
  constructor() {
    super();
  }
}

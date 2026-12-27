import { Injectable, inject } from "@angular/core";
import { Observable, combineLatest, distinctUntilChanged, first, forkJoin, map, of, switchMap } from "rxjs";

import { ENV } from "@okr/shared-config";
import { FirestoreService, type CheckedDecision, type CheckedWriteResult } from "@okr/shared-data-access";
import { I18nService } from "@okr/shared-i18n";
import { DbQuery, SectionCollection, SectionModel, UserModel } from "@okr/shared-models";
import { addSystemQueries, belongsToTenant, forkKeyFor, getSystemQuery, isOwnedBy, offlineDocs$ } from "@okr/shared-util-core";

import { compactSectionForSave, getSectionIndex } from "@okr/cms-section-util";
import { PFX } from "./scope";

/** Firestore allows 30 values in one `in` filter; each key is looked up as itself and as the tenant's copy. */
const KEYS_PER_QUERY = 15;

@Injectable({
    providedIn: 'root'
})
export class SectionService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
  });

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Save a new SectionModel to the database.
   * @param section the new SectionModel
   * @returns the key of the newly created SectionModel
   */
  public async create(section: SectionModel, currentUser?: UserModel): Promise<string | undefined> {
    section = compactSectionForSave(section);   // an article stores only its non-default image style (1.171)
    section.index = getSectionIndex(section);
    return await this.firestoreService.createModel<SectionModel>(SectionCollection, section, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
  }

  /**
   * Return an Observable of a section by key.
   *
   * A section id is a GLOBAL document id listed by a page, and the shell pages are shared
   * across tenants (`'system'`), so the same id arrives for every tenant while a tenant that
   * customised the section owns its own copy named `<key>_<tenantId>` (written by
   * {@link update}'s fork). Prefer that copy, fall back to the shared original — the same
   * own-beats-shared ladder `PageService.read` applies to pages.
   *
   * @param key the key of the model document
   */
  public read(key: string): Observable<SectionModel | undefined> {
    if (!key || key.length === 0) return of(undefined);
    const tenantId = this.env.tenantId;
    return combineLatest([
      this.firestoreService.readTenantModel<SectionModel>(SectionCollection, forkKeyFor(key, tenantId), tenantId),
      this.firestoreService.readTenantModel<SectionModel>(SectionCollection, key, tenantId),
    ]).pipe(map(([own, shared]) => own ?? shared));
  }

  /**
   * Update an existing SectionModel with new values.
   *
   * COPY-ON-WRITE, for the same reason (and by the same rule) as `PageService.update`: the
   * sections of a shared shell page are shared documents, and a `'system'` one cannot be
   * written by a tenant at all. A tenant editing one forks it to `<okey>_<tenantId>`, which is
   * exactly the id {@link read} prefers, so its own text is what it sees from then on while
   * every other tenant keeps the original.
   *
   * @param section the SectionModel with the new values
   */
  public async update(section: SectionModel, currentUser?: UserModel): Promise<string | undefined> {
    section = compactSectionForSave(section);   // an article stores only its non-default image style (1.171)
    section.index = getSectionIndex(section);
    if (isOwnedBy(section, this.env.tenantId)) {
      return await this.firestoreService.updateModel<SectionModel>(SectionCollection, section, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    }
    return await this.firestoreService.forkModel<SectionModel>(
      SectionCollection, section, {}, this.i18n.update_error(), forkKeyFor(section.okey, this.env.tenantId));
  }

  /**
   * Create, update or fork a section in one transaction that first reads what it depends on (`FirestoreService.writeChecked`):
   * for a save that must not overwrite somebody else's newer change. What is written equals {@link create} and {@link update}.
   * @param decide reads sections (as stored, without `okey`) and says what to write; may run several times, no side effects
   * @param isSame whether the stored section holds what was sent
   */
  public saveChecked<R>(
    decide: (read: (key: string) => Promise<SectionModel | null>) => Promise<CheckedDecision<SectionModel, R>>,
    isSame: (sent: SectionModel, stored: SectionModel) => boolean,
    currentUser?: UserModel,
  ): Promise<CheckedWriteResult<SectionModel, R>> {
    return this.firestoreService.writeChecked<SectionModel, R>(SectionCollection, async (read) => {
      const decision = await decide(read);
      return decision.kind === 'refuse' || decision.kind === 'fail' ? decision : { ...decision, model: this.prepared(decision.model) };
    }, isSame, {
      createConfirm: this.i18n.create_conf(), createError: this.i18n.create_error(),
      updateConfirm: this.i18n.update_conf(), updateError: this.i18n.update_error(),
    }, currentUser);
  }

  private prepared(section: SectionModel): SectionModel {
    const compact = compactSectionForSave(section);
    return { ...compact, index: getSectionIndex(compact) };
  }

  /**
   * Delete a section by setting its isArchived flag to true.
   * To physically delete a section, an admin user needs to delete it directly in the database.
   * @param section the section to be deleted
   */
  public async delete(section: SectionModel, currentUser?: UserModel): Promise<void> {
    await this.firestoreService.deleteModel<SectionModel>(SectionCollection, section, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
  }

  /*-------------------------- LIST / QUERY  --------------------------------*/
  public list(orderBy = 'name', sortOrder = 'asc'): Observable<SectionModel[]> {
    return this.firestoreService.searchData<SectionModel>(SectionCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }

  /** One-shot, consistent read (no cache-first race). Promise counterpart to {@link list}. */
  public listOnce(orderBy = 'name', sortOrder = 'asc'): Promise<SectionModel[]> {
    return this.firestoreService.getDataOnce<SectionModel>(SectionCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }
  /**
   * Query the database for sections based on a DbQuery array.
   * @param dbQuery the DbQuery array to filter the sections
   * @param orderBy the field to order the results by
   * @param sortOrder the sort order (asc or desc)
   * @returns an Observable of SectionModel[]
   */
  public query(dbQuery: DbQuery[], orderBy = 'name', sortOrder = 'asc'): Observable<SectionModel[]> {
    const _dbQuery = addSystemQueries(dbQuery, this.env.tenantId);
    return this.firestoreService.searchData<SectionModel>(SectionCollection, _dbQuery, orderBy, sortOrder);
  }

  /**
   * Live read of the given sections, in the order of the keys; a missing or foreign section is left out.
   * Same own-beats-shared ladder as {@link read}, but with one listener per 15 keys instead of two per
   * key, and without reading the whole collection as {@link list} does.
   * @param keys section keys without placeholders (@TID@ already replaced)
   */
  public listByKeys(keys: string[]): Observable<SectionModel[]> {
    const tenantId = this.env.tenantId;
    const wanted = [...new Set(keys.filter(key => !!key))];
    if (wanted.length === 0) return of([]);
    const chunks: string[][] = [];
    for (let i = 0; i < wanted.length; i += KEYS_PER_QUERY) chunks.push(wanted.slice(i, i + KEYS_PER_QUERY));
    return combineLatest(chunks.map(chunk => this.readByIds(chunk.flatMap(key => [key, forkKeyFor(key, tenantId)])))).pipe(map(results => {
      // read by document id: the query filters neither tenant nor archive, so it is done here
      const byKey = new Map(results.flat().filter(s => !s.isArchived && belongsToTenant(s, tenantId)).map(s => [s.okey, s]));
      return wanted.map(key => byKey.get(forkKeyFor(key, tenantId)) ?? byKey.get(key)).filter((s): s is SectionModel => !!s);
    }));
  }

  /**
   * Sections by document id. With pages saved on the device (spec 1.247), an answer from the cache is completed with
   * the saved copies of the sections it lacks; an answer of the server never is. Without saved pages: a plain list.
   */
  private readByIds(ids: string[]): Observable<SectionModel[]> {
    const dbQuery: DbQuery[] = [{ key: '__name__', operator: 'in', value: ids }];
    return offlineDocs$.pipe(
      map(saved => ids.some(id => saved.has(`${SectionCollection}/${id}`)) ? saved : undefined),
      distinctUntilChanged(),
      switchMap(saved => {
        if (!saved) return this.firestoreService.searchData<SectionModel>(SectionCollection, dbQuery, 'none');
        return this.firestoreService.searchDataWithMeta<SectionModel>(SectionCollection, dbQuery, 'none').pipe(
          map(({ items, fromCache }) => {
            if (!fromCache) return items;
            const found = new Set(items.map(s => s.okey));
            const copies = ids.filter(id => !found.has(id)).flatMap(id => {
              const data = saved.get(`${SectionCollection}/${id}`);
              return data ? [{ ...data, okey: id } as unknown as SectionModel] : [];
            });
            return [...items, ...copies];
          }),
        );
      }),
    );
  }

  /*-------------------------- SEARCH --------------------------------*/
  public searchByKeys(sectionKeys: string[], limit?: number): Observable<SectionModel[]> {
    // optionally cap the number of keys to read (pagination / large section sets)
    const keys = (limit !== undefined && limit >= 0) ? (sectionKeys ?? []).slice(0, limit) : (sectionKeys ?? []);
    if (keys.length === 0) {
      return of([]);    // Return an empty array if no keys are provided
    }

    // read all sections
    // we need to use first() on each read() in order to make sure that each observable completes
    const sectionObservables: Observable<SectionModel | undefined>[] = keys.map(key => this.read(key).pipe(first()));
   // Use forkJoin to wait for all read operations to complete
   return forkJoin(sectionObservables).pipe(
    // After forkJoin emits the array of results (including potential undefined values)
    // filter out the undefined values
    map(results => results.filter((section): section is SectionModel => !!section))
  );
  }
}


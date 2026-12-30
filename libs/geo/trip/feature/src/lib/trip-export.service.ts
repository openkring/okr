import { inject, Injectable } from '@angular/core';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ExportAudit, getFullName, getTodayStr, DateFormat } from '@okr/shared-util-core';
import { toCsvBlob } from '@okr/shared-util-angular';

import { TripService } from '@okr/trip-data-access';
import {
  buildStatsRows, selectTripsForExport, statsToCsvRows, sumPerYear, toExportJson, tripExportFileName, TripExportFormat,
  TripExportFormData, TripExportHeaders, TripExportI18n, TripExportLookup, tripsToCsvRows
} from '@okr/trip-util';

/** A file that is ready to be saved, with what the activity audit has to record (spec 1.228). */
export interface TripExportFile {
  blob: Blob;
  fileName: string;
  kind: TripExportFormat;
  audit: Required<ExportAudit>;
}

/** How long the export waits for the current names; after that the names stored in the trips have to do. */
const NAMES_TIMEOUT_MS = 5000;

/** Builds the file of the Logbuch export (spec 1.252 §5, §6), always from the trips and never from the yearly rollups. */
@Injectable({ providedIn: 'root' })
export class TripExportService {
  private readonly appStore = inject(AppStore);
  private readonly i18nService = inject(I18nService);
  private readonly tripService = inject(TripService);

  /** undefined = there is nothing to export for these choices. Rejects when the trips cannot be read. */
  public async build(data: TripExportFormData, listId: string, i18n: TripExportI18n): Promise<TripExportFile | undefined> {
    const isComparison = data.period === 'comparison';
    const [allTrips] = await Promise.all([
      this.tripService.readForExport(isComparison ? undefined : data.year), this.waitForNames()
    ]);
    const lookup = await this.createLookup();
    const trips = selectTripsForExport(allTrips, data, listId);
    const isTripList = data.listType === 'trips';
    const stats = isTripList ? [] : buildStatsRows(trips, data, lookup, Number(getTodayStr(DateFormat.Year)));
    let rows = isTripList ? trips.length : stats.length;
    if (rows === 0) return undefined;

    let blob: Blob;
    switch (data.format) {
      case 'csv': {
        const headers = toHeaders(i18n);
        blob = toCsvBlob(isTripList ? tripsToCsvRows(trips, lookup, headers) : statsToCsvRows(stats, data, lookup, headers));
        break;
      }
      case 'json': {
        const json = toExportJson(isTripList ? { trips } : { stats }, data, lookup, new Date().toISOString());
        blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
        break;
      }
      case 'png': {
        const years = sumPerYear(stats);
        const { renderYearChart } = await import('./trip-export-chart');
        blob = await renderYearChart(chartTitle(data, i18n), years);
        rows = years.length;
        break;
      }
    }
    return {
      blob, fileName: tripExportFileName(data), kind: data.format,
      audit: { feature: 'trip', pii: !(data.listType === 'boats' && !data.person), rows }
    };
  }

  private async waitForNames(): Promise<void> {
    const deadline = Date.now() + NAMES_TIMEOUT_MS;
    while (this.appStore.isReferenceDataLoading() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private async createLookup(): Promise<TripExportLookup> {
    const [boatType, state] = await Promise.all([
      this.i18nService.createLabelResolver(this.appStore.tryGetCategory('rboat_type')),
      this.i18nService.createLabelResolver(this.appStore.tryGetCategory('trip_state')),
    ]);
    return {
      boat: (key) => {
        const boat = this.appStore.getResource(key);
        return boat ? { name: boat.name, subType: boat.subType } : undefined;
      },
      person: (key) => {
        const person = this.appStore.getPerson(key);
        return person ? getFullName(person.firstName, person.lastName) : undefined;
      },
      boatType,
      // 'closed.rev' → 'closed'; a deleted trip is called 'cancelled' in the category
      state: (value) => {
        const base = value.split('.')[0];
        return state(base === 'deleted' ? 'cancelled' : base);
      },
    };
  }
}

function toHeaders(i18n: TripExportI18n): TripExportHeaders {
  return {
    boat: i18n.col_boat(), boatType: i18n.col_boatType(), person: i18n.col_person(), km: i18n.col_km(), trips: i18n.col_trips(),
    total: i18n.col_total(), startDate: i18n.col_startDate(), startTime: i18n.col_startTime(), endDate: i18n.col_endDate(),
    endTime: i18n.col_endTime(), crew: i18n.col_crew(), cox: i18n.col_cox(), destination: i18n.col_destination(),
    state: i18n.col_state(), notes: i18n.col_notes()
  };
}

/** e.g. «Personenstatistik — Anna Muster — km pro Jahr» */
function chartTitle(data: TripExportFormData, i18n: TripExportI18n): string {
  return [
    data.listType === 'members' ? i18n.list_members() : i18n.list_boats(),
    data.boat?.name2 ?? '',
    getFullName(data.person?.name1, data.person?.name2),
    i18n.chart_title_suffix()
  ].filter(Boolean).join(' — ');
}

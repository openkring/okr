import { inject, Pipe, PipeTransform } from '@angular/core';
import { CategoryListModel, WorkrelModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { Observable, of } from 'rxjs';

import { getWorkrelLabel } from './workrel.util';

/**
 * Returns the translated label of a work relationship: its type, or its own label for the custom type.
 * With preferFunction, the function (label) is shown instead of the type whenever there is one.
 */
@Pipe({
  name: 'workrelName',
  standalone: true
})
export class WorkrelNamePipe implements PipeTransform {
  private readonly i18nService = inject(I18nService);

  transform(workrel?: WorkrelModel, workrelTypes?: CategoryListModel, preferFunction = false): Observable<string> {
    if (!workrel || !workrelTypes) return of('');
    return this.i18nService.translate(getWorkrelLabel(workrel, workrelTypes, preferFunction));
  }
}


import { Component, OnInit, PLATFORM_ID, computed, effect, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, ActionSheetOptions, IonCard, IonCardContent, IonItem, IonLabel, IonList, IonThumbnail } from '@ionic/angular';

import { EmptyList, MoreButton, OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { debugMessage, hasRole, IMGIX_THUMBNAIL_PARAMS, shortenText, toImgixImageUrl } from '@okr/shared-util-core';
import { createActionSheetButton, createActionSheetOptions, isBrowser } from '@okr/shared-util-angular';
import { ArticleSection, IMAGE_STYLE_SHAPE, ImageConfig, NewsConfig, SectionModel, articleCover, withClassicFields } from '@okr/shared-models';
import { IMAGE_REF_RESOLVER, resolveImageUrl } from '@okr/shared-config';
import { isAppMoreUrl, openMoreLink } from '@okr/cms-article-feature';
import { articleSubTitleLine, getSectionIntro } from '@okr/cms-section-util';

import { NewsStore } from './news-section.store';

@Component({
  selector: 'okr-news-section',
  standalone: true,
  styles: [`
    .title { font-size: 1rem; font-weight: 600; }
    .subtitle { font-size: 0.8rem }
    .excerpt { font-size: 0.9rem }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
  `],
  providers: [NewsStore],
  imports: [
    OptionalCardHeader, Spinner, EmptyList,
    IonCard, IonCardContent, MoreButton, IonList, IonItem, IonLabel, IonThumbnail,
  ],
  template: `
    @if (isLoading()) {
      <okr-spinner />
    } @else {
      <ion-card>
        <okr-optional-card-header [intro]="sectionIntro().text" [introPosition]="sectionIntro().position" [title]="title()" [subTitle]="subTitle()" />
        <ion-card-content>
          @if (news().length === 0) {
            <okr-empty-list [message]="store.i18n.news_empty()" />
          } @else {
            <ion-list lines="none">
              @for (article of news(); track article.okey) {
                <ion-item (click)="navigateToArticle(article)">
                  @let cover = articleImage(article);
                  @if (cover?.url) {
                    <ion-thumbnail slot="start">
                      <img [src]="coverUrl(cover)"
                           [alt]="cover.altText || article.title" />
                    </ion-thumbnail>
                  }
                  <ion-label>
                    <!-- news: the date stands where the subtitle stands -->
                    @let line = subTitleLine(article);
                    @if (line) {
                      <p class="subtitle">{{ line }}</p>
                    }
                    <p class="title">{{ article.title }}</p>
                  </ion-label>
                </ion-item>
                <ion-item lines="inset">
                  <ion-label>
                    <div class="excerpt" [innerHTML]="articleExcerpt(article)"></div>
                  </ion-label>
                </ion-item>
              }
              @if(showMoreButton() && !editMode()) {
                <okr-more-button [url]="moreUrl()" [label]="store.i18n.more()" [navigate]="false" (opened)="openMoreUrl()" />
              }
            </ion-list>
          }
        </ion-card-content>
      </ion-card>
    }
  `,
})
export class NewsSectionComponent implements OnInit {
  protected store = inject(NewsStore);
  private readonly platformId = inject(PLATFORM_ID);
  private router = inject(Router);
  private actionSheetController = inject(ActionSheetController);
  private readonly imageRefResolver = inject(IMAGE_REF_RESOLVER, { optional: true });

  public section = input<SectionModel>();
  public editMode = input<boolean>(false);

  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly config = computed(() => this.section()?.properties as NewsConfig | undefined);
  protected readonly sectionIntro = computed(() => getSectionIntro(this.section()));
  protected readonly moreUrl = computed(() => this.config()?.moreUrl ?? '');
  protected readonly showMoreButton = computed(() => this.moreUrl().length > 0);
  protected readonly maxItems = computed(() => this.config()?.maxItems);
  protected readonly blogPageKey = computed(() => this.config()?.blogPageKey);
  protected readonly tag = computed(() => this.config()?.tag);
  protected readonly news = computed(() => this.store.news());
  protected currentUser = computed(() => this.store.currentUser());
  protected isLoading = computed(() => this.store.isLoading());

  protected readonly imageStyle = IMAGE_STYLE_SHAPE;

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    effect(() => {
      this.store.setConfig(this.blogPageKey(), this.maxItems(), this.tag());
      debugMessage(`NewsSection: blogPageKey=${this.blogPageKey()}, maxItems=${this.maxItems()}`, this.currentUser());
    });
  }

  ngOnInit(): void {
    if (isBrowser(this.platformId)) {
      setTimeout(() => {
        if (isBrowser(this.platformId)) window.dispatchEvent(new Event('resize'));
      }, 1);
    }
  }

  /** the picture of the teaser: the cover of an article with blocks (spec 1.173), else its first image */
  protected articleImage(article: ArticleSection): ImageConfig | undefined {
    return articleCover(article);
  }

  /** the thumbnail of a cover; an avatar:/icon: reference is resolved first (spec 1.200) */
  protected coverUrl(cover: ImageConfig): string {
    return toImgixImageUrl(resolveImageUrl(this.imageRefResolver, cover.url), this.imgixBaseUrl, IMGIX_THUMBNAIL_PARAMS);
  }

  protected subTitleLine(article: ArticleSection): string {
    return articleSubTitleLine(article, true);
  }

  protected articleExcerpt(article: ArticleSection): string {
    return shortenText(withClassicFields(article).content?.htmlContent ?? '', 30, true);
  }

  protected async showActions(article: ArticleSection): Promise<void> {
    if (this.editMode()) return;
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions);
    await this.executeActions(actionSheetOptions, article);
  }

  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions): void {
    if (hasRole('registered', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('news.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    }
    if (hasRole('eventAdmin', this.currentUser()) || hasRole('privileged', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('news.edit', this.store.i18n.edit(), this.imgixBaseUrl, 'edit'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (actionSheetOptions.buttons.length === 1) actionSheetOptions.buttons = [];
  }

  private async executeActions(actionSheetOptions: ActionSheetOptions, article: ArticleSection): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'news.view': await this.store.edit(article, true); break;
        case 'news.edit': await this.store.edit(article, false); break;
      }
    }
  }

  /** The «more» url: an app route, or a website page (seeded homepage: «news.html»). */
  protected openMoreUrl(): void {
    if (this.editMode()) return;
    openMoreLink(this.router, this.moreUrl());
  }

  protected navigateToArticle(article: ArticleSection): void {
    if (this.editMode()) return;
    const url = this.moreUrl().trim();
    if (!url) return;
    if (isAppMoreUrl(url)) void this.router.navigate([url], { fragment: article.okey });
    else openMoreLink(this.router, url);
  }
}

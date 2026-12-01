import { getSvgIconUrl } from "@okr/shared-util-core";
import { ActionSheetButton, ActionSheetOptions } from "@ionic/angular/lazy";

export function createActionSheetOptions(
    header: string,
    subHeader = undefined,
    cssClass = 'custom-action-sheet',
    backdropDismiss = true,
    translucent = false,
    animated = true,
    keyboardClose = true
): ActionSheetOptions {
    return {
        header: header,
        subHeader,
        cssClass,
        buttons: [],
        backdropDismiss,
        translucent,
        animated,
        mode: undefined,
        keyboardClose
    };
}

/**
 * This is a helper to easily create a new menu on an actionsheet
 * @param name  [model.]action the action identifier
 * @param text the translated text to show on the actionsheet menu 
 * @param imgixBaseUrl base url for imgix. This is needed to resolve the icon image over imgix.
 * @param iconName the name of the icon to show on the actionsheet
 * @returns an ActionSheetButton
 */
export function createActionSheetButton(
    name: string,
    text: string,
    imgixBaseUrl: string,
    iconName?: string
): ActionSheetButton {
    return {
        text,
        icon: iconName ? getSvgIconUrl(imgixBaseUrl, iconName) : undefined,
        role: getRole(name),
        data: {
            action: name
        }
    };
}

export function createActionSheetDivider(): ActionSheetButton {
    return {
        text: '',
        cssClass: 'action-sheet-divider',
        role: 'none',
    }
}

function getRole(text: string): string | undefined {
    if (text.endsWith('delete')) return 'destructive';
    if (text.endsWith('cancel')) return 'cancel';
    return undefined;
}

/******************************** two-level ActionSheet ******************************************* */
/** One selectable action. `text` is the verb alone (e.g. 'anzeigen') when the action sits in a group. */
export interface ActionSheetAction {
    action: string;     // [model.]action identifier, returned on selection
    text: string;
    icon?: string;
    /**
     * `text` is a complete label (e.g. 'Anrufen' in «Kontaktieren…»): shown as is in the group's sheet
     * (no «… » prefix) and not combined with the group's noun when it moves up to level 1.
     */
    isComplete?: boolean;
    /** the label when the action moves up to level 1 alone (e.g. 'E-Mail kopieren'); wins over the combiner */
    flatText?: string;
    /**
     * Runs synchronously inside the tap, before the sheet is dismissed. Needed for clipboard writes:
     * iOS only allows them within the user gesture, not after the sheet's dismiss has been awaited.
     */
    handler?: () => void;
}

/** A level-1 entry that opens a second ActionSheet with its actions (e.g. «Nutzung…» → «… ändern»). */
export interface ActionSheetGroup {
    text: string;       // the noun, e.g. 'Nutzung'
    icon?: string;
    actions: ActionSheetAction[];
}

/** A separator line between level-1 entries; leading, trailing and repeated ones are dropped. */
export interface ActionSheetDivider {
    divider: true;
}
export const ACTION_SHEET_DIVIDER: ActionSheetDivider = { divider: true };

export type ActionSheetEntry = ActionSheetAction | ActionSheetGroup | ActionSheetDivider;

/** The part of Ionic's ActionSheetController that selectNestedAction needs (keeps this file testable). */
export interface ActionSheetControllerLike {
    create(opts: ActionSheetOptions): Promise<{ present(): Promise<void>; onDidDismiss(): Promise<{ data?: { action?: string } }> }>;
}

export function isActionSheetGroup(entry: ActionSheetEntry): entry is ActionSheetGroup {
    return Array.isArray((entry as ActionSheetGroup).actions);
}

export function isActionSheetDivider(entry: ActionSheetEntry): entry is ActionSheetDivider {
    return (entry as ActionSheetDivider).divider === true;
}

/** Builds the label of a group action that is shown directly on level 1, e.g. 'Nutzung' + 'anzeigen'. */
export type ActionLabelCombiner = (group: string, action: string) => string;
export const combineActionLabel: ActionLabelCombiner = (group, action) => `${group} ${action}`;

/**
 * Reduces the entries to what level 1 shows: empty groups disappear, and a group with only one
 * accessible action is not worth a second sheet — its action moves up to level 1 with a combined
 * label (e.g. a read-only user sees «Nutzung anzeigen» instead of «Nutzung…» → «… anzeigen»).
 * Dividers survive only between two shown entries.
 */
export function flattenActionSheetEntries(entries: ActionSheetEntry[], combine: ActionLabelCombiner = combineActionLabel): ActionSheetEntry[] {
    const result: ActionSheetEntry[] = [];
    for (const entry of entries) {
        if (isActionSheetDivider(entry)) {
            if (result.length > 0 && !isActionSheetDivider(result[result.length - 1])) result.push(entry);
        } else if (!isActionSheetGroup(entry)) {
            result.push(entry);
        } else if (entry.actions.length === 1) {
            const action = entry.actions[0];
            const text = action.flatText ?? (action.isComplete ? action.text : combine(entry.text, action.text));
            const lifted: ActionSheetAction = { action: action.action, text, icon: action.icon ?? entry.icon };
            if (action.handler) lifted.handler = action.handler;
            result.push(lifted);
        } else if (entry.actions.length > 1) {
            result.push(entry);
        }
    }
    if (result.length > 0 && isActionSheetDivider(result[result.length - 1])) result.pop();
    return result;
}

/**
 * Shows a two-level ActionSheet and resolves to the selected action identifier, or undefined when
 * the user cancelled (on either level) or there was nothing to offer. A group opens a second sheet
 * with its actions (labelled «… verb»); see flattenActionSheetEntries for the single-action rule.
 * When level 1 uses dividers, one also separates the cancel button.
 * @param actionSheetController the Ionic controller
 * @param header the header of the first-level sheet
 * @param entries the actions and groups the current user is allowed to use
 * @param cancelText the label of the cancel button (on both levels)
 * @param imgixBaseUrl base url to resolve the icons
 * @param combine builds the label of a group action that moved up to level 1
 */
export async function selectNestedAction(
    actionSheetController: ActionSheetControllerLike,
    header: string,
    entries: ActionSheetEntry[],
    cancelText: string,
    imgixBaseUrl: string,
    combine: ActionLabelCombiner = combineActionLabel
): Promise<string | undefined> {
    const level1 = flattenActionSheetEntries(entries, combine);
    if (level1.length === 0) return undefined;

    const options = createActionSheetOptions(header);
    level1.forEach((entry, i) => options.buttons.push(
        isActionSheetDivider(entry) ? createActionSheetDivider() :
        isActionSheetGroup(entry) ? createActionSheetButton(`group.${i}`, `${entry.text}…`, imgixBaseUrl, entry.icon) :
        createActionButton(entry, entry.text, imgixBaseUrl)));
    if (level1.some(isActionSheetDivider)) options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('cancel', cancelText, imgixBaseUrl, 'cancel'));
    const selected = await presentActionSheet(actionSheetController, options);
    if (!selected || selected === 'cancel') return undefined;
    if (!selected.startsWith('group.')) return selected;

    const group = level1[Number(selected.substring('group.'.length))];
    if (!group || !isActionSheetGroup(group)) return undefined;
    const subOptions = createActionSheetOptions(group.text);
    for (const action of group.actions) {
        subOptions.buttons.push(createActionButton(action, action.isComplete ? action.text : `… ${action.text}`, imgixBaseUrl));
    }
    subOptions.buttons.push(createActionSheetButton('cancel', cancelText, imgixBaseUrl, 'cancel'));
    const subSelected = await presentActionSheet(actionSheetController, subOptions);
    return !subSelected || subSelected === 'cancel' ? undefined : subSelected;
}

function createActionButton(action: ActionSheetAction, text: string, imgixBaseUrl: string): ActionSheetButton {
    const button = createActionSheetButton(action.action, text, imgixBaseUrl, action.icon);
    if (action.handler) button.handler = action.handler;
    return button;
}

async function presentActionSheet(
    actionSheetController: ActionSheetControllerLike,
    options: ActionSheetOptions
): Promise<string | undefined> {
    const actionSheet = await actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    return data?.action;
}

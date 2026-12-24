import { Capacitor } from '@capacitor/core';
import type { LocalNotificationSchema, LocalNotificationsPlugin } from '@capacitor/local-notifications';

import {
  AlarmEntry, FIRST_ALARM_NOTIFICATION_ID, TIMER_NOTIFICATION_ID, alarmNotificationIds, alarmOccurrences,
} from '@okr/instruments-clock-util';

/** `unavailable` = browser, or the plugin is missing from this native build. */
export type NotifyPermission = 'granted' | 'denied' | 'unavailable';

/** What a notification needs to say; resolved by the store from its i18n. */
export interface NotifyText {
  title: string;
  body: string;
}

const CHANNEL_ID = 'clock-alarm';

/** ISO weekday (1 = Monday … 7 = Sunday) → the plugin's `Weekday` (1 = Sunday … 7 = Saturday). */
function pluginWeekday(iso: number): number {
  return iso === 7 ? 1 : iso + 1;
}

/**
 * Wecker and timer as OS notifications (`@capacitor/local-notifications`, native apps only), so they
 * ring with the app closed. The plugin is imported on first use, so the browser never loads it.
 *
 * Every call is best effort: a failure is logged and swallowed — the in-app timer alert still works,
 * and the Wecker segment shows the permission state.
 */
export class ClockNotifications {
  public readonly available = Capacitor.isNativePlatform();
  private readonly android = Capacitor.getPlatform() === 'android';
  private module?: Promise<typeof import('@capacitor/local-notifications')>;
  private channelReady = false;
  /** The channel's name in Android's settings; the store sets it from its i18n. */
  public channelName = 'Wecker';

  /**
   * Resolves to the module, never to `LocalNotifications` itself: a Capacitor plugin is a proxy that answers
   * every property, so a promise resolved with it calls its `then()` — a native method that does not exist —
   * and stays pending forever (KRING-X).
   */
  private load(): Promise<typeof import('@capacitor/local-notifications')> {
    this.module ??= import('@capacitor/local-notifications');
    return this.module;
  }

  /** Reads the permission; with `request`, asks once if the member has not decided yet. */
  public async permission(request: boolean): Promise<NotifyPermission> {
    if (!this.available) return 'unavailable';
    try {
      const { LocalNotifications: ln } = await this.load();
      let state = (await ln.checkPermissions()).display;
      if (request && state !== 'granted' && state !== 'denied') state = (await ln.requestPermissions()).display;
      return state === 'granted' ? 'granted' : 'denied';
    } catch (e) {
      console.warn('ClockNotifications.permission', e);
      return 'unavailable';
    }
  }

  /** Android 12+: may the app ring on the minute («Wecker und Erinnerungen»)? Elsewhere always true. */
  public async exactAllowed(): Promise<boolean> {
    if (!this.available || !this.android) return true;
    try {
      return (await (await this.load()).LocalNotifications.checkExactNotificationSetting()).exact_alarm === 'granted';
    } catch {
      return true;   // older Android: no such setting
    }
  }

  public async openExactSettings(): Promise<void> {
    if (!this.available || !this.android) return;
    try {
      await (await this.load()).LocalNotifications.changeExactNotificationSetting();
    } catch (e) {
      console.warn('ClockNotifications.openExactSettings', e);
    }
  }

  /** Replaces every scheduled Wecker notification by the enabled alarms. */
  public async syncAlarms(alarms: AlarmEntry[], text: (alarm: AlarmEntry) => NotifyText, now: number): Promise<void> {
    if (!this.available) return;
    try {
      const { LocalNotifications: ln } = await this.load();
      if ((await ln.checkPermissions()).display !== 'granted') return;
      await this.ensureChannel(ln);
      const pending = (await ln.getPending()).notifications.filter((n) => n.id >= FIRST_ALARM_NOTIFICATION_ID);
      if (pending.length) await ln.cancel({ notifications: pending.map((n) => ({ id: n.id })) });

      const notifications: LocalNotificationSchema[] = [];
      for (const alarm of alarms.filter((a) => a.enabled)) {
        const base = { ...text(alarm), channelId: CHANNEL_ID, extra: { kind: 'alarm', alarmId: alarm.id } };
        if (alarm.days.length === 0) {
          if (alarm.firesAt > now) {
            notifications.push({ ...base, id: alarm.id * 100, schedule: { at: new Date(alarm.firesAt), allowWhileIdle: true } });
          }
        } else if (this.android) {
          alarmOccurrences(alarm, now).forEach((at, i) =>
            notifications.push({ ...base, id: alarm.id * 100 + 10 + i, schedule: { at: new Date(at), allowWhileIdle: true } }));
        } else {
          const [hour, minute] = alarm.time.split(':').map(Number);
          alarmNotificationIds(alarm).forEach((id, i) =>
            notifications.push({ ...base, id, schedule: { on: { weekday: pluginWeekday(alarm.days[i]), hour, minute }, allowWhileIdle: true } }));
        }
      }
      if (notifications.length) await ln.schedule({ notifications });
    } catch (e) {
      console.warn('ClockNotifications.syncAlarms', e);
    }
  }

  /** The running timer's end, so it rings in the background too. */
  public async scheduleTimer(endsAt: number, text: NotifyText): Promise<void> {
    if (!this.available) return;
    try {
      const { LocalNotifications: ln } = await this.load();
      if ((await ln.checkPermissions()).display !== 'granted') return;
      await this.ensureChannel(ln);
      await ln.cancel({ notifications: [{ id: TIMER_NOTIFICATION_ID }] });
      await ln.schedule({ notifications: [{
        ...text, id: TIMER_NOTIFICATION_ID, channelId: CHANNEL_ID, extra: { kind: 'timer' },
        schedule: { at: new Date(endsAt), allowWhileIdle: true },
      }] });
    } catch (e) {
      console.warn('ClockNotifications.scheduleTimer', e);
    }
  }

  /** Paused, cancelled or announced in the app: no OS notification (pending or shown) any more. */
  public async cancelTimer(): Promise<void> {
    if (!this.available) return;
    try {
      const { LocalNotifications: ln } = await this.load();
      await ln.cancel({ notifications: [{ id: TIMER_NOTIFICATION_ID }] });
      await ln.removeDeliveredNotifications({ notifications: [{ id: TIMER_NOTIFICATION_ID, title: '', body: '' }] });
    } catch (e) {
      console.warn('ClockNotifications.cancelTimer', e);
    }
  }

  /** A Wecker notification that arrives while the app is open. */
  public async onAlarmInForeground(handler: (alarmId: number) => void): Promise<() => void> {
    if (!this.available) return () => undefined;
    try {
      const handle = await (await this.load()).LocalNotifications.addListener('localNotificationReceived', (n) => {
        const extra = n.extra as { kind?: string; alarmId?: number } | undefined;
        if (extra?.kind === 'alarm' && typeof extra.alarmId === 'number') handler(extra.alarmId);
      });
      return () => void handle.remove();
    } catch (e) {
      console.warn('ClockNotifications.onAlarmInForeground', e);
      return () => undefined;
    }
  }

  private async ensureChannel(ln: LocalNotificationsPlugin): Promise<void> {
    if (!this.android || this.channelReady) return;
    // importance 5 = heads-up with sound; visibility 1 = shown on the lock screen
    await ln.createChannel({ id: CHANNEL_ID, name: this.channelName, importance: 5, visibility: 1, vibration: true });
    this.channelReady = true;
  }
}
